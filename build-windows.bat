@echo off
title Build Synthwave IDE
cd /d "%~dp0"
echo.
echo   ==============================================
echo      SYNTHWAVE IDE  -  Windows .exe builder
echo   ==============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [!] Node.js is not installed. Opening the download page...
  echo     Install the LTS version, then run this file again.
  start https://nodejs.org/en/download
  pause
  exit /b 1
)

echo [1/2] Installing build tools (first run takes a few minutes)...
call npm install
if errorlevel 1 (
  echo [!] npm install failed.
  pause
  exit /b 1
)

echo.
echo [2/2] Building the installer and portable .exe...
call npm run dist
if errorlevel 1 (
  echo [!] Build failed. See the messages above.
  pause
  exit /b 1
)

echo.
echo   Done!  Your files are in the "dist" folder:
echo     - SynthwaveIDE-Setup-1.0.0.exe     (installer)
echo     - SynthwaveIDE-Portable-1.0.0.exe  (no install needed)
echo.
start "" "%~dp0dist"
pause
