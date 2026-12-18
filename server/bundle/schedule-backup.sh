#!/bin/sh
# ตั้งให้สำรองข้อมูลเองทุกวัน (cron) แล้วคัดลอกไปโฟลเดอร์ใน backup-to.txt
# ใช้: sh schedule-backup.sh [เวลา เช่น 22:00]   ยกเลิก: sh schedule-backup.sh off
set -e
cd "$(dirname "$0")"
DIR=$(pwd)
TAG="# wms-lite-backup $DIR"
others() { crontab -l 2>/dev/null | grep -vF "$TAG" || true; }

if [ "${1:-}" = off ]; then
  CUR=$(others); printf '%s\n' "$CUR" | grep -v '^$' | crontab - || true
  echo "ยกเลิกการสำรองอัตโนมัติแล้ว"
  exit 0
fi

AT=${1:-22:00}
H=${AT%%:*}; M=${AT#*:}
case "$H:$M" in [0-9]:[0-5][0-9]|[01][0-9]:[0-5][0-9]|2[0-3]:[0-5][0-9]) ;; *) echo "เวลาไม่ถูก: $AT (ใช้แบบ 22:00)"; exit 1 ;; esac
H=${H#0}; H=${H:-0}; M=${M#0}; M=${M:-0} # 07:05 → 7 5

mkdir -p backups
CUR=$(others) # อ่านให้จบก่อนเขียนทับ
{ [ -z "$CUR" ] || printf '%s\n' "$CUR"; echo "$M $H * * * cd '$DIR' && sh backup.sh > backups/last-run.txt 2>&1 $TAG"; } | crontab -
echo "ตั้งแล้ว: สำรองทุกวันเวลา $AT (เครื่องต้องเปิดอยู่และเปิด Docker ไว้)"
if [ -f backup-to.txt ]; then
  echo "ปลายทางนอกเครื่อง: $(head -n 1 backup-to.txt | tr -d '\r')"
else
  echo "คำเตือน: ยังไม่มีไฟล์ backup-to.txt ไฟล์สำรองจะอยู่แค่ในเครื่องนี้"
fi
echo "ดูผลได้ที่ backups/backup.log   ยกเลิก: sh schedule-backup.sh off"
