#!/bin/sh
# ติดตั้ง / อัปเดต WMS Lite (Mac / Linux) ไม่ต้องมีอินเทอร์เน็ต ข้อมูลใน ./data อยู่ต่อ
set -e
cd "$(dirname "$0")"
case "$(uname -m)" in arm64|aarch64) ARCH=arm64 ;; *) ARCH=amd64 ;; esac
docker info >/dev/null 2>&1 || { echo "ยังไม่ได้เปิด Docker: เปิด Docker Desktop / docker service ก่อนแล้วรันใหม่"; exit 1; }

# เครื่องนี้มีชุดเดิมอยู่แล้ว: ข้อมูลย้ายมาแล้วก็ปิดชุดเดิมให้ (พอร์ต 8790 ใช้ได้ทีละชุด) ยังไม่ย้ายก็หยุดไว้ก่อน ไม่งั้นจะเปิดมาเจอแต่ข้อมูลตัวอย่าง
docker ps -a --filter label=com.docker.compose.service=wms --format '{{.ID}}|{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.project.working_dir"}}' | while IFS='|' read -r id p d; do
  case "$p|$d" in "wms-lite|$(pwd)"|"wms-lite|$(pwd -P)") continue ;; esac
  [ ! -d "$d" ] || grep -qs 'image: wms-lite' "$d/docker-compose.yml" || continue # โปรแกรมอื่นที่ชื่อบังเอิญเหมือนกัน
  if [ -f data/wms.sqlite ]; then echo "ปิดชุดเดิม: $d"; docker stop "$id" >/dev/null; docker rm "$id" >/dev/null; continue; fi
  echo "ยังไม่ได้ติดตั้ง: เครื่องนี้มี WMS Lite ชุดเดิมอยู่ที่ $d"
  echo "ย้ายข้อมูลมาก่อน แล้วรันใหม่:"
  echo "  1. เปิด Terminal ในโฟลเดอร์ชุดเดิม พิมพ์  docker compose down"
  echo "  2. ย้ายโฟลเดอร์ data และไฟล์ backup-to.txt จากชุดเดิมมาไว้ใน $(pwd)"
  echo "  3. พิมพ์  sh install.sh  อีกครั้ง"
  [ -d "$d" ] || echo "ไม่มีโฟลเดอร์ชุดเดิมแล้ว และต้องการเริ่มใหม่: พิมพ์  docker rm -f $id  แล้วรันใหม่"
  exit 3
done || exit 1

# ไม่มีชุดเดิมเปิดอยู่ (docker compose down ไปแล้ว) แต่เครื่องนี้เคยลงโปรแกรม และโฟลเดอร์นี้ไม่มี data = น่าจะลืมย้ายข้อมูล
if [ ! -d data ] && [ "${1:-}" != new ] && docker image inspect wms-lite:latest >/dev/null 2>&1; then
  echo "ยังไม่ได้ติดตั้ง: เครื่องนี้เคยติดตั้ง WMS Lite แล้ว แต่โฟลเดอร์นี้ไม่มีข้อมูล (โฟลเดอร์ data)"
  echo "อัปเดต: ย้ายโฟลเดอร์ data และไฟล์ backup-to.txt จากโฟลเดอร์ชุดเดิมมาไว้ใน $(pwd) แล้วพิมพ์  sh install.sh  อีกครั้ง"
  echo "เริ่มใหม่ด้วยข้อมูลตัวอย่างจริง ๆ: พิมพ์  sh install.sh new"
  exit 1
fi

echo "กำลังโหลดโปรแกรม ($ARCH) ..."
docker load -i "wms-lite-$ARCH.tar.gz"
mkdir -p data
FIRST=; [ -f data/wms.sqlite ] || FIRST=1
docker compose up -d
i=0; until docker compose exec -T wms wget -qO- http://127.0.0.1:8790/api/health >/dev/null 2>&1; do i=$((i + 1)); [ $i -gt 30 ] && { echo "เซิร์ฟเวอร์ไม่ตอบ ดู: docker compose logs"; exit 1; }; sleep 1; done
echo ""
echo "พร้อมใช้งาน ให้ปืน / เครื่องในวงแลนเปิด:"
{ ip -4 -o addr show 2>/dev/null | awk '{print $4}' | cut -d/ -f1; ifconfig 2>/dev/null | awk '/inet /{print $2}' | sed 's/addr://'; } | grep -v '^127\.' | sort -u | sed 's|.*|  http://&:8790/|'
HERE=$(pwd | sed "s/'/'\\\\''/g; s/%/\\\\%/g") # เขียนแบบเดียวกับใน schedule-backup.sh
AT=$(crontab -l 2>/dev/null | grep '# wms-lite-backup' | grep -vF "cd '$HERE' &&" | awk '{printf "%02d:%02d", $2, $1; exit}' || true)
[ -z "$AT" ] || echo "การสำรองอัตโนมัติยังชี้ไปโฟลเดอร์ชุดเดิม ตั้งใหม่ด้วย  sh schedule-backup.sh $AT"
[ ! -f data/pepper ] || [ -r data/pepper ] || echo "ถ้าเคยตั้งสำรองอัตโนมัติไว้: ตั้งใหม่ในโฟลเดอร์นี้ด้วย  sudo sh schedule-backup.sh 22:00"
[ -z "$FIRST" ] || echo "ตอนนี้เป็นข้อมูลตัวอย่าง ผู้ใช้ทุกคน PIN 1234 (เริ่มใช้จริง: เข้าเป็นผู้ดูแลระบบ > ข้อมูลหลัก > งานอื่น > เริ่มจากว่าง)"
