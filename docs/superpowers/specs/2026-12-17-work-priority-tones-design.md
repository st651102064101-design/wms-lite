# สีตามความสำคัญของงาน / แจ้งเตือน

## Goal
การ์ดงาน (หน้าติดตาม/งาน) และแผ่นกระดิ่งใช้โทน `t-bad` / `t-warn` / `t-info` ตามความสำคัญ

## Mapping
- **bad**: `late`, เลยกำหนด, รถค้าง, ไม่อนุมัติ (`adjreq` + icon x), แจ้งปัญหา
- **warn**: PO ค้างนาน (`po`), ร่างใบรับ (`draft`), รออนุมัติ/ผลนับคลาด (`approve`/`adjreq`), ต่ำกว่าจุดสั่ง (`low`)
- **info**: รับ/เบิก/นับ/มอบงาน/นัดรถทั่วไป

## Touch points
- `workTone(x)` + `workCard` / `workCard0`
- `Sheet.choose` รองรับ `tone` → class `t-*`
- `GLOBAL.bells` ส่ง `tone: workTone(x)`
