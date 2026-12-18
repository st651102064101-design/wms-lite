# รูปย่อในรายการเลือกสินค้า

## Goal
ทุก dropdown / แผ่นเลือกรายการสินค้า: ถ้าสินค้ามี `photo_key` แสดงรูปย่อข้างชื่อ

## Behavior
- `SelX`: อ่าน `data-img` จาก `<option>` → `<img class="pth" data-pimg>` แล้ว `fillThumbs`
- ใส่ `data-img` ตอนสร้าง option สินค้า (ฟอร์มบรรทัด / ref product / รายงาน card)
- `Sheet.choose` ที่เลือกสินค้า: ส่ง `img: photo_key`
- การ์ดรายการสินค้าในข้อมูลหลัก: โชว์รูปเหมือนหมวด/คลัง

## Out of scope
- Placeholder ว่างเมื่อไม่มีรูป
- เปลี่ยนขนาดรูปหลักบนการ์ดสต็อก (`prod`)
