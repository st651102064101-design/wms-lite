@echo off
chcp 65001 >nul
rem สำรองข้อมูลทั้งหมด (ฐานข้อมูล ไฟล์แนบ ค่าลับของ PIN) เป็นไฟล์เดียว หยุดเซิร์ฟเวอร์ไม่กี่วินาทีระหว่างคัดลอก
cd /d "%~dp0"
if not exist backups mkdir backups
for /f %%t in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set ts=%%t
docker compose stop
tar czf "backups\wms-data-%ts%.tar.gz" data
set rc=%errorlevel%
docker compose start
if not %rc%==0 (echo สำรองไม่สำเร็จ & pause & exit /b 1)
echo สำรองแล้ว: backups\wms-data-%ts%.tar.gz
echo คัดลอกไฟล์นี้ไปเก็บนอกเครื่อง (แฟลชไดรฟ์ / NAS)
pause
