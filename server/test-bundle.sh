#!/bin/sh
# ทดสอบสคริปต์ในชุดติดตั้ง (Mac / Linux) ด้วย docker และ crontab ปลอม ไม่แตะ Docker หรือ cron จริง
# ใช้: sh server/test-bundle.sh      (install.bat / backup.bat ต้องลองบน Windows เอง)
B=$(cd "$(dirname "$0")/bundle" && pwd); T=$(mktemp -d); T=$(cd "$T" && pwd -P); trap 'chmod -R u+rw "$T" 2>/dev/null; rm -rf "$T"' EXIT
FAKE="$T/fake"; export FAKE; mkdir -p "$FAKE/bin"; PATH="$FAKE/bin:$PATH"; export PATH; ok=0; bad=0
cat > "$FAKE/bin/docker" <<'X'
#!/bin/sh
echo "$*" >> "$FAKE/calls"
case "$*" in
  "compose stop") [ ! -f "$FAKE/nostop" ] || exit 1; echo stopped > "$FAKE/state" ;;
  "compose start"|"compose up -d") [ ! -f "$FAKE/nostart" ] || exit 1; echo running > "$FAKE/state" ;;
  "image inspect"*) [ -f "$FAKE/image" ] || exit 1 ;; # เครื่องนี้เคยลงโปรแกรมแล้วหรือยัง
  save*) [ ! -f "$FAKE/nosave" ] || exit 1; echo image ;;
  "ps -a"*) cat "$FAKE/old" 2>/dev/null; exit 0 ;; # id|ชื่อชุด|โฟลเดอร์
