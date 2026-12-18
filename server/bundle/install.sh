#!/bin/sh
# ติดตั้ง / อัปเดต WMS Lite (Mac / Linux) ไม่ต้องมีอินเทอร์เน็ต ข้อมูลใน ./data อยู่ต่อ
set -e
cd "$(dirname "$0")"
case "$(uname -m)" in arm64|aarch64) ARCH=arm64 ;; *) ARCH=amd64 ;; esac
docker info >/dev/null 2>&1 || { echo "ยังไม่ได้เปิด Docker: เปิด Docker Desktop / docker service ก่อนแล้วรันใหม่"; exit 1; }
echo "กำลังโหลดโปรแกรม ($ARCH) ..."
docker load -i "wms-lite-$ARCH.tar.gz"
mkdir -p data
docker compose up -d
i=0; until docker compose exec -T wms wget -qO- http://127.0.0.1:8790/api/health >/dev/null 2>&1; do i=$((i + 1)); [ $i -gt 30 ] && { echo "เซิร์ฟเวอร์ไม่ตอบ ดู: docker compose logs"; exit 1; }; sleep 1; done
echo ""
echo "พร้อมใช้งาน ให้ปืน / เครื่องในวงแลนเปิด:"
{ ip -4 -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1; ifconfig 2>/dev/null | awk '/inet /{print $2}' | sed 's/addr://'; } | grep -v '^127\.' | sort -u | sed 's|.*|  http://&:8790/|'
echo "ผู้ใช้ตัวอย่างทุกคน PIN 1234 (เริ่มใช้จริง: ข้อมูลหลัก > งานอื่น > นำเข้า JSON หรือ เริ่มจากข้อมูลว่าง)"
