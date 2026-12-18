#!/usr/bin/env python3
"""One MC3390R screen recording per WMS scope topic, plus a local HTML player."""
import json, os, socket, base64, subprocess, time, pathlib, traceback

SER = '192.168.3.124:4000'
PORT = 9225
OUT = pathlib.Path('/Users/kriangkrai/Projects/Inventory/test-videos')
OUT.mkdir(parents=True, exist_ok=True)
PAGE = None

PRE = r'''
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shown = el => {
  if (!el) return false;
  for (let n = el; n; n = n.parentElement) {
    const s = getComputedStyle(n);
    if (s.display === 'none' || s.visibility === 'hidden') return false;
  }
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1;
};
const q = sel => [...document.querySelectorAll(sel)].find(shown);
async function press(sel) {
  const el = q(sel);
  if (!el) throw new Error('ไม่พบ ' + sel);
  el.scrollIntoView({block:'center'});
  el.click();
  await sleep(750);
}
async function pressText(t) {
  const el = [...document.querySelectorAll('button,a')].find(e => shown(e) && (e.innerText || '').replace(/\s+/g, ' ').includes(t));
  if (!el) throw new Error('ไม่พบข้อความ ' + t);
  el.scrollIntoView({block:'center'});
  el.click();
  await sleep(800);
}
async function login(who, pin) {
  if (App.logged) { await Repo.logout(); await App.enter(); await sleep(600); }
  if (q('[data-act="who"]')) await press('[data-act="who"]');
  await pressText(who);
  for (let i = 0; i < 6; i++) { const d = q('[data-act="del"]'); if (d) d.click(); }
  await sleep(250);
  for (const d of String(pin)) await press(`[data-act="n"][data-n="${d}"]`);
  await press('[data-act="go"]');
  await sleep(900);
}
async function shot(code) {
  Scanner.lastCode = ''; Scanner.lastAt = 0; Scanner.busy = false;
  await Scanner.fire(code);
  await sleep(1100);
}
async function go(h) {
  if (location.hash !== h) location.hash = h;
  else await App.route();
  await sleep(1100);
}
async function fresh() {
  if (!App.logged || !App.user || App.user.role !== 'ADMIN') {
    if (App.logged) { await Repo.logout(); await App.enter(); await sleep(400); }
    await login('ผู้ดูแลระบบ', '1234');
  }
  await Repo.reset(App.ctx);
  await App.enter();
  await sleep(400);
}
async function ready(who) {
  await fresh();
  await login(who || 'ผู้ดูแลระบบ', '1234');
}
const snap = () => ((document.querySelector('#toast') && document.querySelector('#toast').innerText) || '').trim();
'''

def adb(*args, timeout=40):
    return subprocess.run(['adb', '-s', SER, *args], check=False, capture_output=True, text=True, timeout=timeout)

def page_id():
    raw = subprocess.check_output(['curl', '-s', f'http://127.0.0.1:{PORT}/json'], text=True)
    pages = [p for p in json.loads(raw) if p.get('type') == 'page']
    hit = next((p for p in pages if 'wms-lite' in p.get('url', '') or 'github.io' in p.get('url', '')), None)
    if not hit and pages:
        hit = pages[0]
    if not hit:
        raise RuntimeError('no webview page')
    return hit['id']

