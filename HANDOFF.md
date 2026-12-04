# WMS Lite — คำสั่งงานส่งต่อ

อัปเดต: 2026-12-04  
ผู้รับงาน: Claude  
ไฟล์ผลิตภัณฑ์มีไฟล์เดียว: `/Users/kriangkrai/Projects/Inventory/index.html`

## สั่งให้ทำต่อแบบนี้
- แก้เฉพาะใน `index.html` ยกเว้นพฤติกรรมวิทยุที่ต้องเปลี่ยนในแอปโฮสต์ (ดูข้อ 6) ห้ามแยกไฟล์ ห้ามใส่ framework
- UI ภาษาไทย ปุ่มใหญ่ ใช้กับมือที่ใส่ถุงมือบนจอแคบของปืน
- ทุกการเขียนข้อมูลผ่าน `tx()` + `begin(db, ctx, perm)` เท่านั้น
- ตารางหรือคอลัมน์ใหม่ต้องอยู่ใน `TABLES` / `ADDED_TABLES` / `COL_DEFAULTS` เพื่อให้ `migrate()` เติมข้อมูลเก่า
- ค่าใหม่ใน CHECK ต้องเพิ่มใน `CHECKS` เพราะ `integrity()` รันใน `tx()`
- ฟีเจอร์ใหม่ต้องมี `await T(...)` ใน `runSelfTest()` ก่อนบรรทัด `const live = await Repo.check()` แล้วรันให้ผ่านทั้งก้อน
- อย่าคอมมิตหรือแก้ git config เอง ถ้าไม่ได้ถูกขอ
- อย่าฆ่าโปรเซสที่ครอบพอร์ต 4000 หรือ 8765 ถ้าไม่ใช่เซิร์ฟเวอร์ของหน้านี้

## 1. ภาพรวม
คลังสินค้าไฟล์เดียว เก็บทั้งฐานใน `localStorage` คีย์ `wmslite_db_v2`  
ชั้นในไฟล์: `DB` → `Repo` → `tx` / `invWriter` / `txnWriter` → `Scanner` → `Sheet` / `Feedback` → `App` (แฮชเราเตอร์)

หน้าจอคืนอ็อบเจกต์ที่มี `html()`, `act`, `scan(code)`, `parent`, `stack` ลงทะเบียนใน `ROUTES`

กฎ R1–R13 ห้ามพัง ตัวล็อกหลักคือ self-test ล่าสุด **107/107**

## 2. ลำดับงานที่ตกลงแล้ว ห้ามกลับไปทำแบบเก่า
เครื่องมีหัวอ่านก็ต่อเมื่อ `Rfid.ready` เป็นจริง (enumerate เจอหัวอ่าน) เครื่องไม่มีหัวอ่าน เช่น TC52 ได้สตริงว่างจาก `methodSeg()` จึงเหลือบาร์โค้ดกับพิมพ์เอง

**รับเข้า**
1. หน้ารายการมีแค่เลือก PO หรือยิงเลข PO ถ้าไม่มีใบ ให้สร้างจากงานอื่น
2. RFID โผล่หลังเปิดใบแล้ว ที่ `#/rfid/read/receive/<poId>`
3. เหนี่ยวไกอ่านของที่มาส่ง แท็กใหม่ให้เลือกสินค้าที่ยังค้างในใบนั้น แล้วเข้าขั้นจำนวน/ที่เก็บตามเดิม
4. แท็กที่ผูกกล่องในคลังแล้วเป็น `stock` รับซ้ำไม่ได้
5. ไม่มีรับแบบไม่มี PO (`startAdhoc` ของ `NOPO` คืน `BAD_VALUE`)

**เบิก/ขาย**
1. หน้ารายการมียิงเลขใบงานหรือเลือกใบ ถ้าไม่มีใบ ให้สร้างจากงานอื่น
2. RFID โผล่เมื่อใบอยู่สถานะ `ALLOCATED` หรือ `PICKING` ที่ `#/rfid/read/issue/<id>`
3. ใบที่ยัง `OPEN` ต้องจองก่อน `issueRead` ไม่ตีความแท็ก (`need_reserve`)
4. ยิงได้เฉพาะกล่องที่จองค้างในใบนั้น (`kind: 'pick'`) กล่องอื่นเป็น `other` แท็กที่ไม่ผูกเป็น `new` และหยิบไม่ได้
5. กดหยิบเรียก `Repo.pick` ตามยอดที่จอง ของที่เป็นซีเรียลให้ไปหน้าหยิบเดิมเพื่อยิง S/N

**สต็อก** มีบาร์โค้ด | RFID เมื่อมีหัวอ่าน RFID คือดูกล่องที่ยิงเจอ แตะแท็กที่ผูกแล้วเปิด `#/stock/t/<pallet_id>` เขียนแท็กและเรดาร์อยู่ใต้นงานอื่นของสต็อก

**ย้าย/เก็บ และนับ** ยังมีตัวเลือก RFID ที่ต้นทางของงานนั้น ผู้ใช้ยังไม่ได้สั่งให้ย้ายลำดับแบบรับเข้า/เบิก อย่าเปลี่ยนเอง

## 3. RFID บน MC3390R
Chrome บนปืนมองไม่เห็นหัวอ่าน ใช้แอปโฮสต์ `com.abss.rfidhtml` (ชื่อบนเครื่อง WMS Lite)

