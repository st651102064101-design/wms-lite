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
  docker save wms-lite:latest | gzip > "$OUT/wms-lite-$ARCH.tar.gz"
done
# คืน wms-lite:latest เป็นของสถาปัตยกรรมเครื่องนี้ ให้ docker compose บนเครื่องนี้ใช้ต่อ
case "$(uname -m)" in arm64|aarch64) docker tag "wms-lite:$VER-arm64" wms-lite:latest ;; *) docker tag "wms-lite:$VER-amd64" wms-lite:latest ;; esac
cp server/bundle/docker-compose.yml server/bundle/install.sh server/bundle/backup.sh server/bundle/install.bat server/bundle/backup.bat "server/bundle/อ่านก่อน.txt" "$OUT/"
chmod +x "$OUT/install.sh" "$OUT/backup.sh"
(cd dist && rm -f "wms-lite-$VER.zip" && zip -qr "wms-lite-$VER.zip" "wms-lite-$VER")
echo "เสร็จ: $OUT และ dist/wms-lite-$VER.zip"
ls -lh "$OUT" "dist/wms-lite-$VER.zip"