def cdp(expr, timeout=150):
    global PAGE
    key = base64.b64encode(os.urandom(16)).decode()
    s = socket.create_connection(('127.0.0.1', PORT), timeout=10)
    s.settimeout(timeout)
    path = f'/devtools/page/{PAGE}'
    s.sendall(f'GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n'.encode())
    buf = b''
    while b'\r\n\r\n' not in buf:
        buf += s.recv(4096)
    payload = json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": expr, "awaitPromise": True, "returnByValue": True}}).encode()
    n = len(payload)
    mask = os.urandom(4)
    if n < 126:
        hdr = bytes([0x81, 0x80 | n])
    else:
        hdr = bytes([0x81, 0xFE]) + n.to_bytes(2, 'big')
    s.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))
    def rd(n):
        b = b''
        while len(b) < n:
            c = s.recv(n - len(b))
            if not c:
                raise EOFError
            b += c
        return b
    while True:
        h = rd(2)
        ln = h[1] & 127
        if ln == 126:
            ln = int.from_bytes(rd(2), 'big')
        elif ln == 127:
            ln = int.from_bytes(rd(8), 'big')
        if h[1] & 128:
            rd(4)
        data = rd(ln)
        if (h[0] & 15) != 1:
            continue
        msg = json.loads(data)
        if msg.get('id') == 1:
            s.close()
            res = msg['result']
            if 'exceptionDetails' in res:
                d = res['exceptionDetails']
                desc = (d.get('exception') or {}).get('description') or d.get('text')
                raise RuntimeError(str(desc)[:900])
            return res.get('result', {}).get('value')

ENC = OUT / 'encode'
FRAMES = pathlib.Path('/tmp/wms-frames')

def wake():
    adb('shell', 'input', 'keyevent', '224')

def grab(folder, stop):
    i = 0
    while not stop.is_set():
        dest = folder / f'{i:04d}.png'
        r = subprocess.run(['adb', '-s', SER, 'exec-out', 'screencap', '-p'], capture_output=True)
        data = r.stdout
        cut = data.find(b'\x89PNG')
        if cut >= 0 and r.returncode == 0:
            dest.write_bytes(data[cut:])
            i += 1
        else:
            time.sleep(0.15)

