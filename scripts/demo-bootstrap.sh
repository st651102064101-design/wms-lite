#!/usr/bin/env bash
# รีเซ็ตว่าง + ตั้งค่า DEMO01 + นำเข้า CSV ทั้งชุด + แสดง URL สำหรับเครื่องอื่นใน LAN
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

"$ROOT/scripts/demo-reset.sh"
echo "→ รอเซิร์ฟเวอร์..."
for i in $(seq 1 40); do
  curl -fsS "http://127.0.0.1:8790/api/health" >/dev/null 2>&1 && break
  sleep 0.5
done
curl -fsS "http://127.0.0.1:8790/api/health" >/dev/null || { echo "เซิร์ฟเวอร์ไม่ขึ้น"; exit 1; }

node "$ROOT/scripts/demo-load.mjs"

LAN=""
for ifc in en0 en1; do
  LAN="$(ipconfig getifaddr "$ifc" 2>/dev/null)" && break
done

echo ""
echo "════════════════════════════════════════"
echo "  Local:  http://127.0.0.1:8790/"
if [[ -n "$LAN" ]]; then
  echo "  Remote: http://${LAN}:8790/  (Wi‑Fi/LAN เดียวกัน)"
else
  echo "  Remote: หา IP ด้วย ifconfig แล้วใช้ http://<IP>:8790/"
fi
echo "  Login: admin · PIN 1234 · คลัง คลังสาธิต (DEMO01)"
echo "  บาร์โค้ด: demo-excel/barcodes.md"
echo "════════════════════════════════════════"