@echo off
chcp 65001 >nul
rem ตั้งให้ Windows สำรองข้อมูลเองทุกวัน (Task Scheduler) แล้วคัดลอกไปโฟลเดอร์ใน backup-to.txt
rem ใช้: schedule-backup.bat [เวลา เช่น 22:00]   ยกเลิก: schedule-backup.bat off
setlocal
cd /d "%~dp0"
if /i "%~1"=="off" goto :off
set "AT=%~1"
if "%AT%"=="" set "AT=22:00"
schtasks /create /tn "WMS Lite backup" /tr "\"%~dp0backup.bat\" auto" /sc daily /st %AT% /f
if errorlevel 1 goto :err
rem ใช้แบตก็รัน และถ้าเครื่องปิดอยู่ตอนถึงเวลา ให้รันทันทีที่เปิดเครื่อง (ตั้งไม่ได้ก็ยังใช้ได้ตามเวลาปกติ)
powershell -NoProfile -Command "Set-ScheduledTask -TaskName 'WMS Lite backup' -Settings (New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable)" >nul 2>&1
echo.
echo ตั้งแล้ว: สำรองทุกวันเวลา %AT% - เครื่องต้องเปิดอยู่ ล็อกอินค้างไว้ และเปิด Docker Desktop
if exist backup-to.txt (
  echo ปลายทางนอกเครื่อง:
  type backup-to.txt
) else (
  echo คำเตือน: ยังไม่มีไฟล์ backup-to.txt ไฟล์สำรองจะอยู่แค่ในเครื่องนี้
)
echo ดูผลได้ที่ backups\backup.log   ยกเลิก: schedule-backup.bat off
pause
exit /b 0
:off
schtasks /delete /tn "WMS Lite backup" /f
echo ยกเลิกการสำรองอัตโนมัติแล้ว
pause
exit /b 0
:err
echo ตั้งเวลาไม่สำเร็จ - ใช้เวลาแบบ 22:00
pause
exit /b 1