def encode(folder, dest):
    files = sorted(folder.glob('*.png'))
    if len(files) < 2:
        return 0
    listing = OUT / '_frames.txt'
    listing.write_text('\n'.join(p.as_uri() for p in files) + '\n', encoding='utf-8')
    r = subprocess.run([str(ENC), str(listing), str(dest)], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError((r.stderr or r.stdout or 'encode failed')[:400])
    return dest.stat().st_size if dest.exists() else 0

def record(name, body):
    import threading
    folder = FRAMES / name
    if folder.exists():
        for p in folder.glob('*.png'):
            p.unlink()
    folder.mkdir(parents=True, exist_ok=True)
    wake()
    stop = threading.Event()
    thread = threading.Thread(target=grab, args=(folder, stop), daemon=True)
    thread.start()
    time.sleep(0.3)
    err = None
    note = ''
    try:
        note = cdp("(async () => {\n" + PRE + body + "\nreturn snap();\n})()", timeout=180) or ''
    except Exception as e:
        err = str(e).split('\n')[0][:500]
    time.sleep(0.6)
    stop.set()
    thread.join(timeout=5)
    local = OUT / f'{name}.mp4'
    size = 0
    try:
        size = encode(folder, local)
    except Exception as e:
        err = (err + ' | ' if err else '') + str(e)[:300]
    print(f'{name} bytes={size} frames={len(list(folder.glob("*.png")))} err={err or "-"} note={note[:80]!r}', flush=True)
    return {'file': name + '.mp4', 'bytes': size, 'error': err, 'note': note}

CLIPS = []

def add(name, title, section, caption, body):
    CLIPS.append({'name': name, 'title': title, 'section': section, 'caption': caption, 'body': body})

add('01-login', 'เข้าสู่ระบบ', '5. การเข้าใช้',
    'เลือกผู้ดูแลระบบ แล้วใส่ PIN 1234 จนเข้าหน้าคลัง',
    r'''
await fresh();
await sleep(500);
await pressText('ผู้ดูแลระบบ');
for (const d of '1234') await press(`[data-act="n"][data-n="${d}"]`);
await press('[data-act="go"]');
await sleep(1600);
''')

add('02-wrong-pin', 'PIN ผิด', '5. การเข้าใช้',
    'ระบบไม่มีหน้าลืมรหัสผ่าน PIN ถูกเก็บในเครื่องนี้ ใส่ 0000 แล้วระบบไม่ให้เข้าและล้างรหัสบนจอ',
    r'''
await fresh();
await pressText('ผู้ดูแลระบบ');
for (const d of '0000') await press(`[data-act="n"][data-n="${d}"]`);
await press('[data-act="go"]');
await sleep(2200);
''')

add('03-switch-user', 'เปลี่ยนผู้ใช้', '5. การเข้าใช้',
    'กดชื่อที่แถบหัว ยืนยันออกจากระบบ แล้วกลับมาที่รายชื่อผู้ใช้',
    r'''
await ready('ผู้ดูแลระบบ');
await press('#btnUser');
await press('#sheet [data-act="yes"]');
await sleep(1600);
''')

add('04-switch-warehouse', 'เปลี่ยนคลัง', '2. ขอบเขตของข้อมูล',
    'สลับจากคลังศรีราชาไปคลังชลบุรี แล้วสลับกลับ ของคนละคลังไม่ปนกัน',
    r'''
await ready('ผู้ดูแลระบบ');
await press('#btnWh');
const other = [...document.querySelectorAll('#sheet [data-act="sel"]')].find(b => !b.classList.contains('on'));
if (!other) throw new Error('ไม่พบคลังอื่น');
other.click();
await sleep(1600);
await press('#btnWh');
const back = [...document.querySelectorAll('#sheet [data-act="sel"]')].find(b => (b.innerText||'').includes('ศรีราชา'));
if (back) { back.click(); await sleep(1400); }
''')

add('05-receive', 'รับเข้าตาม PO', '6. รับเข้า',
    'เปิด PO-2026-0004 ยิงกล่อง 2 ชิ้น ระบบเสนอช่อง เก็บเป็นร่าง แล้วยืนยันรับ',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/receive');
await go('#/receive/4');
await shot('8850000001003');
const qty = document.querySelector('#qty');
if (qty) { qty.value = '2'; qty.dispatchEvent(new Event('input', {bubbles:true})); await sleep(700); }
await press('[data-act="qtyOk"]');
await sleep(600);
await press('[data-act="add"]');
await sleep(700);
await press('[data-act="finish"]');
await sleep(1200);
await press('[data-act="post"]');
await sleep(1800);
''')

add('06-unknown-barcode', 'บาร์โค้ดที่ยังไม่รู้จัก', '6. รับเข้า',
    'ยิงรหัสที่ไม่มีในระบบ แล้วผูกเข้าหน่วยของสินค้าในใบ ครั้งถัดไประบบจำรหัสนี้',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/receive/4');
await shot('NEWVENDOR01');
await sleep(1400);
const link = q('[data-act="link"]');
if (!link) throw new Error('ไม่เปิดหน้าผูกบาร์โค้ด');
link.click();
await sleep(1800);
''')

add('07-gr-reverse', 'ยกเลิกใบรับที่ยืนยันแล้ว', '6. รับเข้า',
    'เปิดใบรับเดิมที่ของถูกย้ายหรือจองไปแล้ว ระบบไม่ให้ยกเลิก และบอกให้ใช้ปรับยอด',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/grlist');
await sleep(800);
await press('[data-act="g"]');
await sleep(1200);
await press('#sheet [data-act="yes"]');
await sleep(2200);
''')

add('08-customer-return', 'รับคืนจากลูกค้า', '7. รับคืนและรับโอน',
    'หัวหน้าหรือผู้ดูแลเปิดใบรับคืน เลือกลูกค้า แล้วยิงสินค้าที่คืน',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/receive/extra');
await press('[data-act="ret"]');
await sleep(700);
await press('#sheet [data-act="sel"]');
await sleep(1200);
await shot('8850000001003');
const qty = document.querySelector('#qty');
if (qty) { qty.value = '1'; qty.dispatchEvent(new Event('input', {bubbles:true})); await sleep(600); }
if (q('[data-act="qtyOk"]')) await press('[data-act="qtyOk"]');
if (q('[data-act="add"]')) await press('[data-act="add"]');
await sleep(1500);
''')

add('09-issue-return', 'รับคืนจากใบเบิก', '7. รับคืนและรับโอน',
    'ส่งออกใบที่หยิบครบแล้ว แล้วเปิดรับคืนจากใบนั้น ของที่คืนต้องเป็นของใบนั้น',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/issue');
const card = [...document.querySelectorAll('a.card')].find(a => shown(a) && /PICKED|SO-/.test(a.innerText||''));
if (!card) throw new Error('ไม่พบใบที่หยิบแล้ว');
card.click();
await sleep(1200);
if (q('[data-act="ship"]')) {
  await press('[data-act="ship"]');
  await sleep(900);
  if (q('#sheet [data-act="ok"]')) await press('#sheet [data-act="ok"]');
  await sleep(1500);
}
await go('#/receive/extra');
await press('[data-act="wd"]');
await sleep(900);
if (q('#sheet [data-act="sel"]')) { await press('#sheet [data-act="sel"]'); await sleep(1600); }
''')

add('10-move', 'ย้ายและเก็บเข้าช่อง', '8. ย้ายและเก็บ',
    'ยิงช่องต้นทาง เลือกของ เลือกช่องที่ระบบแนะนำ แล้วยืนยันย้าย',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/move');
await sleep(600);
await shot('A-01-02');
if (q('[data-act="row"]')) await press('[data-act="row"]');
if (q('[data-act="next"]')) await press('[data-act="next"]');
await sleep(500);
if (q('[data-act="sug"]')) await press('[data-act="sug"]');
if (q('[data-act="ok"]')) { await press('[data-act="ok"]'); await sleep(1600); }
''')

add('11-issue-pick', 'จองแล้วหยิบ', '9. เบิก ขาย และโอนคลัง',
    'เปิดใบเบิกที่จองไว้ เข้าหน้าหยิบ ยิงช่องที่ระบบบอก แล้วยิงสินค้า ลำดับจ่ายเป็น Lot ที่รับก่อน',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/issue/8');
await sleep(1400);
await press('[data-act="pick"]');
await sleep(1400);
const loc = (document.querySelector('.plate b') || {}).textContent || '';
if (loc.trim()) await shot(loc.trim());
const sku = [...document.querySelectorAll('.mono')].map(e => (e.textContent||'').trim()).find(t => t.startsWith('SKU-'));
if (sku) await shot(sku);
await sleep(1600);
''')

add('12-stock', 'ดูสต็อกและประวัติ', '10. สต็อก',
    'ยิงสินค้าแล้วดูคงเหลือ พร้อมใช้ ที่จอง และประวัติการเคลื่อนไหว',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/stock');
await shot('8850000001002');
await sleep(1400);
if (q('[data-act="tab"][data-t="hist"]')) { await press('[data-act="tab"][data-t="hist"]'); await sleep(1600); }
''')

add('13-adjust', 'ปรับยอด', '10. สต็อก',
    'เลือกเหตุผลเสียหาย ลดยอด 1 ชิ้น แล้วยืนยัน ยืนยันแล้วแก้ตัวเลขจากหน้านี้ไม่ได้',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/stock');
await shot('8850000001003');
await sleep(800);
if (q('[data-act="sel"]') && !q('[data-act="adj"]')) await press('[data-act="sel"]');
await press('[data-act="adj"]');
const minus = q('[data-step="-1"]');
if (minus) { minus.click(); await sleep(700); }
await press('[data-act="next"]');
await press('[data-act="why"][data-k="DAMAGE"]');
await sleep(800);
await press('[data-act="ok"]');
await sleep(1800);
''')

add('14-count', 'นับสต็อก', '11. นับสต็อก',
    'ยิงช่องเพื่อเปิดใบนับ ช่องถูกล็อกระหว่างนับ แล้วยกเลิกใบ ยอดไม่เปลี่ยน',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/count');
await shot('A-02-01');
await sleep(1600);
await press('[data-act="cancel"]');
await sleep(700);
await press('#sheet [data-act="yes"]');
await sleep(1600);
''')

add('15-rfid-read', 'อ่าน RFID และป้ายใกล้สุด', '12. RFID',
    'เหนี่ยวอ่านแท็กบนหัวอ่านของ MC3390R เรียงตามจำนวนครั้งที่อ่าน ใบที่อ่านมากสุดใบเดียวได้คำว่าใกล้สุด',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/rfid/read/stock');
await sleep(800);
Rfid.startInv();
await sleep(4000);
Rfid.halt(true);
if (App.render) App.render(false);
await sleep(2200);
''')

add('16-rfid-receive', 'รับเข้าด้วย RFID', '12. RFID',
    'เปิดรับเข้าใบ PO แล้วสลับเป็น RFID อ่านแท็ก แท็กใหม่ให้เลือกสินค้าในใบ แท็กที่รับแล้วไม่รับซ้ำ',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/rfid/read/receive/4');
await sleep(800);
Rfid.startInv();
await sleep(3500);
Rfid.halt(true);
if (App.render) App.render(false);
await sleep(2000);
''')

add('17-rfid-issue', 'เบิกด้วย RFID', '12. RFID',
    'เปิดใบที่จองแล้วสลับเป็น RFID อ่านได้เฉพาะกล่องของใบนั้น',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/rfid/read/issue/8');
await sleep(800);
Rfid.startInv();
await sleep(3500);
Rfid.halt(true);
if (App.render) App.render(false);
await sleep(2000);
''')

add('18-reports', 'รายงานทั้ง 14 รายการ', '13. รายงาน',
    'เปิดทีละรายงานของคลังที่เลือกอยู่: คงเหลือ มูลค่า รับจ่าย จุดสั่งซื้อ หมดอายุ ค้างสต็อก จุดเติม ผังแร็ค สต็อกการ์ด อายุสต็อก PO ค้าง ใบงานค้าง ปรับยอด และบาร์โค้ด',
    r'''
await ready('ผู้ดูแลระบบ');
for (const k of ['stock','value','move','reorder','expiry','dead','replen','rack','card','aging','po','issue','adjust','barcode']) {
  await go('#/report/' + k);
  await sleep(700);
}
''')

add('19-master', 'ข้อมูลหลัก', '14. ข้อมูลหลัก',
    'เปิดเมนูข้อมูลหลัก แล้วเข้าสินค้าและช่องเก็บ ของที่ปิดใช้งานแล้วนำไปใช้ต่อไม่ได้',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/master');
await sleep(900);
await go('#/master/product');
await sleep(1400);
await go('#/master/location');
await sleep(1400);
await go('#/master/supplier');
await sleep(1200);
''')

add('20-labels', 'ป้ายและ LPN', '15. ป้ายและการสำรองข้อมูล',
    'เปิดข้อมูลป้าย แล้วสร้างเลข LPN ใหม่ 2 ใบ ระบบส่งข้อมูลให้โปรแกรมพิมพ์ ไม่พิมพ์จากตัวปืน',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/labels');
await sleep(1200);
await go('#/labels/lpn');
await sleep(800);
const qty = document.querySelector('#qty');
if (qty) { qty.value = '2'; qty.dispatchEvent(new Event('input', {bubbles:true})); await sleep(700); }
await press('[data-act="mk"]');
await sleep(2000);
''')

add('21-permissions', 'กำหนดสิทธิ์', '4. สิทธิ์เริ่มต้น',
    'สมชายเป็นพนักงาน กดปรับยอดไม่ได้ ผู้ดูแลเปิดสิทธิ์ปรับยอดให้ OPERATOR แล้วสมชายเปิดหน้าปรับยอดได้ ADMIN ทำได้ทุกเรื่องเสมอ',
    r'''
await ready('สมชาย ใจดี');
await go('#/stock');
await shot('8850000001003');
await sleep(700);
if (q('[data-act="sel"]') && !q('[data-act="adj"]')) await press('[data-act="sel"]');
if (q('[data-act="adj"]')) { await press('[data-act="adj"]'); await sleep(1600); }
await login('ผู้ดูแลระบบ', '1234');
await go('#/settings');
await sleep(600);
const box = document.querySelector('[data-perm="adjust"][data-role="OPERATOR"]');
if (box && !box.checked) { box.click(); await sleep(600); }
document.querySelector('#main').scrollTop = document.querySelector('#main').scrollHeight;
await sleep(800);
await press('[data-act="save"]');
await sleep(1200);
await login('สมชาย ใจดี', '1234');
await go('#/stock');
await shot('8850000001003');
await sleep(600);
if (q('[data-act="sel"]') && !q('[data-act="adj"]')) await press('[data-act="sel"]');
if (q('[data-act="adj"]')) { await press('[data-act="adj"]'); await sleep(1800); }
''')

add('22-settings', 'ค่าตั้งระบบ', '16. ค่าตั้งระบบ',
    'ผู้ดูแลตั้งเปอร์เซ็นต์รับเกินทั้งระบบ และรูปแบบรหัสช่อง แล้วบันทึก',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/settings');
await sleep(800);
const i = document.querySelector('[name=over_receive_pct]');
i.focus(); i.value = '5'; i.dispatchEvent(new Event('input', {bubbles:true}));
await sleep(900);
const sel = document.querySelector('[name=loc_pattern]');
sel.value = 'RLS'; sel.dispatchEvent(new Event('change', {bubbles:true}));
await sleep(900);
document.querySelector('#main').scrollTop = 420;
await sleep(900);
await press('[data-act="save"]');
await sleep(1500);
''')

add('23-scan', 'ยิงบาร์โค้ดโดยไม่มีช่องพิมพ์', '17. การยิงบาร์โค้ด',
    'หน้าสต็อกไม่มีช่องพิมพ์จนกว่าจะกดพิมพ์เอง กดอีกครั้งช่องปิด รหัสที่ไม่มีในระบบขึ้นว่าไม่พบ และยิงใส่ช่องจำนวนไม่ได้',
    r'''
await ready('ผู้ดูแลระบบ');
await go('#/stock');
await sleep(600);
const kbd = q('[data-act="kbd"]');
if (kbd) { kbd.click(); await sleep(1100); kbd.click(); await sleep(900); }
await shot('ไม่มีสินค้าตัวนี้');
await sleep(1400);
await go('#/receive/4');
await press('[data-act="line"]');
const qty = document.querySelector('#qty');
if (qty) qty.focus();
for (const ch of 'ABC123') {
  document.dispatchEvent(new KeyboardEvent('keydown', {key: ch, bubbles: true, cancelable: true}));
  await sleep(90);
}
document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}));
await sleep(1800);
''')

add('24-selftest', 'Self-test', '15. ป้ายและการสำรองข้อมูล',
    'เปิด Self-test จากข้อมูลหลัก ตรวจกฎธุรกิจในเครื่องนี้โดยไม่แตะข้อมูลจริง',
    r'''
await ready('ผู้ดูแลระบบ');
location.hash = '#/selftest';
for (let i = 0; i < 40; i++) {
  const t = document.body.innerText || '';
  if (t.includes('ผ่านทั้งหมด') || t.includes('ไม่ผ่าน')) break;
  await sleep(500);
}
await sleep(800);
const el = document.querySelector('#main');
for (let i = 0; i < 5; i++) { el.scrollTop += 520; await sleep(700); }
''')

def write_html(results):
    by = {r['name']: r for r in results}
    blocks = []
    section = None
    for c in CLIPS:
        r = by.get(c['name'], {})
        if c['section'] != section:
            section = c['section']
            blocks.append(f'<h2>{section}</h2>')
        err = r.get('error')
        status = 'อัดไม่สำเร็จ' if err or not r.get('bytes') else 'อัดจากจอ MC3390R'
        extra = f'<p class="err">{err}</p>' if err else ''
        blocks.append(f'''<article>
<h3>{c["title"]}</h3>
<p>{c["caption"]}</p>
<p class="meta">{status}</p>
<video controls preload="metadata" src="{c["name"]}.mp4"></video>
{extra}
</article>''')
    html = f'''<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ผลการทดสอบ WMS Lite บน MC3390R</title>
<style>
body{{margin:0;font-family:"Segoe UI","Noto Sans Thai",sans-serif;background:#f4f6f8;color:#121820}}
main{{max-width:880px;margin:0 auto;padding:24px 16px 64px}}
h1{{font-size:28px;margin:0 0 8px}}
h2{{font-size:20px;margin:28px 0 8px}}
article{{background:#fff;border:1px solid #d5dde6;border-radius:12px;padding:16px;margin:12px 0}}
h3{{margin:0 0 8px;font-size:22px}}
p{{margin:0 0 8px;line-height:1.45}}
.meta{{color:#5d6874;font-size:14px}}
.err{{color:#9b1c1c}}
video{{width:100%;max-width:480px;background:#000;border-radius:8px}}
.lead{{color:#3a4654}}
</style>
</head>
<body>
<main>
<h1>ผลการทดสอบ WMS Lite บน MC3390R</h1>
<p class="lead">อัดจากจอเครื่อง MC3390R เครื่องเดียว เปิดผ่านแอปโฮสต์ที่ https://st651102064101-design.github.io/wms-lite/ แต่ละหัวข้อเป็นวิดีโอของตัวเอง กดเล่นในหัวข้อนั้น</p>
<p class="lead">ระบบไม่มีหน้าลืมรหัสผ่าน คลิป PIN ผิดคือผลที่ระบบทำได้จริง</p>
{''.join(blocks)}
</main>
</body>
</html>'''
    (OUT / 'index.html').write_text(html, encoding='utf-8')

def main():
    global PAGE
    built = subprocess.run(['swiftc', '-O', '-o', str(ENC), str(OUT / 'encode.swift')], capture_output=True, text=True)
    if built.returncode != 0:
        raise SystemExit(built.stderr[-800:])
    old = adb('shell', 'settings', 'get', 'system', 'screen_off_timeout').stdout.strip()
    adb('shell', 'settings', 'put', 'system', 'screen_off_timeout', '1800000')
    adb('shell', 'svc', 'power', 'stayon', 'true')
    wake()
    PAGE = page_id()
    print('page', PAGE, 'timeout_was', old, flush=True)
    backup = cdp("localStorage.getItem('wmslite_db_v2')", timeout=30)
    if backup:
        (OUT / 'backup-before.json').write_text(backup, encoding='utf-8')
        print('backup', len(backup), flush=True)
    results = []
    try:
        for c in CLIPS:
            try:
                results.append({**record(c['name'], c['body']), 'name': c['name']})
            except Exception:
                traceback.print_exc()
                results.append({'name': c['name'], 'bytes': 0, 'error': traceback.format_exc().splitlines()[-1]})
    finally:
        write_html(results)
        if backup:
            try:
                cdp('localStorage.setItem("wmslite_db_v2", ' + json.dumps(backup) + '); "restored"', timeout=30)
                print('restored local data', flush=True)
            except Exception as e:
                print('restore failed', e, flush=True)
        if old and old != 'null':
            adb('shell', 'settings', 'put', 'system', 'screen_off_timeout', old)
        print('DONE', flush=True)

if __name__ == '__main__':
    main()
