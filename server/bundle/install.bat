@echo off
chcp 65001 >nul
rem ติดตั้ง / อัปเดต WMS Lite (Windows) ไม่ต้องมีอินเทอร์เน็ต ข้อมูลในโฟลเดอร์ data อยู่ต่อ
cd /d "%~dp0"
docker info >nul 2>&1 || (echo ยังไม่ได้เปิด Docker Desktop: เปิดก่อนแล้วรันใหม่ & pause & exit /b 1)
echo กำลังโหลดโปรแกรม ...
docker load -i wms-lite-amd64.tar.gz || goto :err
if not exist data mkdir data
docker compose up -d || goto :err
set /a n=0
:wait
docker compose exec -T wms wget -qO- http://127.0.0.1:8790/api/health >nul 2>&1 && goto :ok
set /a n+=1
if %n% gtr 30 goto :err
timeout /t 1 /nobreak >nul
goto :wait
:ok
echo.
echo พร้อมใช้งาน ให้ปืน / เครื่องในวงแลนเปิด http://[ไอพีเครื่องนี้]:8790/
echo ที่อยู่สำหรับปืน:
set "shown="
for /f "usebackq delims=" %%a in (`powershell -NoProfile -Command "Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | ForEach-Object { $_.IPv4Address.IPAddress }"`) do (
  echo   http://%%a:8790/
  set "shown=1"
)
if not defined shown ipconfig | findstr /C:"IPv4"
echo ผู้ใช้ตัวอย่างทุกคน PIN 1234
echo ถ้าปืนเปิดไม่ได้: อนุญาตพอร์ต 8790 ใน Windows Firewall (ดู อ่านก่อน.txt)
pause
exit /b 0
:err
echo ติดตั้งไม่สำเร็จ ดูรายละเอียด: docker compose logs
pause
exit /b 1
