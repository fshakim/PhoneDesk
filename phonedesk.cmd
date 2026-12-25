@echo off
rem Jalankan PhoneDesk di Windows.
where node >nul 2>nul || (echo Node.js tidak ditemukan. Pasang versi LTS dari https://nodejs.org & pause & exit /b 1)
if not exist "%~dp0node_modules\ws" (
  pushd "%~dp0"
  call npm install --omit=dev --no-audit --no-fund || (popd & pause & exit /b 1)
  popd
)
node "%~dp0windows\launch.js" || pause