esac
X
cat > "$FAKE/bin/crontab" <<'X'
#!/bin/sh
if [ "$1" = -l ]; then cat "$FAKE/cron" 2>/dev/null; else cat > "$FAKE/cron.new"; mv "$FAKE/cron.new" "$FAKE/cron"; fi
X
REAL=$(command -v tar); printf '#!/bin/sh\n[ ! -f "$FAKE/slow" ] || { "%s" "$@"; sleep 3; exit 0; }\nexec "%s" "$@"\n' "$REAL" "$REAL" > "$FAKE/bin/tar"; chmod +x "$FAKE/bin/"*
is() { if [ "$2" = "$3" ]; then ok=$((ok + 1)); else bad=$((bad + 1)); echo "✗ $1: ได้ [$2] ควรเป็น [$3]"; fi; }
has() { case "$2" in *"$3"*) ok=$((ok + 1)) ;; *) bad=$((bad + 1)); echo "✗ $1: ไม่มี \"$3\" ใน: $2" ;; esac; }
fresh() { D="$T/$1"; rm -rf "$D" "$FAKE/calls" "$FAKE/old" "$FAKE/slow" "$FAKE/nostop" "$FAKE/nostart" "$FAKE/image"; mkdir -p "$D/data"; cp "$B"/*.sh "$B/docker-compose.yml" "$D/"; echo db > "$D/data/wms.sqlite"; echo secret > "$D/data/pepper"; echo running > "$FAKE/state"; cd "$D" || exit 1; }
n() { ls -1 "$1" 2>/dev/null | grep -c "$2"; }
did() { cat "$FAKE/calls" 2>/dev/null | grep -c "$1"; } # สั่ง docker แบบนี้กี่ครั้ง

fresh a; mkdir -p "$T/usb"; printf '%s  \r\n' "$T/usb" > backup-to.txt; o=$(sh backup.sh 2>&1); is 'สำรองปกติ' "$?/$(n backups '^wms-data-.*gz$')/$(n "$T/usb" '^wms-data-.*gz$')/$(cat "$FAKE/state")" '0/1/1/running'
has 'สำรองปกติ: มีไฟล์ pepper ในชุดสำรอง' "$(tar tzf backups/wms-data-*.gz)" data/pepper

fresh b; touch "$FAKE/slow"; sh backup.sh > out.txt 2>&1 & p=$!; sleep 1; kill -TERM $p; wait $p; r=$?; is 'หยุดกลางคัน: เปิดเซิร์ฟเวอร์กลับ ไม่ทิ้งไฟล์ครึ่งเดียว' "$([ $r -ne 0 ] && echo ผิด)/$(cat "$FAKE/state")/$(n backups '^wms-data-')" 'ผิด/running/0'
has 'หยุดกลางคัน: จดใน log' "$(cat backups/backup.log 2>/dev/null)" 'หยุดกลางคัน'

fresh c; chmod 000 data/pepper; o=$(sh backup.sh 2>&1); r=$?; chmod 600 data/pepper; has 'อ่าน pepper ไม่ได้: บอกให้ใช้ sudo' "$o" sudo; is 'อ่าน pepper ไม่ได้: ไม่หยุดเซิร์ฟเวอร์โดยเปล่าประโยชน์' "$r/$(did 'compose stop')" '1/0'
chmod 000 data/pepper; o=$(sh schedule-backup.sh 22:00 2>&1); r=$?; chmod 600 data/pepper; is 'อ่าน pepper ไม่ได้: ไม่ตั้งเวลาที่สำรองไม่ได้ทุกคืน' "$r/$(cat "$FAKE/cron" 2>/dev/null)" '1/'; has 'บอกคำสั่งเต็ม' "$o" 'sudo sh schedule-backup.sh 22:00'

fresh d; touch "$FAKE/nostart"; o=$(sh backup.sh 2>&1); has 'เปิดเซิร์ฟเวอร์กลับไม่ได้: บอกคำสั่งให้พิมพ์' "$o" 'docker compose start'

fresh e; mkdir backups; i=1; while [ $i -le 14 ]; do x=$(printf 'backups/wms-data-256912%02d-220000.tar.gz' $i); echo x > "$x"; touch -t "202612$(printf %02d $i)2200" "$x"; i=$((i + 1)); done; sh backup.sh > /dev/null 2>&1; is 'ไฟล์เก่าที่ชื่อเป็น พ.ศ.: เก็บไฟล์ใหม่ไว้ ลบตัวเก่าสุด' "$(n backups 'gz$')/$(n backups '^wms-data-20')/$(n backups '25691201')" '14/1/0'

rm -f "$FAKE/cron"; echo '0 1 * * * other-job' > "$FAKE/cron"; fresh f1; sh schedule-backup.sh 22:00 > /dev/null; fresh f2; sh schedule-backup.sh 21:30 > /dev/null; is 'ย้ายโฟลเดอร์แล้วตั้งเวลาใหม่: เหลืองานเดียวของโฟลเดอร์ใหม่' "$(grep -c wms-lite-backup "$FAKE/cron")/$(grep -c "$T/f2" "$FAKE/cron")/$(grep -c other-job "$FAKE/cron")" '1/1/1'
sh schedule-backup.sh off > /dev/null; is 'ยกเลิก: งานอื่นของเครื่องอยู่ครบ' "$(cat "$FAKE/cron")" '0 1 * * * other-job'

old() { mkdir -p "$T/$1"; printf 'services:\n  wms:\n    image: %s\n' "$2" > "$T/$1/docker-compose.yml"; }
old 'old kit' wms-lite:latest; old other acme/wms:1
fresh g; rm -rf data; echo "c1|old-kit|$T/old kit" > "$FAKE/old"; o=$(sh install.sh 2>&1); r=$?; is 'อัปเดตแต่ยังไม่ได้ย้าย data: ไม่เปิดชุดใหม่ที่ว่างเปล่า ไม่ไปปิดชุดเดิม' "$r/$(did 'compose up')/$(did 'stop c1')" '1/0/0'; has 'บอกโฟลเดอร์ชุดเดิม' "$o" "$T/old kit"; has 'บอกให้ปิดชุดเดิม' "$o" 'docker compose down'
echo "c1|old-kit|$T/gone" > "$FAKE/old"; o=$(sh install.sh 2>&1); has 'โฟลเดอร์ชุดเดิมหายไปแล้ว: มีทางไปต่อ' "$o" 'docker rm -f c1'
fresh h; echo "c1|old-kit|$T/old kit" > "$FAKE/old"; o=$(sh install.sh 2>&1); is 'ย้าย data มาแล้วแต่ชุดเดิมยังเปิดอยู่: ปิดให้ แล้วเปิดชุดใหม่' "$?/$(did 'stop c1')/$(did 'rm c1')/$(did 'compose up')" '0/1/1/1'; is 'อัปเดต: ไม่บอกว่าเป็นข้อมูลตัวอย่าง' "$(printf %s "$o" | grep -c 1234)" 0
fresh h2; echo "c1|h2|$D" > "$FAKE/old"; o=$(sh install.sh 2>&1); is 'วางไฟล์ใหม่ทับโฟลเดอร์เดิม (ชื่อชุดแบบเก่า): ปิดของเก่าก่อน พอร์ตไม่ชน' "$?/$(did 'rm c1')/$(did 'compose up')" '0/1/1'
fresh h3; echo "30 21 * * * cd '$T/old kit' && sh backup.sh # wms-lite-backup $T/old kit" > "$FAKE/cron"; o=$(sh install.sh 2>&1); has 'ย้ายโฟลเดอร์แล้ว: เตือนให้ตั้งเวลาสำรองใหม่ เวลาเดิม' "$o" 'sh schedule-backup.sh 21:30'; sh schedule-backup.sh 21:30 > /dev/null; o=$(sh install.sh 2>&1); is 'ตั้งเวลาไว้ที่โฟลเดอร์นี้แล้ว: ไม่เตือนซ้ำ' "$(printf %s "$o" | grep -c schedule-backup)" 0; rm -f "$FAKE/cron"
fresh i; echo "c1|wms-lite|$D" > "$FAKE/old"; o=$(sh install.sh 2>&1); is 'รันซ้ำในโฟลเดอร์เดิม: เปิดได้เลย' "$?/$(did 'stop c1')/$(did 'compose up')" '0/0/1'
fresh j; rm -rf data; echo "c9|acme|$T/other" > "$FAKE/old"; o=$(sh install.sh 2>&1); is 'ติดตั้งครั้งแรก: เปิดได้ ไม่ยุ่งกับโปรแกรมอื่นที่ชื่อเหมือนกัน' "$?/$(did 'c9')/$(did 'compose up')" '0/0/1'; has 'ครั้งแรก: บอก PIN ตัวอย่าง' "$o" 1234; is 'ไม่ชี้ไปปุ่มที่ไม่มีบนจอ' "$(printf %s "$o" | grep -c JSON)" 0


fresh k; rm -rf data; touch "$FAKE/image"; o=$(sh install.sh 2>&1); r=$?; is 'ทำตามคู่มือ (docker compose down แล้ว) แต่ลืมย้าย data: หยุด ไม่เปิดเป็นข้อมูลตัวอย่าง' "$r/$(did 'compose up')/$([ -d data ] && echo มี)" '1/0/'; has 'บอกให้ย้าย data' "$o" 'backup-to.txt'; has 'เริ่มใหม่จริง: มีทางไปต่อ' "$o" 'sh install.sh new'
o=$(sh install.sh new 2>&1); is 'ยืนยันว่าเริ่มใหม่: ติดตั้งได้' "$?/$(did 'compose up')" '0/1'
fresh k2; rm -f data/*; touch "$FAKE/image"; o=$(sh install.sh 2>&1); is 'ติดตั้งครั้งแรกค้างกลางทาง: รันซ้ำได้เลย' "$?/$(did 'compose up')" '0/1'

rm -f "$FAKE/cron"; fresh l; o=$(sh schedule-backup.sh off 2>&1); r=$?; is 'ยกเลิกทั้งที่ผู้ใช้นี้ไม่ได้ตั้งไว้: ไม่บอกว่าสำเร็จ' "$r/$(printf %s "$o" | grep -c 'ยกเลิกการสำรองอัตโนมัติแล้ว')" '1/0'; has 'บอกให้ลอง sudo' "$o" 'sudo sh schedule-backup.sh off'
fresh "som's 100% kit"; sh schedule-backup.sh 22:00 > /dev/null; c=$(sed 's/^[0-9]* [0-9]* \* \* \* //; s/\\%/%/g' "$FAKE/cron"); (cd / && sh -c "$c"); is "โฟลเดอร์ชื่อมี ' หรือ %: cron สำรองได้จริง" "$?/$(n backups '^wms-data-.*gz$')" '0/1'; o=$(sh install.sh 2>&1); is 'โฟลเดอร์ชื่อพิเศษ ตั้งเวลาไว้แล้ว: ไม่เตือนซ้ำ' "$(printf %s "$o" | grep -c schedule-backup)" 0; rm -f "$FAKE/cron"
fresh m; chmod 000 data/pepper; o=$(sh install.sh 2>&1); chmod 600 data/pepper; has 'อัปเดตบน Linux แบบไม่ใส่ sudo: เตือนเรื่องตารางสำรองของ root' "$o" 'sudo sh schedule-backup.sh'

mkdir -p "$T/repo/server"; cp -R "$B" "$B/../Dockerfile" "$B/../make-bundle.sh" "$T/repo/server/"; echo "const APP_VER = '1.2.3';" > "$T/repo/index.html"; (sh "$T/repo/server/make-bundle.sh") > "$T/mk.txt" 2>&1
touch "$FAKE/nosave"; (sh "$T/repo/server/make-bundle.sh") > "$T/mk2.txt" 2>&1; is 'บันทึกอิมเมจไม่สำเร็จ: ไม่บอกว่าเสร็จ' "$([ $? -ne 0 ] && echo ผิด)/$(grep -c 'เสร็จ:' "$T/mk2.txt")" 'ผิด/0'; rm -f "$FAKE/nosave"; (sh "$T/repo/server/make-bundle.sh") > "$T/mk.txt" 2>&1
is 'ไฟล์ zip: ชื่อไฟล์ไทยอ่านออกบน Windows' "$(python3 -c 'import zipfile,sys; t=[i for i in zipfile.ZipFile(sys.argv[1]).infolist() if not i.filename.isascii() or i.filename.endswith(".txt")]; print(len(t), all(i.flag_bits & 0x800 for i in t))' "$T/repo/dist/wms-lite-1.2.3.zip" 2>&1 | tail -n 1)" '1 True'
is 'ชื่อชุดคงที่ อัปเดตจากโฟลเดอร์ใหม่ได้' "$(head -n 1 "$B/docker-compose.yml")" 'name: wms-lite'; is 'เวลาไทยในชุดติดตั้งและในอิมเมจ' "$(grep -c 'TZ=Asia/Bangkok' "$B/docker-compose.yml")/$(grep -c 'TZ=Asia/Bangkok' "$B/../Dockerfile")" '1/1'
is 'คู่มือไม่ชี้ไปปุ่มที่ไม่มีบนจอ' "$(grep -c 'นำเข้า JSON' "$B/อ่านก่อน.txt")" 0; is 'คู่มือบอกขั้นอัปเดต' "$(grep -q 'docker compose down' "$B/อ่านก่อน.txt" && echo มี)" มี
echo "ผ่าน $ok ข้อ ไม่ผ่าน $bad ข้อ"; [ $bad -eq 0 ]
