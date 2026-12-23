@echo off
chcp 65001 >nul
rem สำรองข้อมูลทั้งหมด (ฐานข้อมูล ไฟล์แนบ ค่าลับของ PIN) เป็นไฟล์เดียว หยุดเซิร์ฟเวอร์ไม่กี่วินาทีระหว่างคัดลอก
rem แล้วคัดลอกไปเก็บนอกเครื่อง (แฟลชไดรฟ์ / NAS) ตามโฟลเดอร์ในไฟล์ backup-to.txt
rem backup.bat = สำรองแล้วรอกดปุ่ม   backup.bat auto = ใช้กับ Task Scheduler ไม่รอกดปุ่ม
rem เก็บในเครื่อง 14 ไฟล์ล่าสุด ที่ปลายทาง 30 ไฟล์ล่าสุด บันทึกผลใน backups\backup.log
setlocal
cd /d "%~dp0"
set "MODE=%~1"
set "DEST="
if exist backup-to.txt for /f "usebackq delims=" %%d in (`powershell -NoProfile -Command "(Get-Content -LiteralPath backup-to.txt -TotalCount 1).Trim()"`) do set "DEST=%%d"
if not exist backups mkdir backups
if not exist data goto :nodata
rem ชื่อไฟล์เป็นปี ค.ศ. เสมอ (Windows ที่ตั้งเป็นไทยให้ปี พ.ศ.)
for /f "usebackq" %%t in (`powershell -NoProfile -Command "(Get-Date).ToString('yyyyMMdd-HHmmss', [Globalization.CultureInfo]::InvariantCulture)"`) do set "ts=%%t"
set "f=wms-data-%ts%.tar.gz"
if exist backups\*.part del /q backups\*.part
echo กำลังสำรองข้อมูล เซิร์ฟเวอร์หยุดอยู่ ห้ามปิดหน้าต่างนี้จนกว่าจะเสร็จ
docker compose stop >nul 2>&1
if errorlevel 1 goto :nodocker
tar czf "backups\%f%.part" data
set rc=%errorlevel%
call :start
if not "%rc%"=="0" goto :tarfail
move /y "backups\%f%.part" "backups\%f%" >nul
call :log สำรองแล้ว: backups\%f%
powershell -NoProfile -Command "Get-ChildItem -LiteralPath 'backups' -Filter 'wms-data-*.tar.gz' | Sort-Object LastWriteTime -Descending | Select-Object -Skip 14 | Remove-Item"
if "%DEST%"=="" goto :nodest
if not exist "%DEST%\*" goto :missing
copy /y "backups\%f%" "%DEST%\%f%.part" >nul
if errorlevel 1 goto :copyfail
move /y "%DEST%\%f%.part" "%DEST%\%f%" >nul
if errorlevel 1 goto :copyfail
call :log คัดลอกไปนอกเครื่องแล้ว: %DEST%\%f%
powershell -NoProfile -Command "Get-ChildItem -LiteralPath $env:DEST -Filter 'wms-data-*.tar.gz' | Sort-Object LastWriteTime -Descending | Select-Object -Skip 30 | Remove-Item"
echo กู้คืน: หยุดเซิร์ฟเวอร์ ย้ายโฟลเดอร์ data เดิมออก แตกไฟล์สำรองในโฟลเดอร์นี้ แล้วเปิดใหม่ ดู อ่านก่อน.txt
goto :done

:nodest
echo ยังไม่ได้ตั้งที่เก็บนอกเครื่อง: ใส่โฟลเดอร์ปลายทาง เช่น E:\wms-backup ในไฟล์ backup-to.txt
goto :done
:nodata
call :log สำรองไม่สำเร็จ: ไม่มีโฟลเดอร์ data ใน %~dp0
goto :fail
:nodocker
call :log สำรองไม่สำเร็จ: หยุดเซิร์ฟเวอร์ไม่ได้ - เปิด Docker Desktop อยู่ไหม
goto :fail
:tarfail
if exist "backups\%f%.part" del "backups\%f%.part"
call :log สำรองไม่สำเร็จ: tar ออกด้วยรหัส %rc%
goto :fail
:missing
call :log คัดลอกไม่สำเร็จ: ไม่เจอโฟลเดอร์ %DEST% - เสียบแฟลชไดรฟ์ / ต่อ NAS หรือยัง
goto :fail
:copyfail
if exist "%DEST%\%f%.part" del "%DEST%\%f%.part"
call :log คัดลอกไม่สำเร็จ: เขียนลง %DEST% ไม่ได้
goto :fail

:start
docker compose start >nul 2>&1
if not errorlevel 1 exit /b 0
ping -n 3 127.0.0.1 >nul
docker compose start >nul 2>&1
if errorlevel 1 call :log คำเตือน: เซิร์ฟเวอร์ยังปิดอยู่ พิมพ์ในโฟลเดอร์นี้  docker compose start
exit /b 0

:log
echo %*
>>backups\backup.log echo %date% %time% %*
exit /b 0

:done
if /i not "%MODE%"=="auto" pause
exit /b 0
:fail
if /i not "%MODE%"=="auto" pause
exit /b 1
