#!/bin/sh
# สร้างชุดติดตั้งออฟไลน์ dist/wms-lite-<APP_VER>/ (+ .zip): อิมเมจ amd64 (PC ทั่วไป) และ arm64 (Mac ชิป M / บอร์ด ARM) + สคริปต์ใน server/bundle
# ต้องรันบนเครื่องที่มีอินเทอร์เน็ต (ดึง node:24-alpine) และ Docker ที่มี buildx
set -e
cd "$(dirname "$0")/.."
VER=$(sed -n "s/^const APP_VER = '\([^']*\)';.*/\1/p" index.html)
[ -n "$VER" ] || { echo "หา APP_VER ใน index.html ไม่เจอ"; exit 1; }
OUT="dist/wms-lite-$VER"
mkdir -p "$OUT"
for ARCH in amd64 arm64; do
  echo "== build linux/$ARCH"
  docker buildx build --platform "linux/$ARCH" -f server/Dockerfile -t "wms-lite:$VER-$ARCH" --load .
  docker tag "wms-lite:$VER-$ARCH" wms-lite:latest
  docker save wms-lite:latest > "$OUT/wms-lite-$ARCH.tar" # ไม่ต่อท่อเข้า gzip: บันทึกไม่สำเร็จต้องหยุดตรงนี้
  gzip -f "$OUT/wms-lite-$ARCH.tar"
done
# คืน wms-lite:latest เป็นของสถาปัตยกรรมเครื่องนี้ ให้ docker compose บนเครื่องนี้ใช้ต่อ
case "$(uname -m)" in arm64|aarch64) docker tag "wms-lite:$VER-arm64" wms-lite:latest ;; *) docker tag "wms-lite:$VER-amd64" wms-lite:latest ;; esac
cp server/bundle/docker-compose.yml server/bundle/*.sh server/bundle/*.bat "server/bundle/อ่านก่อน.txt" "$OUT/"
chmod +x "$OUT"/*.sh
# แอปบนปืน (repo box-tracking-demo-, สาขา inventory-items-pda) ถ้า build ไว้ในเครื่องนี้
APK=../box-tracking-demo-mobile/rfid_html_app/app/build/outputs/apk/debug/app-debug.apk
if [ -f "$APK" ]; then cp "$APK" "$OUT/wms-lite-pda.apk"; else echo "คำเตือน: ไม่มี $APK ชุดนี้จะไม่มีแอปบนปืน"; fi
# python3 บอกใน zip ว่าชื่อไฟล์เป็น UTF-8 (คำสั่ง zip ไม่บอก: "อ่านก่อน.txt" เปิดบน Windows แล้วชื่อเป็นตัวยึกยือ)
(cd dist && rm -f "wms-lite-$VER.zip" && python3 -m zipfile -c "wms-lite-$VER.zip" "wms-lite-$VER")
echo "เสร็จ: $OUT และ dist/wms-lite-$VER.zip"
ls -lh "$OUT" "dist/wms-lite-$VER.zip"