- โค้ดแอป: `/Users/kriangkrai/Projects/box-tracking-demo-mobile/rfid_html_app`
- รีโมต: `https://github.com/st651102064101-design/box-tracking-demo-.git` สาขา `inventory-items-pda`
- หน้าเว็บฉีด `window.rfid` หลังโหลด แล้วเรียก `Rfid.boot()` ใหม่ เพราะสคริปต์ของหน้าวิ่งก่อนชิม
- ไกปืนเรียก `Rfid.onTrigger` ผ่าน `__rfidTrigger` ต้องใช้ `App.screen` ไม่ใช่ `window.App`
- เข้าหน้า `#/rfid` เรียก `AndroidRfid.setTriggerMode(true)` ออกจากหน้าคืนโหมดบาร์โค้ด
- กดไกค้างต้องเห็นรายการแท็กทันที `Rfid.paint()` เป็นการจำกัดความถี่ ไม่ใช่รอจนแท็กหยุดเข้า
- ก่อนต่อหัวอ่าน ให้ force-stop `com.abss.boxtrace_pda.demo` และ `com.zebra.rfid.rwdemo` ถ้ามันจับหัวอ่านอยู่ อย่าฆ่า `rfidflinger`

ค่าวิทยุที่วัดแล้วใช้ได้บนเครื่องนี้ อย่าลด:
- กำลังส่งสูงสุดของ `getTransmitPowerLevelValues()`
- RF mode 23 ถ้ามี
- session S0, inventory state AB_FLIP, population 64
- unique tag report ปิด, DPO ปิด
- `getReadTags(1000)` และเสียงบี๊บแบบทิ้งถ้ากำลังดังอยู่

เรดาร์ใช้คลังสินค้าที่กำลังอ่านบวก RSSI ไม่ใช้ `TagLocationing.Perform` ของเฟิร์มแวร์นี้

## 4. ฟีเจอร์ที่เพิ่มในรอบนี้
- รับคืนจากใบเบิกภายในที่ส่งแล้ว: `startIssueReturn` / `returnIssues` / `issueReturnLines` สิทธิ์ `adhoc` คืนเกินที่เบิกไม่ได้ ของเสียเข้าช่อง `DAMAGE` (`is_hold`) ไม่กลับไปเป็นของพร้อมเบิก ของดีกลับเป็น `IN_STOCK`
- รับคืนจากลูกค้ายังอยู่
- `goods_receipt_line.disposition` เป็น `GOOD` หรือ `DAMAGE`
- Navbar ไม่มีนับและไม่มีเมนูคลื่น นับอยู่ที่สต็อก → งานอื่น

## 5. วิธีรันและเทส
`node` ไม่มี ใช้ JavaScriptCore

```bash
# แตกสคริปต์ใน index.html ตัด App.start() แล้ว stub document/localStorage/crypto
# crypto.getRandomValues ต้องไม่ซ้ำกันทุกครั้ง ไม่งั้น idempotency key ชนกันแล้วเทสพังทั้งก้อน
/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc /tmp/wmslite-rfid.js
```

ผลที่ต้องเห็น: `TOTAL 107 BAD 0`

เปิดหน้า: ถ้าพอร์ต 8765 ว่าง

```bash
cd /Users/kriangkrai/Projects/Inventory && python3 -m http.server 8765 --bind 0.0.0.0
```

วันที่ 2026-12-04 พอร์ต 8765 ถูก `bridge.py` ของ `/Users/kriangkrai/Projects/ATR7000/rfid-bridge` ใช้อยู่ อย่าฆ่าโปรเซสนั้น ใช้พอร์ตอื่น เช่น 8766 ถ้าจะเสิร์ฟหน้านี้

ล็อกอินตัวอย่าง: ผู้ดูแลระบบ / PIN 1234 (`user_id` 1)  
บริบทในเทส: OP `user_id` 12, SUP 15, ADM 1, `wh_id` 1

ฐานบน Chrome ของแมค, Chrome ของปืน, และ WebView ของแอปโฮสต์ คนละก้อน อย่าปน

## 6. ปืน
- รุ่น MC33 / MC3390R, Android 8.1, ซีเรียลไร้สายล่าสุด `192.168.3.124:4000`
- ต่อด้วย `adb connect 192.168.3.124:4000` อย่าผูก adb เข้าพอร์ต 4000 บนแมค
- `adb reverse` ใช้ไม่ได้ เพราะซีเรียลไร้สายมีโคลอน อย่าลองซ้ำ
- เปิดแอป: `adb -s 192.168.3.124:4000 shell am start -n com.abss.rfidhtml/.MainActivity --es url 'http://<ไอพีแมค>:พอร์ต/index.html'`
- จอแคบความสูงใช้ `--vvh` จาก `visualViewport.height` อย่าใช้ `100dvh` เป็นค่าเดียว
- TC52 มีแค่ DataWedge แบบ keystroke + Enter ไม่มีหัวอ่าน RFID

## 7. สิ่งที่ยังไม่ได้สั่งให้ทำ
- จับคู่ EPC เข้า SKU อัตโนมัติตอนรับเข้า ตอนนี้ผู้ใช้เลือกสินค้าในใบเอง
- กรองเฉพาะแท็กที่ลงทะเบียนตอนอ่านคลัง
- ย้ายลำดับ RFID ของหน้าย้ายและหน้านับ
- ซิงก์หลายเครื่อง ต้องมีเซิร์ฟเวอร์ ยังไม่ทำ
