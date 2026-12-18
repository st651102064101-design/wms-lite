'use strict';
// เซิร์ฟเวอร์กลาง WMS Lite: รันกฎชุดเดียวกับแอป (ตัดจาก index.html ช่วง ==core-start== ถึง ==core-end==) เก็บข้อมูลใน SQLite
// ไม่มีแพ็กเกจภายนอก ต้องใช้ Node 22.13+ (node:sqlite)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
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
  const core = vm.runInContext(`'use strict';${html.slice(a, b)};({ createRepo, seed, demoDb, migrate, TABLES, RepoError, APP_VER, pinHash })`, ctx, { filename: 'core.js' });
  // pinHash ประกาศเป็น function ระดับบนสุดของ core จึงเป็นค่ากลางใน context: แทนที่ตรงนี้แล้วทุกที่ใน core (login, ตั้ง PIN, setup, ค่าเริ่มต้น) ใช้ scrypt
  ctx.pinHash = serverPinHash;
  if (ctx.pinHash('0000') !== serverPinHash('0000') || vm.runInContext('pinHash', ctx) !== serverPinHash) throw new Error('แทน pinHash ใน core ไม่ได้');
  return { ...core, legacyPinHash: core.pinHash };
}
const core = loadCore();

const sql = new DatabaseSync(path.join(DATA, 'wms.sqlite'));
sql.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS doc (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS device (dev TEXT PRIMARY KEY, sess TEXT NOT NULL, seen_at TEXT NOT NULL)`);
const getDoc = sql.prepare('SELECT v FROM doc WHERE k = ?'), putDoc = sql.prepare('INSERT INTO doc (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
const getDev = sql.prepare('SELECT sess, seen_at FROM device WHERE dev = ?'), putDev = sql.prepare('INSERT INTO device (dev, sess, seen_at) VALUES (?, ?, ?) ON CONFLICT(dev) DO UPDATE SET sess = excluded.sess, seen_at = excluded.seen_at');
const touchDev = sql.prepare('UPDATE device SET seen_at = ? WHERE dev = ?'), dropDevs = sql.prepare('DELETE FROM device WHERE seen_at < ?');

// _session ในแอปคือ "ของเครื่องนี้" บนเซิร์ฟเวอร์จึงแยกตาม token ของเครื่อง ส่วนข้อมูลอื่นใช้ร่วมกัน
let cur = '', idleMin = 15;
const stamp = () => new Date().toISOString();
const readIdle = db => { const r = (db.app_setting || []).find(x => x.key === 'idle_min'); const n = Number(r ? r.value : 15); idleMin = n > 0 ? n : DEFAULT_IDLE_MIN; };

// ===== ที่เก็บข้อมูลแบบตาราง: หนึ่งตาราง SQL ต่อหนึ่งหมวด แถวละหนึ่งเรคคอร์ด (แผน: docs/plans/2026-12-18-sql-storage.md) =====
// core ยังเห็น db.<ตาราง> เป็น array เหมือนเดิม: load() คัดลอกจากแคชเฉพาะตารางที่ถูกแตะ save() เขียนเฉพาะแถวที่เปลี่ยน
const TABLE_PK = { po_line: ['po_id', 'line_no'], goods_receipt_line: ['gr_id', 'line_no'], issue_line: ['issue_order_id', 'line_no'], count_line: ['task_id', 'line_no'], user_warehouse: ['user_id', 'wh_id'] };
const TABLE_IDX = {
  inventory: ['wh_id', 'product_id', 'location_id', 'lot_id', 'pallet_id'], inventory_transaction: ['product_id', 'created_at', 'ref_doc_id', 'from_location_id', 'to_location_id'],
  audit_log: ['wh_id', 'at', 'entity_id'], location: ['wh_id', 'loc_code'], product: ['sku', 'barcode', 'category_id', 'owner_id'], product_uom: ['product_id', 'barcode'],
  purchase_order: ['wh_id', 'po_status'], po_line: ['product_id'], issue_order: ['wh_id', 'issue_status'], issue_line: ['product_id'], issue_allocation: ['issue_order_id', 'stock_id'],
  goods_receipt: ['po_id', 'wh_id'], goods_receipt_line: ['product_id'], lot: ['product_id'], serial: ['product_id', 'serial_no', 'stock_id'], pallet: ['lpn', 'location_id'],
  count_task: ['wh_id', 'status'], count_line: ['stock_id'], barcode_log: ['product_id'], attachment: ['ref_id', 'file_key'], customer: ['customer_code'], supplier: ['supplier_code']
};
const SAFE = /^_?[a-z][a-z0-9_]*$/;
const tq = t => `"t_${t}"`;
const C = new Map();   // ตาราง -> { rows: [แถว], text: [JSON], ids: [id], ord: [ลำดับ], at: Map(id -> index), flat: [bool], gen }
let M = new Map(), gen = 0;   // meta: คีย์ -> JSON
const made = new Set(), stm = new Map();
const isFlat = r => r === null || typeof r !== 'object' || Object.values(r).every(v => v === null || typeof v !== 'object');
function ensure(t) {
  if (made.has(t)) return; if (!SAFE.test(t)) throw new Error(`ชื่อตารางไม่ถูกต้อง: ${t}`);
  sql.exec(`CREATE TABLE IF NOT EXISTS ${tq(t)} (id TEXT PRIMARY KEY, ord INTEGER NOT NULL, v TEXT NOT NULL)`);
  for (const f of TABLE_IDX[t] || []) sql.exec(`CREATE INDEX IF NOT EXISTS "ix_${t}__${f}" ON ${tq(t)} (json_extract(v, '$.${f}'))`);
  made.add(t);
  stm.set(t, { up: sql.prepare(`INSERT INTO ${tq(t)} (id, ord, v) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET ord = excluded.ord, v = excluded.v`), del: sql.prepare(`DELETE FROM ${tq(t)} WHERE id = ?`), clr: sql.prepare(`DELETE FROM ${tq(t)}`) });
}
const tablesOnDisk = () => sql.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 't\\_%' ESCAPE '\\'").all().map(r => r.name.slice(2));
function cacheTable(t, rows, text, ids, ord) { const at = new Map(); ids.forEach((id, i) => at.set(id, i)); C.set(t, { rows, text, ids, ord, at, flat: rows.map(isFlat), gen: ++gen }); }
function loadAll() {
  C.clear(); M = new Map(sql.prepare('SELECT k, v FROM meta').all().map(r => [r.k, r.v]));
  for (const t of tablesOnDisk()) { if (!SAFE.test(t)) continue; ensure(t); const rs = sql.prepare(`SELECT id, ord, v FROM ${tq(t)} ORDER BY ord`).all(); cacheTable(t, rs.map(r => JSON.parse(r.v)), rs.map(r => r.v), rs.map(r => r.id), rs.map(r => r.ord)); }
}
const hasData = () => M.size > 0 || C.size > 0;
// สำเนาที่ส่งให้ core: แถวแบน = คัดลอกตื้น (เร็ว) แถวที่มี object ซ้อน = parse ใหม่จาก JSON (กัน core แก้ของในแคช)
const handed = new WeakMap();
function cloneTable(t) {
  const c = C.get(t); if (!c) return [];
  return c.rows.map((r, i) => { if (r === null || typeof r !== 'object') return r; const x = c.flat[i] ? { ...r } : JSON.parse(c.text[i]); handed.set(x, { gen: c.gen, i }); return x; });
}
const touchedOf = new WeakMap();   // db จาก load() -> Set ของตารางที่ถูกแตะ
const META_DEFAULT = { _draft_serial: '[]', _idem: '{}' };
function load() {
  const db = {}, touched = new Set(); touchedOf.set(db, touched);
  for (const t of C.keys()) Object.defineProperty(db, t, {
    configurable: true, enumerable: true,
    get() { const v = cloneTable(t); touched.add(t); Object.defineProperty(db, t, { value: v, writable: true, configurable: true, enumerable: true }); return v; },
    set(v) { touched.add(t); Object.defineProperty(db, t, { value: v, writable: true, configurable: true, enumerable: true }); }
  });
  for (const [k, v] of Object.entries(META_DEFAULT)) if (!M.has(k) && !C.has(k)) db[k] = JSON.parse(v);
  for (const [k, v] of M) db[k] = JSON.parse(v);
  const s = cur && getDev.get(cur);
  db._session = s ? JSON.parse(s.sess) : {};
  return db;
}
const rowId = (pk, r) => { const v = pk.map(k => r[k]); return v.some(x => x === undefined || x === null || x === '') ? null : v.join('|'); };
// เขียนตารางเดียว: แถวเดิมที่ไม่เปลี่ยนไม่ถูกเขียน · ลำดับ (ord) คงเดิมถ้าเป็นการต่อท้าย/ลบ ถ้าสลับลำดับเขียน ord ใหม่ทั้งตาราง
function writeTable(t, A) {
  ensure(t); const c = C.get(t) || { rows: [], text: [], ids: [], ord: [], at: new Map(), flat: [], gen: -1 }, S = stm.get(t);
  if (!Array.isArray(A)) A = [];
  const obj = A.length && A[0] !== null && typeof A[0] === 'object', pk = TABLE_PK[t] || (obj ? [Object.keys(A[0])[0]] : null);
  let ids = pk && A.every(r => r !== null && typeof r === 'object') ? A.map(r => rowId(pk, r)) : null;
  if (!ids || ids.some(x => x === null) || new Set(ids).size !== ids.length) ids = A.map((_, i) => '#' + i);
  const text = A.map(r => { const h = r !== null && typeof r === 'object' && handed.get(r); if (h && h.gen === c.gen && c.flat[h.i]) { const o = c.rows[h.i], ka = Object.keys(r); if (ka.length === Object.keys(o).length && ka.every(k => r[k] === o[k])) return c.text[h.i]; } return JSON.stringify(r); });
  const keep = new Set(ids), oldKept = c.ids.filter(id => keep.has(id)), kept = ids.filter(id => c.at.has(id));
  const tail = kept.length === oldKept.length && kept.every((id, i) => id === oldKept[i] && ids[i] === id);
  let next = c.ord.length ? Math.max(...c.ord.slice(-1), 0) + 1 : 0;
  const ord = ids.map((id, i) => tail && c.at.has(id) ? c.ord[c.at.get(id)] : tail ? next++ : i);
  let n = 0;
  for (const id of c.ids) if (!keep.has(id)) { S.del.run(id); n++; }
  ids.forEach((id, i) => { const j = c.at.get(id); if (j === undefined || c.text[j] !== text[i] || c.ord[j] !== ord[i]) { S.up.run(id, ord[i], text[i]); n++; } });
  const rows = A.map((r, i) => { const j = c.at.get(ids[i]); return j !== undefined && c.text[j] === text[i] ? c.rows[j] : JSON.parse(text[i]); });
  return { n, commit: () => cacheTable(t, rows, text, ids, ord) };
}
const putMeta = sql.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'), delMeta = sql.prepare('DELETE FROM meta WHERE k = ?');
// db จาก load() = เขียนเฉพาะตารางที่ถูกแตะ · object อื่น (ล้างข้อมูล/ตั้งค่าเริ่มต้น/กู้ข้อมูล) = แทนทั้งชุด ตารางที่ไม่มีใน object ถูกล้าง
function save(db) {
  const touched = touchedOf.get(db), full = !touched, done = [], meta = new Map();
  const keys = Object.keys(db).filter(k => k !== '_session');
  sql.exec('BEGIN');
  try {
    for (const k of keys) {
      const d = Object.getOwnPropertyDescriptor(db, k); if (!('value' in d)) continue;   // ตารางที่ไม่ถูกแตะ
      if (Array.isArray(d.value)) { if (full || touched.has(k)) done.push(writeTable(k, d.value)); }
      else meta.set(k, JSON.stringify(d.value === undefined ? null : d.value));
    }
    if (full) for (const t of C.keys()) if (!keys.includes(t)) done.push(writeTable(t, []));
    for (const [k, v] of meta) if (M.get(k) !== v) putMeta.run(k, v);
    if (full) for (const k of M.keys()) if (!meta.has(k)) delMeta.run(k);
    if (cur) putDev.run(cur, JSON.stringify(db._session || {}), stamp());
    sql.exec('COMMIT');
  } catch (e) { sql.exec('ROLLBACK'); throw e; }
  done.forEach(x => x.commit());
  if (full) M = meta; else for (const [k, v] of meta) M.set(k, v);
  if (full || touched.has('app_setting')) readIdle(peek());
}
// อ่านอย่างเดียวจากแคช (ไม่คัดลอก) ให้โค้ดเซิร์ฟเวอร์ที่ไม่ผ่าน core: ห้ามแก้ค่าที่ได้
const peek = () => new Proxy({}, { get: (_, k) => typeof k !== 'string' ? undefined : C.has(k) ? C.get(k).rows : M.has(k) ? JSON.parse(M.get(k)) : undefined });
// ข้อมูลทั้งก้อนเป็น JSON (สำรองรายวัน / โหมดซ้อม) และกู้กลับ
const dump = () => { const o = {}; for (const [k, v] of M) o[k] = JSON.parse(v); for (const [t, c] of C) o[t] = c.rows; return JSON.stringify(o); };
function restore(text) { const db = JSON.parse(text); core.migrate(db); const keep = cur; cur = ''; try { save(db); } finally { cur = keep; } }
const store = { load, save, peek, dump, restore };
loadAll();
// ย้ายจากที่เก็บแบบก้อนเดียว (doc.db) ครั้งแรก: เก็บก้อนเดิมไว้เป็น db_legacy ไม่ลบ
{ const old = getDoc.get('db'); if (old && !hasData()) { restore(old.v); sql.exec('BEGIN'); try { putDoc.run('db_legacy', old.v); sql.prepare('DELETE FROM doc WHERE k = ?').run('db'); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; } console.log(`ย้ายข้อมูลเป็นตาราง SQL แล้ว (${C.size} ตาราง)`); } }
if (hasData()) { const db = JSON.parse(dump()); core.migrate(db); const before = dump(); const keep = cur; cur = ''; try { save(db); } finally { cur = keep; } if (dump() !== before) console.log('ปรับโครงสร้างข้อมูลตามเวอร์ชันใหม่แล้ว'); }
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
async function practice(op, s, ctx, dev, extra) {
  const meta = practiceMeta();
  if (op === 'focus') { if (meta) practiceFocus.set(dev, { hash: String(extra || '').slice(0, 80), at: Date.now() }); return { ok: true }; }
  if (op === 'status') {
    if (!meta) return { active: false };
    let f = null; for (const [d, v] of practiceFocus) if (d !== dev && Date.now() - v.at < FOCUS_MS && (!f || v.at > f.at)) f = v;
    return { active: true, ...meta, focus: f };
  }
  if (!s.user || s.user.role !== 'ADMIN') throw err('FORBIDDEN', 'เริ่ม/จบโหมดซ้อมได้เฉพาะผู้ดูแลระบบ');
  if (op === 'start') {
    if (meta) throw err('PRACTICE_ON', 'กำลังอยู่ในโหมดซ้อมแล้ว');
    const m = { at: stamp(), by: s.user.full_name, wh_id: ctx.wh_id };
    sql.exec('BEGIN'); try { putDoc.run(PRACTICE_SNAP, store.dump()); putDoc.run(PRACTICE_META, JSON.stringify(m)); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; }
    practiceFocus.clear(); return { active: true, ...m, notes: await seedPractice(ctx) };
  }
  if (op === 'end') {
    const snap = getDoc.get(PRACTICE_SNAP); if (!meta || !snap) throw err('PRACTICE_OFF', 'ไม่ได้อยู่ในโหมดซ้อม');
    store.restore(snap.v);   // กู้ซ้ำได้ ถ้าหยุดกลางทางก่อนลบภาพก่อนซ้อม จบซ้อมอีกครั้งได้ผลเดิม
    sql.exec('BEGIN'); try { delDoc.run(PRACTICE_SNAP); delDoc.run(PRACTICE_META); sql.exec('COMMIT'); } catch (e) { sql.exec('ROLLBACK'); throw e; }
    practiceFocus.clear(); return { active: false };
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
    const keep = new Set((store.peek().attachment || []).map(a => a.file_key)), t = Date.now();
    for (const f of fs.readdirSync(FILES)) {
      const p = filePath(f), age = t - fs.statSync(p).mtimeMs;
      if (f.endsWith('.gone')) { if (keep.has(f.slice(0, -5))) fs.renameSync(p, p.slice(0, -5)); else if (age > KEEP_BACKUPS * 864e5) fs.unlinkSync(p); }
      else if (f.endsWith('.part')) { if (age > GRACE_MS) fs.unlinkSync(p); }
      else if (!keep.has(f) && age > GRACE_MS) { fs.renameSync(p, p + '.gone'); fs.utimesSync(p + '.gone', new Date(), new Date()); }
    }
  } catch (e) { console.error('pruneFiles', e); }
}
const fileOf = k => { const p = filePath(k); if (!fs.existsSync(p) && fs.existsSync(p + '.gone')) fs.renameSync(p + '.gone', p); return fs.existsSync(p) ? p : null; };

async function call(dev, m, a) {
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
  if (!PUBLIC.has(m)) {
    const s = await loggedIn();
    // ไม่เชื่อ user_id จากเครื่อง: ใช้คนที่เข้าระบบอยู่ในเครื่องนี้ คลังมาจากเครื่องได้ แต่ต้องเป็นคลังที่คนนั้นทำงาน (เมธอดอ่านหลายตัวไม่ผ่าน begin())
    const mine = new Set((s.my_whs || []).map(w => w.wh_id));
    a = a.map(v => { if (!isCtx(v)) return v; if (!mine.has(v.wh_id)) throw err('WRONG_WH', 'ไม่มีสิทธิ์ในคลังนี้'); return { user_id: s.user.user_id, wh_id: v.wh_id, lang: v.lang === 'en' ? 'en' : 'th' }; });
    if (NEED_CTX.has(m) && !a.some(isCtx)) throw err('FORBIDDEN', 'ต้องเข้าระบบด้วยสิทธิ์จัดการข้อมูล');
    // ผู้ใช้ของเจ้าของสินค้า (3PL) เรียกได้แค่รายงาน (ในรายงานเองตัดเหลือเฉพาะสินค้าของเขา) คำสั่งอ่านอื่นที่ไม่ตรวจสิทธิ์ใน core ถูกกันที่นี่
    if (s.user && s.user.owner_id && !OWNER_API.has(m)) throw err('FORBIDDEN', 'ผู้ใช้ของเจ้าของสินค้าดูได้เฉพาะรายงานของตัวเอง');
  }
  if (m === 'addAttachment') {
    const d = a[0] && typeof a[0] === 'object' ? a[0] : {}, k = String(d.file_key || '');
    const p = FILE_KEY.test(k) && fileOf(k), st = p ? fs.statSync(p) : null;
    if (!st) throw err('BAD_FILE', 'ยังไม่ได้ส่งตัวไฟล์ขึ้นเซิร์ฟเวอร์');
    a[0] = { ...d, size_bytes: st.size };
  }
  const r = await repo[m](...a);
  if (m === 'session' && r && typeof r === 'object') r.practice = practiceMeta();
  return r;
}

function backup() {
  try {
    const dir = path.join(DATA, 'backup'), f = path.join(dir, `wms-${stamp().slice(0, 10)}.json`);
    if (!fs.existsSync(f)) { const snap = getDoc.get(PRACTICE_SNAP); fs.writeFileSync(f, snap ? snap.v : store.dump()); }   // ระหว่างซ้อม สำรองข้อมูลก่อนซ้อม ไม่ใช่ข้อมูลซ้อม
    fs.readdirSync(dir).filter(x => /^wms-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().reverse().slice(KEEP_BACKUPS).forEach(x => fs.unlinkSync(path.join(dir, x)));
  } catch (e) { console.error('backup', e); }
  pruneFiles();
  dropDevs.run(new Date(Date.now() - DROP_DEVICE_DAYS * 864e5).toISOString());
}

// ไฟล์แนบ: ส่งขึ้นก่อน (PUT) แล้วค่อย addAttachment; เปิดดูได้เฉพาะคนที่เข้าระบบและทำงานในคลังของไฟล์นั้น
function fileRoute(req, res, key) {
  if (!FILE_KEY.test(key)) return send(res, 400, { error: { code: 'BAD_VALUE', message: 'รหัสไฟล์ไม่ถูกต้อง' } });
  const dev = String(req.headers['x-device'] || '');
  if (!/^[0-9a-f]{48}$/.test(dev) || !getDev.get(dev)) return send(res, 401, { error: { code: 'LOGIN', message: 'หมดเวลาเข้าระบบ เข้าระบบใหม่' } });
  const fail = e => send(res, e.code === 'LOGIN' ? 401 : e.code === 'NOT_FOUND' ? 404 : 400, { error: { code: e.code || 'SERVER', message: e.code ? e.message : 'เซิร์ฟเวอร์ทำงานผิดพลาด' } });
  if (req.method === 'GET') {
    return serial(async () => {
      enterDevice(dev); const s = await loggedIn(), a = (store.peek().attachment || []).find(x => x.file_key === key);
      if (!a || !fileOf(key)) throw err('NOT_FOUND', 'ไม่พบไฟล์');
      if (a.ref_type === 'PRODUCT') {
        // รูปสินค้าใช้ร่วมกันทุกคลัง แต่ผู้ใช้ของเจ้าของสินค้า (3PL) ดูได้เฉพาะสินค้าของเจ้าของตัวเอง
        const pr = (store.peek().product || []).find(x => x.product_id === a.ref_id);
        if (!pr || (s.user && s.user.owner_id && pr.owner_id !== s.user.owner_id)) throw err('WRONG_WH', 'ไม่มีสิทธิ์ดูรูปของสินค้านี้');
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
const settingOf = k => { try { const r = (store.peek().app_setting || []).find(x => x.key === k); return r ? String(r.value) : ''; } catch (e) { return ''; } };
const tokenOk = req => {
  const want = settingOf('api_token'), got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!want || !got) return false; const a = createHash('sha256').update(want).digest(), b = createHash('sha256').update(got).digest(); return timingSafeEqual(a, b);
};
function feed(url) {
  const db = store.peek(), since = Math.max(0, Number(url.searchParams.get('since')) || 0), lim = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 200));
  const by = (t, k, v) => (db[t] || []).find(x => x[k] === v) || {}, loc = id => id ? by('location', 'location_id', id).loc_code || null : null;
  const rows = (db.inventory_transaction || []).filter(t => t.txn_id > since).sort((a, b) => a.txn_id - b.txn_id).slice(0, lim).map(t => {
    const p = by('product', 'product_id', t.product_id), l = by('lot', 'lot_id', t.lot_id), sn = t.serial_id ? by('serial', 'serial_id', t.serial_id).serial_no : null;
    const ref = t.ref_doc_type === 'GR' ? by('goods_receipt', 'gr_id', t.ref_doc_id).gr_no : t.ref_doc_type === 'ISSUE' ? by('issue_order', 'issue_order_id', t.ref_doc_id).issue_no : null;
    return { txn_id: t.txn_id, at: t.created_at, type: t.txn_type, sku: p.sku || null, lot: l.lot_no && l.lot_no !== 'NO-LOT' ? l.lot_no : null, serial: sn, qty: t.qty_base, uom: p.base_uom || null, from: loc(t.from_location_id), to: loc(t.to_location_id), reason: t.reason_code || null, ref_type: t.ref_doc_type || null, ref_no: ref || null };
  });
  return { rows, next: rows.length ? rows[rows.length - 1].txn_id : since };
}
const hook = (m, a, result) => {
  const u = settingOf('webhook_url'); if (!u || typeof fetch !== 'function') return;
  const key = typeof a[a.length - 1] === 'string' ? a[a.length - 1] : null; if (!key || PUBLIC.has(m)) return;   // เฉพาะคำสั่งบันทึก (มี idempotency key)
  const body = JSON.stringify({ event: m, at: stamp(), key, result: result && typeof result === 'object' ? Object.fromEntries(Object.entries(result).filter(([, v]) => v == null || ['string', 'number', 'boolean'].includes(typeof v))) : null });
  fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', 'x-wms-event': m }, body, signal: AbortSignal.timeout(5000) }).catch(e => console.error('webhook', e.message));
};
const INBOUND = new Set(['product', 'supplier', 'customer', 'location']);
function inbound(req, res) {
  let size = 0; const parts = [];
  req.on('data', c => { size += c.length; if (size > MAX_BODY) { send(res, 413, { error: { code: 'TOO_LARGE', message: 'ข้อมูลใหญ่เกิน' } }); req.destroy(); } else parts.push(c); });
  req.on('end', () => {
    if (res.writableEnded) return;
    let b; try { b = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch (e) { return send(res, 400, { error: { code: 'BAD_JSON', message: 'ข้อมูลไม่ใช่ JSON' } }); }
    if (!INBOUND.has(b.entity) || !Array.isArray(b.rows)) return send(res, 400, { error: { code: 'BAD_VALUE', message: 'ต้องระบุ entity (product/supplier/customer/location) และ rows' } });
    serial(async () => {
      cur = ''; const db = store.peek(), u = db.app_user.find(x => x.role === 'ADMIN' && x.is_active), wh = db.warehouse.find(w => w.is_active);
      if (!u || !wh) throw err('NOT_FOUND', 'ไม่มีผู้ดูแลระบบ'); const key = String(req.headers['idempotency-key'] || '').slice(0, 40) || 'API-' + createHash('sha256').update(JSON.stringify(b)).digest('hex').slice(0, 32);
      return repo.importMaster(b.entity, b.rows, { user_id: u.user_id, wh_id: wh.wh_id }, key);
    }).then(r => send(res, 200, { result: r }), e => { if (!e.code) console.error(e); send(res, 400, { error: { code: e.code || 'SERVER', message: e.code ? e.message : 'เซิร์ฟเวอร์ทำงานผิดพลาด' } }); });
  });
}

const page = () => fs.readFileSync(HTML, 'utf8').replace('<script>\n\'use strict\';', '<script>window.WMS_API = \'/api\';</script>\n<script>\n\'use strict\';');
const send = (res, code, body, type = 'application/json; charset=utf-8') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return send(res, 200, page(), 'text/html; charset=utf-8');
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, ver: core.APP_VER, practice: !!practiceMeta() });
  if (url.pathname === '/api/feed' || url.pathname === '/api/inbound') {
    if (!tokenOk(req)) return send(res, 401, { error: { code: 'LOGIN', message: 'รหัส API ไม่ถูกต้องหรือยังไม่ได้เปิดการเชื่อม' } });
    if (url.pathname === '/api/feed') return req.method === 'GET' ? serial(async () => { cur = ''; return feed(url); }).then(r => send(res, 200, r), e => { console.error(e); send(res, 500, { error: { code: 'SERVER', message: 'เซิร์ฟเวอร์ทำงานผิดพลาด' } }); }) : send(res, 405, { error: { code: 'NOT_FOUND', message: 'ใช้ GET' } });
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
    serial(() => call(dev, body.m, body.a))
      .then(result => { send(res, 200, { result, ...(fresh ? { dev } : {}) }); hook(body.m, Array.isArray(body.a) ? body.a : [], result); })
      .catch(e => { if (!e.code) console.error(e); send(res, 200, { error: { code: e.code || 'SERVER', message: e.code ? e.message : 'เซิร์ฟเวอร์ทำงานผิดพลาด' }, ...(fresh ? { dev } : {}) }); });
  });
});

(async () => {
  if (!hasData()) { cur = ''; store.save(process.env.WMS_EMPTY === '1' ? core.seed() : await core.demoDb()); console.log('เริ่มฐานข้อมูลใหม่'); }
  else readIdle(store.peek());
  backup(); setInterval(backup, 3600e3);
  server.listen(PORT, '0.0.0.0', () => console.log(`WMS Lite ${core.APP_VER} ที่พอร์ต ${PORT}`));
})();
