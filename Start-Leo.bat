@echo off
title Project Leo

if not exist "%~dp0core\setup_runtime.ps1" goto leomissing

echo.
echo  Checking Leo files and runtime...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0core\setup_runtime.ps1" -LaunchServer
set "LEO_RC=%errorlevel%"

if "%LEO_RC%"=="4" exit /b 0
if "%LEO_RC%"=="5" exit /b 0
if "%LEO_RC%"=="7" exit /b 0

pause
exit /b %LEO_RC%

:leomissing
echo.
echo  Project Leo file is missing: core\setup_runtime.ps1
echo  Leo cannot start. Download Project Leo again and copy it over this folder:
echo.
echo    https://github.com/subratamalakar/Project-Leo/releases/latest
echo.
echo  If the same error comes back after downloading Leo again, Leo cannot
echo  repair it. Please ask for help in the Project Leo support channel:
echo.
echo    https://t.me/ProjectLeoCommunity
echo.
echo  D = download again (opens that page)    C = support channel    E = exit

:lmask
set "LCH="
set /p "LCH=  Type D, C or E, then press Enter: "
if /i "%LCH%"=="E" exit /b 0
if /i "%LCH%"=="C" goto lcontact
if /i "%LCH%"=="D" goto ldown
goto lmask

:lcontact
start "" "https://t.me/ProjectLeoCommunity"
echo  The support channel was opened in your browser. Type D to download again or E to exit.
goto lmask

:ldown
start "" "https://github.com/subratamalakar/Project-Leo/releases/latest"
echo.
echo  The download page was opened in your browser.
echo  Download the newest release, copy it over this folder, then run Start-Leo.bat again.
echo  Still the same error after that? Ask in the support channel: https://t.me/ProjectLeoCommunity
echo.
pause
exit /b 0