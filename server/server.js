'use strict';
// เซิร์ฟเวอร์กลาง WMS Lite: รันกฎชุดเดียวกับแอป (ตัดจาก index.html ช่วง ==core-start== ถึง ==core-end==) เก็บข้อมูลใน SQLite
// ไม่มีแพ็กเกจภายนอก ต้องใช้ Node 22.13+ (node:sqlite)
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 8790;
const HTML = process.env.WMS_HTML || path.join(__dirname, 'index.html');
const DATA = process.env.WMS_DATA || path.join(__dirname, 'data');
const KEEP_BACKUPS = 30;
const MAX_BODY = 50e6;

function loadCore() {
  const html = fs.readFileSync(HTML, 'utf8'), a = html.indexOf('/* ==core-start=='), b = html.indexOf('/* ==core-end== */');
  if (a < 0 || b < a) throw new Error(`ไม่พบช่วง ==core-start== / ==core-end== ใน ${HTML}`);
  const ctx = vm.createContext({ console, crypto: globalThis.crypto, setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, structuredClone });
  return vm.runInContext(`'use strict';${html.slice(a, b)};({ createRepo, seed, demoDb, migrate, TABLES, RepoError, APP_VER })`, ctx, { filename: 'core.js' });
}
const core = loadCore();

fs.mkdirSync(path.join(DATA, 'backup'), { recursive: true });
const sql = new DatabaseSync(path.join(DATA, 'wms.sqlite'));
sql.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS doc (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS device (dev TEXT PRIMARY KEY, sess TEXT NOT NULL, seen_at TEXT NOT NULL)`);
const getDoc = sql.prepare('SELECT v FROM doc WHERE k = ?'), putDoc = sql.prepare('INSERT INTO doc (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
const getDev = sql.prepare('SELECT sess FROM device WHERE dev = ?'), putDev = sql.prepare('INSERT INTO device (dev, sess, seen_at) VALUES (?, ?, ?) ON CONFLICT(dev) DO UPDATE SET sess = excluded.sess, seen_at = excluded.seen_at');

// _session ในแอปคือ "ของเครื่องนี้" บนเซิร์ฟเวอร์จึงแยกตาม token ของเครื่อง ส่วนข้อมูลอื่นใช้ร่วมกัน
let cur = '', text = null;
const stamp = () => new Date().toISOString();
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
    text = s;
  }
};
const repo = core.createRepo(store);

// เขียน/อ่านทีละคำขอ เมธอดของ Repo เป็น async จึงต้องต่อคิว กันสองคำขออ่านข้อมูลก้อนเดียวกันแล้วบันทึกทับกัน
let queue = Promise.resolve();
const serial = fn => { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; };

const PUBLIC = new Set(['session', 'login', 'logout', 'setup']);
const NEED_CTX = new Set(['reset', 'clear']);
const isCtx = v => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 2 && 'user_id' in v && 'wh_id' in v;
const err = (code, message) => Object.assign(new Error(message), { code });

async function call(dev, m, a) {
  // เมธอดขึ้นต้นด้วย _ เป็นตัวช่วยภายในที่รับ db ตรง ๆ และไม่ตรวจสิทธิ์เอง ห้ามเรียกจากเครื่อง
  if (typeof m !== 'string' || m[0] === '_' || !Object.prototype.hasOwnProperty.call(repo, m) || typeof repo[m] !== 'function') throw err('NOT_FOUND', `ไม่มีคำสั่ง ${m}`);
  if (!Array.isArray(a)) a = [];
  cur = dev;
  if (!PUBLIC.has(m)) {
    const s = await repo.session();
    if (!s.logged || !s.user) throw err('LOGIN', 'หมดเวลาเข้าระบบ เข้าระบบใหม่');
    // ไม่เชื่อ user_id จากเครื่อง: ใช้คนที่เข้าระบบอยู่ในเครื่องนี้ คลังมาจากเครื่องได้ แต่ต้องเป็นคลังที่คนนั้นทำงาน (เมธอดอ่านหลายตัวไม่ผ่าน begin())
    const mine = new Set((s.my_whs || []).map(w => w.wh_id));
    a = a.map(v => { if (!isCtx(v)) return v; if (!mine.has(v.wh_id)) throw err('WRONG_WH', 'ไม่มีสิทธิ์ในคลังนี้'); return { user_id: s.user.user_id, wh_id: v.wh_id }; });
    if (NEED_CTX.has(m) && !a.some(isCtx)) throw err('FORBIDDEN', 'ต้องเข้าระบบด้วยสิทธิ์จัดการข้อมูล');
  }
  return repo[m](...a);
}

function backup() {
  try {
    const dir = path.join(DATA, 'backup'), f = path.join(dir, `wms-${stamp().slice(0, 10)}.json`);
    if (text == null) store.load();
    if (!fs.existsSync(f)) fs.writeFileSync(f, text);
    fs.readdirSync(dir).filter(x => /^wms-\d{4}-\d{2}-\d{2}\.json$/.test(x)).sort().reverse().slice(KEEP_BACKUPS).forEach(x => fs.unlinkSync(path.join(dir, x)));
  } catch (e) { console.error('backup', e); }
}

const page = () => fs.readFileSync(HTML, 'utf8').replace('<script>\n\'use strict\';', '<script>window.WMS_API = \'/api\';</script>\n<script>\n\'use strict\';');
const send = (res, code, body, type = 'application/json; charset=utf-8') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return send(res, 200, page(), 'text/html; charset=utf-8');
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, ver: core.APP_VER });
  if (req.method !== 'POST' || url.pathname !== '/api/call') return send(res, 404, { error: { code: 'NOT_FOUND', message: 'ไม่พบหน้า' } });
  let size = 0; const parts = [];
  req.on('data', c => { size += c.length; if (size > MAX_BODY) { send(res, 413, { error: { code: 'TOO_LARGE', message: 'ข้อมูลใหญ่เกิน' } }); req.destroy(); } else parts.push(c); });
  req.on('end', () => {
    if (res.writableEnded) return;
    let body; try { body = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch (e) { return send(res, 400, { error: { code: 'BAD_JSON', message: 'ข้อมูลที่ส่งมาไม่ใช่ JSON' } }); }
    let dev = String(req.headers['x-device'] || ''), fresh = false;
    if (!/^[0-9a-f]{48}$/.test(dev) || !getDev.get(dev)) { dev = randomBytes(24).toString('hex'); putDev.run(dev, '{}', stamp()); fresh = true; }
    serial(() => call(dev, body.m, body.a))
      .then(result => send(res, 200, { result, ...(fresh ? { dev } : {}) }))
      .catch(e => { if (!e.code) console.error(e); send(res, 200, { error: { code: e.code || 'SERVER', message: e.code ? e.message : 'เซิร์ฟเวอร์ทำงานผิดพลาด' }, ...(fresh ? { dev } : {}) }); });
  });
});

(async () => {
  if (!getDoc.get('db')) { cur = ''; store.save(process.env.WMS_EMPTY === '1' ? core.seed() : await core.demoDb()); console.log('เริ่มฐานข้อมูลใหม่'); }
  backup(); setInterval(backup, 3600e3);
  server.listen(PORT, '0.0.0.0', () => console.log(`WMS Lite ${core.APP_VER} ที่พอร์ต ${PORT}`));
})();
