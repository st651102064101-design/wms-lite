@echo off
chcp 65001 >nul
rem ติดตั้ง / อัปเดต WMS Lite (Windows) ไม่ต้องมีอินเทอร์เน็ต ข้อมูลในโฟลเดอร์ data อยู่ต่อ
cd /d "%~dp0"
docker info >nul 2>&1 || (echo ยังไม่ได้เปิด Docker Desktop: เปิดก่อนแล้วรันใหม่ & pause & exit /b 1)
rem เครื่องนี้มีชุดเดิมอยู่แล้ว: ข้อมูลย้ายมาแล้วก็ปิดชุดเดิมให้ (พอร์ต 8790 ใช้ได้ทีละชุด) ยังไม่ย้ายก็หยุดไว้ก่อน ไม่งั้นจะเปิดมาเจอแต่ข้อมูลตัวอย่าง
set "old="
set "mine="
for /f %%c in ('docker ps -aq --filter "label=com.docker.compose.project=wms-lite" --filter "label=com.docker.compose.project.working_dir=%CD%"') do set "mine=%%c"
for /f "tokens=1,2" %%c in ('docker ps -a --filter "label=com.docker.compose.service=wms" --format "{{.ID}} {{.Image}}"') do echo %%d| findstr /b /c:"wms-lite" >nul && set "old=%%c"
if defined mine set "old="
if defined old if not exist data\wms.sqlite goto :old
rem ไม่มีชุดเดิมเปิดอยู่ แต่เครื่องนี้เคยลงโปรแกรม และโฟลเดอร์นี้ไม่มี data = น่าจะลืมย้ายข้อมูล
if not exist data if /i not "%~1"=="new" docker image inspect wms-lite:latest >nul 2>&1 && goto :seen
for /f "tokens=1,2" %%c in ('docker ps --filter "label=com.docker.compose.service=wms" --filter "publish=8790" --format "{{.ID}} {{.Image}}"') do echo %%d| findstr /b /c:"wms-lite" >nul && (docker stop %%c >nul & docker rm %%c >nul)
set "first=1"
if exist data\wms.sqlite set "first="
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
if defined first echo ตอนนี้เป็นข้อมูลตัวอย่าง ผู้ใช้ทุกคน PIN 1234 - เริ่มใช้จริง: เข้าเป็นผู้ดูแลระบบ เปิด ข้อมูลหลัก แล้ว งานอื่น แล้ว เริ่มจากว่าง
schtasks /query /tn "WMS Lite backup" >nul 2>&1 && echo ถ้าเพิ่งเปลี่ยนโฟลเดอร์: ตั้งเวลาสำรองใหม่ด้วย  schedule-backup.bat 22:00
echo ถ้าปืนเปิดไม่ได้: อนุญาตพอร์ต 8790 ใน Windows Firewall (ดู อ่านก่อน.txt)
pause
exit /b 0
:old
echo ยังไม่ได้ติดตั้ง: เครื่องนี้มี WMS Lite ชุดเดิมอยู่แล้ว ย้ายข้อมูลมาก่อน แล้วรันใหม่
echo   1. เปิด Command Prompt ในโฟลเดอร์ชุดเดิม พิมพ์  docker compose down
echo   2. ย้ายโฟลเดอร์ data และไฟล์ backup-to.txt จากชุดเดิมมาไว้ใน %~dp0
echo   3. ดับเบิลคลิก install.bat อีกครั้ง
echo ไม่มีชุดเดิมแล้ว และต้องการเริ่มใหม่: พิมพ์  docker rm -f %old%  แล้วรันใหม่
pause
exit /b 1
:seen
echo ยังไม่ได้ติดตั้ง: เครื่องนี้เคยติดตั้ง WMS Lite แล้ว แต่โฟลเดอร์นี้ไม่มีข้อมูล [โฟลเดอร์ data]
echo   อัปเดต: ย้ายโฟลเดอร์ data และไฟล์ backup-to.txt จากชุดเดิมมาไว้ใน %~dp0 แล้วดับเบิลคลิก install.bat อีกครั้ง
echo   เริ่มใหม่ด้วยข้อมูลตัวอย่างจริง ๆ: เปิด Command Prompt ในโฟลเดอร์นี้ พิมพ์  install.bat new
pause
exit /b 1
:err
echo ติดตั้งไม่สำเร็จ ดูรายละเอียด: docker compose logs
pause
exit /b 1
