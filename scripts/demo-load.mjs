#!/usr/bin/env node
/** หลัง demo-reset + ตั้งค่าเริ่มต้น: นำเข้า demo-excel/csv ทั้งชุดผ่าน API (ใช้ตอนเตรียม demo / remote) */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSV = path.join(ROOT, 'demo-excel/csv');
const BASE = (process.env.WMS_URL || 'http://127.0.0.1:8790').replace(/\/$/, '') + '/api';

const SETUP = {
  wh_name: 'คลังสาธิต',
  wh_code: 'DEMO01',
  full_name: 'ผู้ดูแลสาธิต',
  username: 'admin',
  pin: '1234'
};

const FILES = [
  { ent: 'supplier', file: '01-supplier.csv', map: ['supplier_code', 'supplier_name', 'phone'] },
  { ent: 'customer', file: '02-customer.csv', map: ['customer_code', 'customer_name', 'address'] },
  { ent: 'category', file: '03-category.csv', map: ['category_code', 'category_name'] },
  { ent: 'product', file: '04-product.csv', map: ['sku', 'product_name', 'category_id', 'barcode', 'base_uom', 'is_lot_tracked', 'is_serial_tracked', 'reorder_qty'] },
  { ent: 'location', file: '05-location.csv', map: ['loc_code', 'zone', 'storage_mode', 'max_pallet'] },
  { ent: 'app_user', file: '06-app_user.csv', map: ['username', 'full_name', 'role', 'default_wh_id', 'pin', 'all_wh'] },
  { ent: 'purchase_order', file: '07-purchase_order.csv', map: ['po_no', 'supplier_id', 'ordered_at', 'ordered_by', 'product_id', 'ordered_qty', 'uom_code', 'unit_cost'] },
  { ent: 'issue_order', file: '08-issue_order.csv', map: ['order_type', 'issue_no', 'customer_id', 'required_at', 'product_id', 'required_qty', 'uom_code'] }
];

let dev = process.env.WMS_DEV || '';

function parseCsv(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const sep = text.includes('\t') && text.split('\n')[0].split('\t').length > text.split('\n')[0].split(',').length ? '\t' : ',';
  const out = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else q = false;
    } else if (c === '"' && !cell.trim()) { q = true; cell = ''; }
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); out.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out.filter(r => r.some(x => String(x).trim()));
}

function rowsFrom(file, fields) {
  const lines = parseCsv(fs.readFileSync(path.join(CSV, file), 'utf8'));
  const head = lines[0].map(h => String(h).trim());
  if (head.length !== fields.length) throw new Error(`${file}: คาด ${fields.length} คอลัมน์ ได้ ${head.length}`);
  return lines.slice(1).map(cols => Object.fromEntries(fields.map((f, i) => [f, String(cols[i] ?? '').trim()])));
}

async function api(m, a, q) {
  const r = await fetch(`${BASE}/call`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(dev ? { 'x-device': dev } : {}) },
    body: JSON.stringify({ m, a, q })
  });
  const j = await r.json();
  if (j.dev) dev = j.dev;
  if (j.error) throw new Error(`${m}: [${j.error.code}] ${j.error.message}`);
  return j.result;
}

async function main() {
  const health = await fetch(`${BASE}/health`).then(r => r.json());
  console.log('WMS', health.ver);

  let s = await api('session', []);
  if (!(s.warehouse || []).length) {
    console.log('→ setup', SETUP.wh_code);
    await api('setup', [SETUP, 'DEMO-SETUP-' + Date.now()]);
    s = await api('session', []);
  }

  const adm = (s.users || []).find(u => u.username === SETUP.username) || s.users[0];
  const wh = (s.warehouses || []).find(w => w.wh_code === SETUP.wh_code) || s.warehouses[0];
  if (!adm || !wh) throw new Error('ไม่พบ admin หรือคลังหลัง setup');

  console.log('→ login', adm.username, wh.wh_code);
  await api('login', [adm.user_id, SETUP.pin, wh.wh_id]);
  const ctx = { user_id: adm.user_id, wh_id: wh.wh_id, lang: 'th' };

  for (const { ent, file, map } of FILES) {
    const rows = rowsFrom(file, map);
    console.log(`→ import ${ent} (${rows.length} แถว)`);
    await api('importCheck', [ent, rows, ctx]);
    const o = await api('importMaster', [ent, { rows, skip: false }, ctx, 'DEMO-XIN-' + ent + '-' + Date.now()]);
    console.log(`   เพิ่ม ${o.added || 0} แก้ ${o.updated || 0}`);
  }

  console.log('\nพร้อม demo: เข้า admin / 1234 · คลัง DEMO01 · PO-DEMO-0001 · ยิง 8850000999002');
}

main().catch(e => { console.error(e.message || e); process.exit(1); });