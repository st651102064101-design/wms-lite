#!/bin/sh
# สำรองข้อมูลทั้งหมด (ฐานข้อมูล ไฟล์แนบ ค่าลับของ PIN) เป็นไฟล์เดียว หยุดเซิร์ฟเวอร์ไม่กี่วินาทีระหว่างคัดลอก
# แล้วคัดลอกไปเก็บนอกเครื่อง (แฟลชไดรฟ์ / NAS) ตามโฟลเดอร์ในไฟล์ backup-to.txt
# ใช้: sh backup.sh [โฟลเดอร์ปลายทาง]   (ไม่ใส่ = อ่านจาก backup-to.txt)
# เก็บในเครื่อง 14 ไฟล์ล่าสุด ที่ปลายทาง 30 ไฟล์ล่าสุด บันทึกผลใน backups/backup.log
set -e
# cron ไม่มี PATH ของ Docker Desktop
PATH="$PATH:/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin"
cd "$(dirname "$0")"
mkdir -p backups
log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> backups/backup.log; echo "$*"; }
keep() { # keep <โฟลเดอร์> <จำนวน>: ลบไฟล์สำรองที่เก่ากว่า n ไฟล์ล่าสุด
  ls -1 "$1" 2>/dev/null | grep '^wms-data-[0-9-]*\.tar\.gz$' | sort -r | tail -n +"$(($2 + 1))" |
    while read -r x; do rm -f "$1/$x"; done
}

DEST=${1:-}
if [ -z "$DEST" ] && [ -f backup-to.txt ]; then DEST=$(head -n 1 backup-to.txt | tr -d '\r'); fi

f="wms-data-$(date +%Y%m%d-%H%M%S).tar.gz"
docker compose stop >/dev/null 2>&1 || { log "สำรองไม่สำเร็จ: หยุดเซิร์ฟเวอร์ไม่ได้ (เปิด Docker อยู่ไหม)"; exit 1; }
if tar czf "backups/$f" data; then rc=0; else rc=$?; fi
docker compose start >/dev/null 2>&1 || log "คำเตือน: เปิดเซิร์ฟเวอร์กลับไม่ได้ ดู docker compose ps"
[ $rc -eq 0 ] || { rm -f "backups/$f"; log "สำรองไม่สำเร็จ: tar ออกด้วยรหัส $rc"; exit 1; }
log "สำรองแล้ว: backups/$f"
keep backups 14

if [ -z "$DEST" ]; then
  echo "ยังไม่ได้ตั้งที่เก็บนอกเครื่อง: ใส่โฟลเดอร์ปลายทาง (เช่น /Volumes/USB/wms-backup) ในไฟล์ backup-to.txt"
  exit 0
fi
[ -d "$DEST" ] || { log "คัดลอกไม่สำเร็จ: ไม่เจอโฟลเดอร์ $DEST (เสียบแฟลชไดรฟ์ / ต่อ NAS หรือยัง)"; exit 2; }
cp "backups/$f" "$DEST/$f.part" && mv "$DEST/$f.part" "$DEST/$f" || { rm -f "$DEST/$f.part"; log "คัดลอกไม่สำเร็จ: เขียนลง $DEST ไม่ได้"; exit 2; }
log "คัดลอกไปนอกเครื่องแล้ว: $DEST/$f"
keep "$DEST" 30
echo "กู้คืน: หยุดเซิร์ฟเวอร์ ย้ายโฟลเดอร์ data เดิมออก แตกไฟล์สำรองในโฟลเดอร์นี้ แล้วเปิดใหม่ (ดู อ่านก่อน.txt)"
