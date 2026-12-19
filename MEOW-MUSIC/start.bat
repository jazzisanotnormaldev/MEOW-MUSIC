@echo off
title Meow Music - Auto Restart
cd /d "%~dp0"

set "TSX=%~dp0node_modules\.bin\tsx.cmd"

if not exist "%TSX%" (
    echo ERROR: tsx not found!
    echo Run: npm install
    pause
    exit /b 1
)

:restart
echo.
echo [%date% %time%] Starting Meow Music...
echo.

call "%TSX%" "%~dp0index.ts"

echo.
echo Meow Music stopped or crashed.
echo Restarting in 5 seconds...
timeout /t 5 /nobreak >nul
goto restart