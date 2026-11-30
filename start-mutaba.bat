@echo off
chcp 65001 >nul
title منصة متابعة
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js غير مثبت. ثبّته من https://nodejs.org ثم أعد التشغيل.
  start https://nodejs.org
  pause
  exit /b 1
)

if not exist node_modules (
  echo [1/2] تثبيت المكتبات - مرة واحدة فقط...
  call npm install --no-audit --no-fund
  if errorlevel 1 ( echo فشل التثبيت. تأكد من الاتصال بالإنترنت. & pause & exit /b 1 )
)

if not exist dist\client\index.html (
  echo [2/2] بناء الواجهة - مرة واحدة فقط...
  call npm run build
  if errorlevel 1 ( echo فشل البناء. & pause & exit /b 1 )
)

echo.
echo المنصة تعمل الآن على http://localhost:4173
echo لا تغلق هذه النافذة أثناء العرض.
echo.
start "" cmd /c "timeout /t 4 >nul & start http://localhost:4173"
call npm start
pause
