#!/bin/sh
# สำรองข้อมูลทั้งหมด (ฐานข้อมูล ไฟล์แนบ ค่าลับของ PIN) เป็นไฟล์เดียว หยุดเซิร์ฟเวอร์ไม่กี่วินาทีระหว่างคัดลอก
set -e
cd "$(dirname "$0")"
mkdir -p backups
f="backups/wms-data-$(date +%Y%m%d-%H%M%S).tar.gz"
docker compose stop
trap 'docker compose start >/dev/null' EXIT
tar czf "$f" data
echo "สำรองแล้ว: $f"
echo "คัดลอกไฟล์นี้ไปเก็บนอกเครื่อง (แฟลชไดรฟ์ / NAS) กู้คืน: หยุดเซิร์ฟเวอร์ แตกไฟล์ทับโฟลเดอร์ data แล้วเปิดใหม่"
