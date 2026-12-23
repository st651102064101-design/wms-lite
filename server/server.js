'use strict';
// เซิร์ฟเวอร์กลาง WMS Lite: รันกฎชุดเดียวกับแอป (ตัดจาก index.html ช่วง ==core-start== ถึง ==core-end==) เก็บข้อมูลใน SQLite
// ไม่มีแพ็กเกจภายนอก ต้องใช้ Node 22.13+ (node:sqlite)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { randomBytes, scryptSync, timingSafeEqual, createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 8790;
const HTML = process.env.WMS_HTML || path.join(__dirname, 'index.html');
const DATA = process.env.WMS_DATA || path.join(__dirname, 'data');
const FILES = path.join(DATA, 'files');
const KEEP_BACKUPS = 30;
const MAX_BODY = 50e6;
const MAX_FILE = 3 * 1024 * 1024;   // เท่ากับเพดานใน addAttachment
const FILE_KEY = /^[A-Za-z0-9_-]{8,64}$/;
const DEFAULT_IDLE_MIN = 12 * 60;   // ตั้ง idle_min = 0 (ไม่ออกเอง) ก็ยังหมดอายุเมื่อไม่ได้ใช้เกินนี้
const DROP_DEVICE_DAYS = 30;

fs.mkdirSync(path.join(DATA, 'backup'), { recursive: true });
fs.mkdirSync(FILES, { recursive: true });

// PIN บนเซิร์ฟเวอร์ใช้ scrypt + ค่าลับที่อยู่เฉพาะในโฟลเดอร์ข้อมูล ไฟล์สำรอง/ส่งออกหลุดไปก็เดา PIN จากแฮชไม่ได้ถ้าไม่มีไฟล์นี้
const PEPPER_FILE = path.join(DATA, 'pepper');
if (!fs.existsSync(PEPPER_FILE)) fs.writeFileSync(PEPPER_FILE, randomBytes(32).toString('hex'), { mode: 0o600 });
const PEPPER = fs.readFileSync(PEPPER_FILE, 'utf8').trim();
const pinMemo = new Map();
function serverPinHash(pin) {
  const p = String(pin);
  if (!pinMemo.has(p)) { if (pinMemo.size > 1000) pinMemo.clear(); pinMemo.set(p, 's1$' + scryptSync('wmslite:' + p, PEPPER, 32).toString('hex')); }
  return pinMemo.get(p);
}

function loadCore() {
  const html = fs.readFileSync(HTML, 'utf8'), a = html.indexOf('/* ==core-start=='), b = html.indexOf('/* ==core-end== */');
  if (a < 0 || b < a) throw new Error(`ไม่พบช่วง ==core-start== / ==core-end== ใน ${HTML}`);
  const ctx = vm.createContext({ console, crypto: globalThis.crypto, setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, structuredClone });
  const core = vm.runInContext(`'use strict';${html.slice(a, b)};({ createRepo, seed, blankDb, demoDb, migrate, TABLES, RepoError, APP_VER, pinHash })`, ctx, { filename: 'core.js' });
  // pinHash ประกาศเป็น function ระดับบนสุดของ core จึงเป็นค่ากลางใน context: แทนที่ตรงนี้แล้วทุกที่ใน core (login, ตั้ง PIN, setup, ค่าเริ่มต้น) ใช้ scrypt
  ctx.pinHash = serverPinHash;
  if (ctx.pinHash('0000') !== serverPinHash('0000') || vm.runInContext('pinHash', ctx) !== serverPinHash) throw new Error('แทน pinHash ใน core ไม่ได้');
  return { ...core, legacyPinHash: core.pinHash };
}
const core = loadCore();

