@echo off
title Meow Music - Update Restart
cd /d "%~dp0"

echo ============================================
echo  MEOW MUSIC - update restart
echo ============================================
echo.

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\update-restart.ps1"
set "CODE=%ERRORLEVEL%"

echo.
if not "%CODE%"=="0" (
    echo Update restart failed with code %CODE%.
    pause
    exit /b %CODE%
)

echo Update restart finished. This window can be closed.
timeout /t 5 >nul
exit /b 0
