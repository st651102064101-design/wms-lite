#!/usr/bin/env bash
# รีเซ็ตเซิร์ฟเวอร์ demo: ลบฐานข้อมูล คง pepper (PIN เดิมยังใช้ได้หลังตั้ง admin ใหม่ถ้ารหัสผ่านเดิม)
# ครั้งถัดไปที่ up จะได้ฐานว่าง (หน้าตั้งค่าเริ่มต้น) เมื่อ WMS_BLANK=1
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA="$ROOT/server/data"
cd "$ROOT"

echo "→ หยุด container wms (ถ้ามี)"
docker compose stop wms 2>/dev/null || true

mkdir -p "$DATA/files" "$DATA/backup"
PEPPER_BAK=""
if [[ -f "$DATA/pepper" ]]; then
  PEPPER_BAK="$(mktemp)"
  cp "$DATA/pepper" "$PEPPER_BAK"
  echo "→ สำรอง pepper ชั่วคราว (ค่าลับ PIN)"
fi

echo "→ ลบฐานข้อมูลและไฟล์แนบ"
rm -f "$DATA/wms.sqlite" "$DATA/wms.sqlite-wal" "$DATA/wms.sqlite-shm"
find "$DATA/files" -mindepth 1 -maxdepth 1 ! -name '.gitkeep' -exec rm -rf {} + 2>/dev/null || true

if [[ -n "$PEPPER_BAK" ]]; then
  mv "$PEPPER_BAK" "$DATA/pepper"
  chmod 600 "$DATA/pepper" 2>/dev/null || true
fi

echo "→ สตาร์ตด้วย WMS_BLANK=1"
WMS_BLANK=1 WMS_EMPTY=0 docker compose up -d wms

echo ""
echo "พร้อม demo: เปิด http://127.0.0.1:8790/"
echo "  1) หน้าตั้งค่าเริ่มต้น — คลัง DEMO01 + admin + PIN"
echo "  2) นำเข้าไฟล์ใน demo-excel/csv/ ตามลำดับใน demo-excel/README.md"