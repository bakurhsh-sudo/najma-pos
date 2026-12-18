@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js غير مثبت. حمّله من https://nodejs.org ثم أعد تشغيل هذا الملف.
  pause
  exit /b 1
)
:run
node server.js
echo.
echo توقف الخادم، سيُعاد تشغيله بعد 3 ثوان...
timeout /t 3 >nul
goto run