const sql = new DatabaseSync(path.join(DATA, 'wms.sqlite'));
sql.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS doc (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS device (dev TEXT PRIMARY KEY, sess TEXT NOT NULL, seen_at TEXT NOT NULL)`);
const getDoc = sql.prepare('SELECT v FROM doc WHERE k = ?'), putDoc = sql.prepare('INSERT INTO doc (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
const getDev = sql.prepare('SELECT sess, seen_at FROM device WHERE dev = ?'), putDev = sql.prepare('INSERT INTO device (dev, sess, seen_at) VALUES (?, ?, ?) ON CONFLICT(dev) DO UPDATE SET sess = excluded.sess, seen_at = excluded.seen_at');
const touchDev = sql.prepare('UPDATE device SET seen_at = ? WHERE dev = ?'), dropDevs = sql.prepare('DELETE FROM device WHERE seen_at < ?');
const outOthers = sql.prepare("UPDATE device SET sess = json_set(sess, '$.logged', 0) WHERE dev <> ?");
const outUser = sql.prepare("UPDATE device SET sess = json_set(sess, '$.logged', 0) WHERE json_extract(sess, '$.user_id') = ?");

// _session ในแอปคือ "ของเครื่องนี้" บนเซิร์ฟเวอร์จึงแยกตาม token ของเครื่อง ส่วนข้อมูลอื่นใช้ร่วมกัน
let cur = '', text = null, idleMin = 15;
const stamp = () => new Date().toISOString();
const readIdle = db => { const r = (db.app_setting || []).find(x => x.key === 'idle_min'); const n = Number(r ? r.value : 15); idleMin = n > 0 ? n : DEFAULT_IDLE_MIN; };
const store = {
  load() {
    if (text == null) { const r = getDoc.get('db'); text = r ? r.v : null; }
    const db = JSON.parse(text); core.migrate(db);
    const s = cur && getDev.get(cur);
    return { _draft_serial: [], _idem: {}, ...db, _session: s ? JSON.parse(s.sess) : {} };
  },
  save(db) {
    const { _session, ...rest } = db, s = JSON.stringify(rest);
    sql.exec('BEGIN');
    try { putDoc.run('db', s); if (cur) putDev.run(cur, JSON.stringify(_session || {}), stamp()); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; }
    text = s; readIdle(rest);
  }
};
const repo = core.createRepo(store);

// เขียน/อ่านทีละคำขอ เมธอดของ Repo เป็น async จึงต้องต่อคิว กันสองคำขออ่านข้อมูลก้อนเดียวกันแล้วบันทึกทับกัน
let queue = Promise.resolve();
const serial = fn => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

// ===== โหมดซ้อม: เริ่ม = เก็บข้อมูลทั้งก้อนไว้ แล้วสร้างงานซ้อมครบทุกแบบจากข้อมูลจริง, จบ = คืนข้อมูลก้อนเดิม =====
// งานจริงที่ทำระหว่างซ้อมจะหายตอนจบซ้อมด้วย หน้าแอปจึงขึ้นแถบ "โหมดซ้อม" ทุกเครื่อง
const PRACTICE_SNAP = 'practice_snap', PRACTICE_META = 'practice_meta';
const delDoc = sql.prepare('DELETE FROM doc WHERE k = ?');
const practiceMeta = () => { const r = getDoc.get(PRACTICE_META); return r ? JSON.parse(r.v) : null; };
async function seedPractice(ctx) {
  const notes = [], K = t => `PRAC-${t}-${randomBytes(6).toString('hex')}`, p2 = n => String(n).padStart(2, '0');
  const step = async (label, fn) => { try { await fn(); notes.push({ ok: true, label }); } catch (e) { notes.push({ ok: false, label, msg: e.message }); } };
  await step('รับเข้า: PO ซ้อม', () => repo.drillStart(ctx, K('PO')));
  const found = await repo.search('', ctx), ps = found.products.filter(p => p.available >= 2 && p.product.barcode && !p.product.is_serial_tracked && !p.product.is_lot_tracked && !p.product.require_qc).slice(0, 2);
  const cust = (await repo.listMaster('customer', ctx))[0], t = new Date(Date.now() + 864e5), ymd = stamp().slice(2, 10).replace(/-/g, '');
  const so = no => repo.saveMaster('issue_order', { order_type: 'SALES', issue_no: no, customer_id: cust ? cust.customer_id : null, required_at: `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())} 10:00`,
    lines: ps.map(p => ({ product_id: p.product.product_id, uom_code: p.product.base_uom, required_qty: Math.max(1, Math.min(2, Math.floor(p.available / 2))) })) }, ctx, K('SO'));
  if (!ps.length) notes.push({ ok: false, label: 'เบิก: ใบซ้อม', msg: 'ไม่มีสินค้าที่มีของพอให้ซ้อมเบิก' });
  else {
    await step('หยิบ: ใบเบิกซ้อม', () => so(`PRAC-PICK-${ymd}`));
    await step('แพ็ค/ส่งออก: ใบเบิกซ้อม (หยิบแล้ว)', async () => {
      const id = (await so(`PRAC-PACK-${ymd}`)).id; let g = await repo.getIssue(id, ctx);
      await repo.allocate({ issue_order_id: id, versions: g.versions }, ctx, K('AL'));
      for (let i = 0; i < 20; i++) { g = await repo.getIssue(id, ctx); const a = g.allocs[0]; if (!a) break; await repo.pick({ alloc_id: a.alloc_id, qty_base: a.alloc_qty_base, versions: g.versions }, ctx, K('PK')); }
    });
  }
  await step('นับ: งานนับซ้อม', async () => {
    const l = (await repo.listMaster('location', ctx)).find(x => x._items > 0 && !/^(RCV|DMG)/i.test(x.loc_code));
    if (!l) throw err('NOT_FOUND', 'ไม่มีช่องที่มีของให้นับ'); await repo.startCount({ location_id: l.location_id }, ctx, K('CT'));
  });
  return notes;
}
// PDA บอกเซิร์ฟเวอร์ว่ากำลังเปิดหน้าไหน (เฉพาะช่วงซ้อม) เพื่อให้จอ PC โชว์บาร์โค้ดของขั้นที่ PDA อยู่
const practiceFocus = new Map(), FOCUS_MS = 15 * 60e3;
let lastStart = { k: '', r: null }, lastEnd = '';   // คำตอบหายกลางทาง แอปส่งซ้ำด้วยคีย์เดิม: ได้ผลเดิม ไม่ขึ้นแดงทั้งที่ทำสำเร็จแล้ว
async function practice(op, s, ctx, dev, extra) {
  const meta = practiceMeta();
  if (op === 'focus') { if (meta) practiceFocus.set(dev, { hash: String(extra || '').slice(0, 80), at: Date.now() }); return { ok: true }; }
  if (op === 'status') {
    if (!meta) return { active: false }; delete meta.k;
    let f = null; for (const [d, v] of practiceFocus) if (d !== dev && Date.now() - v.at < FOCUS_MS && (!f || v.at > f.at)) f = v;
    return { active: true, ...meta, focus: f };
  }
  if (!s.user || s.user.role !== 'ADMIN' || !s.perms.data) throw err('FORBIDDEN', 'เริ่ม/จบโหมดซ้อมได้เฉพาะผู้ดูแลที่ดูแลทุกคลัง');   // ซ้อมกระทบข้อมูลของทุกคลัง
  const key = String(extra || '');
  if (op === 'start') {
    if (meta && key && meta.k === key) { delete meta.k; return lastStart.k === key ? lastStart.r : { active: true, ...meta, notes: [] }; }
    if (meta) throw err('PRACTICE_ON', 'กำลังอยู่ในโหมดซ้อมแล้ว');
    if (text == null) store.load();
    const m = { at: stamp(), by: s.user.full_name, wh_id: ctx.wh_id };
    sql.exec('BEGIN'); try { putDoc.run(PRACTICE_SNAP, text); putDoc.run(PRACTICE_META, JSON.stringify({ ...m, k: key })); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; }
    practiceFocus.clear(); const r = { active: true, ...m, notes: await seedPractice(ctx) }; lastStart = { k: key, r }; return r;
  }
  if (op === 'end') {
    if (key && key === lastEnd) return { active: !!meta };   // ส่งซ้ำของรอบที่จบไปแล้ว ห้ามไปจบรอบใหม่ที่คนอื่นเพิ่งเริ่ม
    const snap = getDoc.get(PRACTICE_SNAP); if (!meta || !snap) throw err('PRACTICE_OFF', 'ไม่ได้อยู่ในโหมดซ้อม');
    sql.exec('BEGIN'); try { putDoc.run('db', snap.v); delDoc.run(PRACTICE_SNAP); delDoc.run(PRACTICE_META); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; }
    text = snap.v; readIdle(JSON.parse(text)); practiceFocus.clear(); lastEnd = key; return { active: false };
  }
  throw err('BAD_VALUE', 'คำสั่งโหมดซ้อมไม่ถูกต้อง');
}

const PUBLIC = new Set(['session', 'login', 'logout', 'setup']);
const NEED_CTX = new Set(['reset', 'clear']);
const OWNER_API = new Set(['report', 'saveSession']);
const isCtx = v => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).filter(k => k !== 'lang').length === 2 && 'user_id' in v && 'wh_id' in v;
const err = (code, message) => Object.assign(new Error(message), { code });

// เครื่องที่ไม่ได้เรียกเซิร์ฟเวอร์นานเกิน idle_min ถูกออกจากระบบที่นี่ ไม่พึ่งตัวจับเวลาในแอป (token ที่หลุดไปใช้ต่อไม่ได้)
function enterDevice(dev) {
  cur = dev;
  const r = getDev.get(dev); if (!r) return;
  const sess = JSON.parse(r.sess);
  if (sess.logged && Date.now() - Date.parse(r.seen_at) > idleMin * 6e4) putDev.run(dev, JSON.stringify({ ...sess, logged: 0 }), stamp());
  else touchDev.run(stamp(), dev);
}
/** ระบบว่างจริง (เพิ่งล้าง) ไม่มีผู้ใช้และคลังแม้แต่แถวเดียว จึงไม่มีใครให้เข้าระบบ: ปุ่ม "ใช้ตัวอย่าง" หน้าตั้งค่าเริ่มต้นต้องกดได้ · มีข้อมูลอยู่แม้ปิดใช้งานหมด = ต้องเข้าระบบ ไม่ให้ใครล้างทิ้งได้ */
function isBlank() { if (text == null) store.load(); const db = JSON.parse(text); return !(db.app_user || []).length && !(db.warehouse || []).length; }
async function loggedIn() {
  const s = await repo.session();
  if (!s.logged || !s.user) throw err('LOGIN', 'หมดเวลาเข้าระบบ เข้าระบบใหม่');
  return s;
}
// PIN ที่ตั้งจากแอปในเครื่อง (FNV-1a) หรือจากไฟล์นำเข้า: เปลี่ยนเป็น scrypt ตอนใส่ถูกครั้งแรก
function upgradePin(user_id, pin) {
  const db = store.load(), u = db.app_user.find(x => x.user_id === user_id);
  if (u && /^[0-9a-f]{8}$/.test(u.pin_hash || '') && u.pin_hash === core.legacyPinHash(String(pin || ''))) { u.pin_hash = serverPinHash(String(pin || '')); store.save(db); }
}
const filePath = k => path.join(FILES, k);
// ไฟล์ที่ข้อมูลไม่อ้างถึงแล้ว (ลบไฟล์แนบ / รีเซ็ต / นำเข้า / ส่งขึ้นแต่แนบไม่สำเร็จ) เปลี่ยนชื่อเป็น .gone แล้วเก็บไว้เท่าอายุไฟล์สำรอง
// กู้ไฟล์สำรองย้อนหลัง (นำเข้า JSON) แล้วรูปกลับมาเอง; ระหว่างนั้นเปิดดูไม่ได้เพราะ GET ต้องมี attachment
const GRACE_MS = 3600e3;   // เวลาระหว่าง PUT กับ addAttachment
function pruneFiles() {
  try {
    if (text == null) store.load();
    const keep = new Set((JSON.parse(text).attachment || []).map(a => a.file_key)), t = Date.now();
    for (const f of fs.readdirSync(FILES)) {
      const p = filePath(f), age = t - fs.statSync(p).mtimeMs;
      if (f.endsWith('.gone')) { if (keep.has(f.slice(0, -5))) fs.renameSync(p, p.slice(0, -5)); else if (age > KEEP_BACKUPS * 864e5) fs.unlinkSync(p); }
      else if (f.endsWith('.part')) { if (age > GRACE_MS) fs.unlinkSync(p); }
      else if (!keep.has(f) && age > GRACE_MS) { fs.renameSync(p, p + '.gone'); fs.utimesSync(p + '.gone', new Date(), new Date()); }
    }
  } catch (e) { console.error('pruneFiles', e); }
}
const fileOf = k => { const p = filePath(k); if (!fs.existsSync(p) && fs.existsSync(p + '.gone')) fs.renameSync(p + '.gone', p); return fs.existsSync(p) ? p : null; };

async function call(dev, m, a, q) {
  // เมธอดขึ้นต้นด้วย _ เป็นตัวช่วยภายในที่รับ db ตรง ๆ และไม่ตรวจสิทธิ์เอง ห้ามเรียกจากเครื่อง
  if (m === 'practice') {
    enterDevice(dev); const s = await loggedIn(), c = (Array.isArray(a) ? a : []).find(isCtx), mine = new Set((s.my_whs || []).map(w => w.wh_id));
    if (!c || !mine.has(c.wh_id)) throw err('WRONG_WH', 'ไม่มีสิทธิ์ในคลังนี้');
    return practice(String(a[0] || ''), s, { user_id: s.user.user_id, wh_id: c.wh_id, lang: c.lang === 'en' ? 'en' : 'th' }, dev, a[2]);
  }
  if (typeof m !== 'string' || m[0] === '_' || !Object.prototype.hasOwnProperty.call(repo, m) || typeof repo[m] !== 'function') throw err('NOT_FOUND', `ไม่มีคำสั่ง ${m}`);
  if (!Array.isArray(a)) a = [];
  enterDevice(dev);
  if (m === 'login') upgradePin(a[0], a[1]);
  if (!PUBLIC.has(m) && !(m === 'reset' && isBlank())) {
    const s = await loggedIn();
    // ไม่เชื่อตัวตนจากเครื่อง: ใส่ user_id ของคนที่เข้าระบบอยู่ลงตรงตำแหน่ง ctx ของคำสั่งเสมอ ไม่ว่าส่งอะไรมา (v.452: เดิมดูแค่หน้าตา ใส่ช่องเกินมา 1 ช่องก็สวมสิทธิ์คนอื่นได้)
    // คลังมาจากเครื่องได้ แต่ต้องเป็นคลังที่คนนั้นทำงาน (เมธอดอ่านหลายตัวไม่ผ่าน begin())
    const at = repo[m].ctxAt;
    if (at >= 0) {
      const v = a[at] && typeof a[at] === 'object' && !Array.isArray(a[at]) ? a[at] : null;
      if (!v && NEED_CTX.has(m)) throw err('FORBIDDEN', 'ต้องเข้าระบบด้วยสิทธิ์จัดการข้อมูล');
      // q มากับทุกคำสั่งบันทึก: คนที่กดต้องเป็นคนเดียวกับที่เข้าระบบอยู่ (อีกแท็บของเครื่องเดียวกันเปลี่ยนคนแล้ว รายการจะลงชื่อผิดคน)
      if (q && v && v.user_id != null && v.user_id !== s.user.user_id) throw err('OTHER_USER', 'เครื่องนี้เปลี่ยนคนเข้าระบบแล้ว รายการนี้ยังไม่ถูกบันทึก');
      const wh = v && v.wh_id != null ? v.wh_id : (s.wh || {}).wh_id;
      // WH_GONE = ผู้ดูแลย้ายคลังให้ระหว่างใช้งาน แอปอ่านคลังใหม่เอง (WRONG_WH = ของที่ยิงอยู่คนละคลัง)
      if (!(s.my_whs || []).some(w => w.wh_id === wh)) throw err('WH_GONE', `คุณไม่ได้ทำงานที่คลังนี้แล้ว${q ? ' รายการนี้ยังไม่ถูกบันทึก' : ''}`);
      while (a.length < at) a.push(undefined);
      a[at] = { user_id: s.user.user_id, wh_id: wh, lang: v && v.lang === 'en' ? 'en' : 'th' };
    }
    // ผู้ใช้ของเจ้าของสินค้า (3PL) เรียกได้แค่รายงาน (ในรายงานเองตัดเหลือเฉพาะสินค้าของเขา) คำสั่งอ่านอื่นที่ไม่ตรวจสิทธิ์ใน core ถูกกันที่นี่
    if (s.user && s.user.owner_id && !OWNER_API.has(m)) throw err('FORBIDDEN', 'ผู้ใช้ของเจ้าของสินค้าดูได้เฉพาะรายงานของตัวเอง');
  }
  // q = มาจากคิวเน็ตหลุดของเครื่อง (r = งานจริง, p = ทำตอนซ้อม): ห้ามข้ามโหมด งานจริงที่ส่งระหว่างซ้อมจะหายตอนจบซ้อม งานซ้อมที่ส่งทีหลังจะเข้าข้อมูลจริง
  if (q && (q === 'p') !== !!practiceMeta()) {
    // บันทึกไปแล้วก่อนมีคนเริ่มซ้อม แต่คำตอบหายกลางทาง: ตอบผลเดิม ไม่บอกว่า "ยังไม่ถูกบันทึก" ให้คนไปทำซ้ำ
    if (q === 'r') { const k = a[repo[m].keyAt], snap = typeof k === 'string' && getDoc.get(PRACTICE_SNAP), had = snap && (JSON.parse(snap.v)._idem || {})[k]; if (had && had !== 'X') return had === '1' ? { replayed: true, old: true } : { ...JSON.parse(had), replayed: true }; }
    throw err('PRACTICE', 'รายการนี้ทำไว้คนละโหมดกับตอนนี้ (ซ้อม / งานจริง)');
  }
  if (m === 'addAttachment') {
    const d = a[0] && typeof a[0] === 'object' ? a[0] : {}, k = String(d.file_key || '');
    const p = FILE_KEY.test(k) && fileOf(k), st = p ? fs.statSync(p) : null;
    if (!st) throw err('BAD_FILE', 'ยังไม่ได้ส่งตัวไฟล์ขึ้นเซิร์ฟเวอร์');
    a[0] = { ...d, size_bytes: st.size };
  }
  const r = await repo[m](...a);
  if (m === 'saveMaster' && a[0] === 'app_user' && a[1] && a[1].user_id && !Number(a[1].is_active ?? 1)) outUser.run(Number(a[1].user_id));   // ปิดบัญชีแล้วเปิดใหม่ เครื่องที่ค้างอยู่ต้องใส่ PIN ใหม่
  if (m === 'deleteMaster' && a[0] === 'app_user') outUser.run(Number(a[1]));   // เลขของคนที่ลบอาจถูกใช้กับคนใหม่
  if (['clear', 'reset', 'importJson'].includes(m)) outOthers.run(dev);   // ผู้ใช้ชุดใหม่อาจได้เลขเดียวกับคนเดิม เครื่องอื่นต้องเข้าระบบใหม่ ไม่ให้สวมสิทธิ์กัน
  if (m === 'session' && r && typeof r === 'object') { r.practice = practiceMeta(); if (r.practice) delete r.practice.k; }
  return r;
}

function backup() {
  try {
    const dir = path.join(DATA, 'backup'), f = path.join(dir, `wms-${stamp().slice(0, 10)}.json`);
    if (text == null) store.load();
    const snap = getDoc.get(PRACTICE_SNAP);   // ระหว่างซ้อม สำรองข้อมูลก่อนซ้อม ไม่ใช่ข้อมูลซ้อม
    if (!fs.existsSync(f)) fs.writeFileSync(f, snap ? snap.v : text);
    fs.readdirSync(dir).filter(x => /^wms-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().reverse().slice(KEEP_BACKUPS).forEach(x => fs.unlinkSync(path.join(dir, x)));
  } catch (e) { console.error('backup', e); }
  pruneFiles();
  dropDevs.run(new Date(Date.now() - DROP_DEVICE_DAYS * 864e5).toISOString());
}

const SHARED_REF = new Set(['CATEGORY', 'SUPPLIER', 'CUSTOMER', 'OWNER', 'WAREHOUSE', 'USER']);
// ไฟล์แนบ: ส่งขึ้นก่อน (PUT) แล้วค่อย addAttachment; เปิดดูได้เฉพาะคนที่เข้าระบบและทำงานในคลังของไฟล์นั้น
function fileRoute(req, res, key) {
  if (!FILE_KEY.test(key)) return send(res, 400, { error: { code: 'BAD_VALUE', message: 'รหัสไฟล์ไม่ถูกต้อง' } });
  const dev = String(req.headers['x-device'] || '');
  if (!/^[0-9a-f]{48}$/.test(dev) || !getDev.get(dev)) return send(res, 401, { error: { code: 'LOGIN', message: 'หมดเวลาเข้าระบบ เข้าระบบใหม่' } });
  const fail = e => send(res, e.code === 'LOGIN' ? 401 : e.code === 'NOT_FOUND' ? 404 : 400, { error: { code: e.code || 'SERVER', message: e.code ? e.message : 'เซิร์ฟเวอร์ทำงานผิดพลาด' } });
  if (req.method === 'GET') {
    return serial(async () => {
      enterDevice(dev); const s = await loggedIn(), a = (JSON.parse(text).attachment || []).find(x => x.file_key === key);
      if (!a || !fileOf(key)) throw err('NOT_FOUND', 'ไม่พบไฟล์');
      if (a.ref_type === 'PRODUCT') {
        // รูปสินค้าใช้ร่วมกันทุกคลัง แต่ผู้ใช้ของเจ้าของสินค้า (3PL) ดูได้เฉพาะสินค้าของเจ้าของตัวเอง
        const pr = (JSON.parse(text).product || []).find(x => x.product_id === a.ref_id);
        if (!pr || (s.user && s.user.owner_id && pr.owner_id !== s.user.owner_id)) throw err('WRONG_WH', 'ไม่มีสิทธิ์ดูรูปของสินค้านี้');
      } else if (s.user.owner_id) { if (!(a.ref_type === 'OWNER' && a.ref_id === s.user.owner_id || a.ref_type === 'USER' && a.ref_id === s.user.user_id)) throw err('WRONG_WH', 'ไม่มีสิทธิ์ดูไฟล์นี้');
      } else if (SHARED_REF.has(a.ref_type)) { /* รูปข้อมูลหลักที่ทุกคลังใช้ร่วมกัน */
      } else if (!(s.my_whs || []).some(w => w.wh_id === a.wh_id)) throw err('WRONG_WH', 'ไม่มีสิทธิ์ในคลังนี้');
      return a;
    }).then(a => { res.writeHead(200, { 'content-type': a.mime, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' }); fs.createReadStream(filePath(key)).pipe(res); }, e => { if (!e.code) console.error(e); fail(e); });
  }
  if (req.method !== 'PUT') return send(res, 405, { error: { code: 'NOT_FOUND', message: 'ไม่รองรับ' } });
  let size = 0; const parts = [];
  req.on('data', c => { size += c.length; if (size > MAX_FILE) { send(res, 413, { error: { code: 'TOO_BIG', message: 'ไฟล์ใหญ่เกิน 3 MB' } }); req.destroy(); } else parts.push(c); });
  req.on('end', () => {
    if (res.writableEnded) return;
    if (!size) return send(res, 400, { error: { code: 'BAD_FILE', message: 'ไฟล์ว่าง' } });
    serial(async () => {
      enterDevice(dev); await loggedIn();
      if (fs.existsSync(filePath(key)) || fs.existsSync(filePath(key) + '.gone')) throw err('DUPLICATE', 'ไฟล์นี้ส่งไว้แล้ว');
      const tmp = filePath(key) + '.part'; fs.writeFileSync(tmp, Buffer.concat(parts)); fs.renameSync(tmp, filePath(key));
    }).then(() => send(res, 200, { ok: true }), e => { if (!e.code) console.error(e); fail(e); });
  });
}

// ===== จุดเชื่อมระบบอื่น (ERP / 3PL) =====
// ตั้งรหัส API ในตั้งค่าระบบ (ว่าง = ปิด): GET /api/feed?since=<txn_id> ดึงความเคลื่อนไหวสต็อก, POST /api/inbound ส่งข้อมูลหลักเข้า
// และทุกครั้งที่มีการบันทึกที่เครื่องหน้างาน ระบบ POST แจ้งไป webhook_url (ส่งไม่สำเร็จข้ามไป ไม่กระทบงานหน้างาน)
const settingOf = k => { try { const r = (JSON.parse(text).app_setting || []).find(x => x.key === k); return r ? String(r.value) : ''; } catch (e) { return ''; } };
const tokenOk = req => {
  const want = settingOf('api_token'), got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!want || !got) return false; const a = createHash('sha256').update(want).digest(), b = createHash('sha256').update(got).digest(); return timingSafeEqual(a, b);
};
function feed(url) {
  const snap = getDoc.get(PRACTICE_SNAP);   // ระหว่างซ้อม อ่านข้อมูลก่อนซ้อม: เลขรายการซ้อมจะถูกใช้ซ้ำหลังจบซ้อม ระบบอื่นที่จำเลขไปแล้วจะข้ามงานจริง
  const db = JSON.parse(snap ? snap.v : text), since = Math.max(0, Number(url.searchParams.get('since')) || 0), lim = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 200));
  const by = (t, k, v) => (db[t] || []).find(x => x[k] === v) || {}, loc = id => id ? by('location', 'location_id', id).loc_code || null : null;
  const rows = (db.inventory_transaction || []).filter(t => t.txn_id > since).sort((a, b) => a.txn_id - b.txn_id).slice(0, lim).map(t => {
    const p = by('product', 'product_id', t.product_id), l = by('lot', 'lot_id', t.lot_id), sn = t.serial_id ? by('serial', 'serial_id', t.serial_id).serial_no : null;
    const ref = t.ref_doc_type === 'GR' ? by('goods_receipt', 'gr_id', t.ref_doc_id).gr_no : t.ref_doc_type === 'ISSUE' ? by('issue_order', 'issue_order_id', t.ref_doc_id).issue_no : null;
    return { txn_id: t.txn_id, at: t.created_at, type: t.txn_type, sku: p.sku || null, lot: l.lot_no && l.lot_no !== 'NO-LOT' ? l.lot_no : null, serial: sn, qty: t.qty_base, uom: p.base_uom || null, from: loc(t.from_location_id), to: loc(t.to_location_id), reason: t.reason_code || null, ref_type: t.ref_doc_type || null, ref_no: ref || null };
  });
  return { rows, next: rows.length ? rows[rows.length - 1].txn_id : since };
}
const hook = (m, a, result) => {
  if (m === 'practice' || practiceMeta()) return;   // งานซ้อมไม่ใช่ของจริง ไม่แจ้งออกไป
  const u = settingOf('webhook_url'); if (!u || typeof fetch !== 'function') return;
  const at = repo[m] ? repo[m].keyAt : -1, key = at >= 0 && typeof a[at] === 'string' ? a[at] : null; if (!key || PUBLIC.has(m) || m === 'cancelKey') return;   // เฉพาะคำสั่งบันทึก (มี idempotency key) ดูจากตำแหน่งจริง คำสั่งอ่านที่ลงท้ายด้วยข้อความ (ยิงดูเฉย ๆ) ไม่แจ้ง
  const body = JSON.stringify({ event: m, at: stamp(), key, result: result && typeof result === 'object' ? Object.fromEntries(Object.entries(result).filter(([, v]) => v == null || ['string', 'number', 'boolean'].includes(typeof v))) : null });
  fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wms-event': m }, body, signal: AbortSignal.timeout(5000) }).catch(e => console.error('webhook', e.message));
};
const INBOUND = new Set(['product', 'supplier', 'customer', 'location']);
/** คลังของข้อมูลที่ส่งมา: ช่องเก็บระบุคลังในแถวได้ (wh_code หรือ wh_id) ทั้งชุดต้องเป็นคลังเดียว ไม่ระบุ = คลังแรก */
function inboundWh(db, b) {
  const on = db.warehouse.filter(w => w.is_active), said = b.entity === 'location' ? [...new Set(b.rows.map(r => r && (r.wh_code || r.wh_id) ? String(r.wh_code || r.wh_id).trim().toUpperCase() : ''))] : [''];
  if (said.length > 1) throw err('BAD_VALUE', 'ช่องเก็บส่งได้ครั้งละ 1 คลัง แยกส่งตามคลัง');
  if (!said[0]) return on[0];
  return on.find(w => String(w.wh_code).toUpperCase() === said[0]) || on.find(w => String(w.wh_id) === said[0]) || (() => { throw err('NOT_FOUND', `ไม่พบคลัง ${said[0]}`); })();
}
function inbound(req, res) {
  let size = 0; const parts = [];
  req.on('data', c => { size += c.length; if (size > MAX_BODY) { send(res, 413, { error: { code: 'TOO_LARGE', message: 'ข้อมูลใหญ่เกิน' } }); req.destroy(); } else parts.push(c); });
  req.on('end', () => {
    if (res.writableEnded) return;
    let b; try { b = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch (e) { return send(res, 400, { error: { code: 'BAD_JSON', message: 'ข้อมูลไม่ใช่ JSON' } }); }
    if (!b || !INBOUND.has(b.entity) || !Array.isArray(b.rows)) return send(res, 400, { error: { code: 'BAD_VALUE', message: 'ต้องระบุ entity (product/supplier/customer/location) และ rows' } });
    serial(async () => {
      if (practiceMeta()) throw err('PRACTICE', 'กำลังซ้อมอยู่ ข้อมูลที่ส่งมาจะหายตอนจบซ้อม ให้ส่งใหม่หลังจบซ้อม');
      cur = ''; if (text == null) store.load(); const db = JSON.parse(text), u = db.app_user.find(x => x.role === 'ADMIN' && x.is_active && x.all_wh) || db.app_user.find(x => x.role === 'ADMIN' && x.is_active), wh = inboundWh(db, b);
      if (!u || !wh) throw err('NOT_FOUND', 'ไม่มีผู้ดูแลระบบ'); const own = String(req.headers['idempotency-key'] || '').slice(0, 40), key = own ? 'ERP:' + own : 'API-' + randomBytes(16).toString('hex');   // ไม่ส่งคีย์มา = คำขอใหม่เสมอ (ส่งค่าเดิมกลับมาหลังเปลี่ยน ต้องเปลี่ยนตาม) ส่งซ้ำไม่เบิ้ลเพราะแก้ตามรหัส
      return repo.importMaster(b.entity, b.rows, { user_id: u.user_id, wh_id: wh.wh_id }, key);
    }).then(r => send(res, 200, { result: r }), e => { if (!e.code) console.error(e); send(res, e.code === 'PRACTICE' ? 503 : 400, { error: { code: e.code || 'SERVER', message: e.code ? e.message : 'เซิร์ฟเวอร์ทำงานผิดพลาด' } }); });
  });
}

const pageOf = () => fs.readFileSync(HTML, 'utf8').replace('<script>\n\'use strict\';', '<script>window.WMS_API = \'/api\';</script>\n<script>\n\'use strict\';');
// หน้าเว็บราว 2 MB: อ่านและบีบไว้ครั้งเดียวจนกว่าไฟล์จะเปลี่ยน
let pageMem = { k: '' };
const page = () => { const st = fs.statSync(HTML), k = `${st.mtimeMs}|${st.size}`; if (pageMem.k !== k) { const t = pageOf(); pageMem = { k, t, z: zlib.gzipSync(t) }; } return pageMem; };
const sendPage = (req, res) => { const p = page(), z = /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', vary: 'accept-encoding', ...(z ? { 'content-encoding': 'gzip' } : {}) }); res.end(z ? p.z : p.t); };
const send = (res, code, body, type = 'application/json; charset=utf-8') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };

const server = http.createServer((req, res) => {
  let url; try { url = new URL(req.url.replace(/^\/+/, '/'), 'http://x'); } catch (e) { return send(res, 400, { error: { code: 'BAD_VALUE', message: 'ที่อยู่ไม่ถูกต้อง' } }); }   // เช่น http://เครื่อง:8790// เดิมทำให้เซิร์ฟเวอร์ล่มทั้งตัว
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return sendPage(req, res);
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, ver: core.APP_VER, practice: !!practiceMeta() });
  if (url.pathname === '/api/feed' || url.pathname === '/api/inbound') {
    if (!tokenOk(req)) return send(res, 401, { error: { code: 'LOGIN', message: 'รหัส API ไม่ถูกต้องหรือยังไม่ได้เปิดการเชื่อม' } });
    if (url.pathname === '/api/feed') return req.method === 'GET' ? serial(async () => { cur = ''; if (text == null) store.load(); return feed(url); }).then(r => send(res, 200, r), e => { console.error(e); send(res, 500, { error: { code: 'SERVER', message: 'เซิร์ฟเวอร์ทำงานผิดพลาด' } }); }) : send(res, 405, { error: { code: 'NOT_FOUND', message: 'ใช้ GET' } });
    return req.method === 'POST' ? inbound(req, res) : send(res, 405, { error: { code: 'NOT_FOUND', message: 'ใช้ POST' } });
  }
  const fm = url.pathname.match(/^\/api\/file\/([^/]+)$/);
  if (fm) return fileRoute(req, res, fm[1]);
  if (req.method !== 'POST' || url.pathname !== '/api/call') return send(res, 404, { error: { code: 'NOT_FOUND', message: 'ไม่พบหน้า' } });
  let size = 0; const parts = [];
  req.on('data', c => { size += c.length; if (size > MAX_BODY) { send(res, 413, { error: { code: 'TOO_LARGE', message: 'ข้อมูลใหญ่เกิน' } }); req.destroy(); } else parts.push(c); });
  req.on('end', () => {
    if (res.writableEnded) return;
    let body; try { body = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch (e) { return send(res, 400, { error: { code: 'BAD_JSON', message: 'ข้อมูลที่ส่งมาไม่ใช่ JSON' } }); }
    let dev = String(req.headers['x-device'] || ''), fresh = false;
    if (!/^[0-9a-f]{48}$/.test(dev) || !getDev.get(dev)) { dev = randomBytes(24).toString('hex'); putDev.run(dev, '{}', stamp()); fresh = true; }
    serial(() => call(dev, body.m, body.a, body.q))
      .then(result => { send(res, 200, { result, ...(fresh ? { dev } : {}) }); hook(body.m, Array.isArray(body.a) ? body.a : [], result); })
      .catch(e => { if (!e.code) console.error(e); send(res, 200, { error: { code: e.code || 'SERVER', message: e.code ? e.message : 'เซิร์ฟเวอร์ทำงานผิดพลาด' }, ...(fresh ? { dev } : {}) }); });
  });
});

(async () => {
  if (!getDoc.get('db')) {
    cur = '';
    const db = process.env.WMS_BLANK === '1' ? core.blankDb() : process.env.WMS_EMPTY === '1' ? core.seed() : await core.demoDb();
    store.save(db);
    console.log('เริ่มฐานข้อมูลใหม่' + (process.env.WMS_BLANK === '1' ? ' (ว่าง · รอตั้งค่าเริ่มต้น)' : process.env.WMS_EMPTY === '1' ? ' (seed)' : ' (demo)'));
  }
  else { store.load(); readIdle(JSON.parse(text)); }
  backup(); setInterval(backup, 3600e3);
  server.listen(PORT, '0.0.0.0', () => console.log(`WMS Lite ${core.APP_VER} ที่พอร์ต ${PORT}`));
})();
