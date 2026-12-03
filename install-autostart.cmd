@echo off
rem Starts Virtual Office automatically (hidden) every time you sign in to Windows.
setlocal
set "DIR=%~dp0"
set "DIR=%DIR:~0,-1%"
set "VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\VirtualOffice.vbs"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install it from https://nodejs.org and run this again.
  exit /b 1
)

> "%VBS%" echo ' Virtual Office autostart. Remove with uninstall-autostart.cmd in %DIR%
>> "%VBS%" echo Set sh = CreateObject("WScript.Shell")
>> "%VBS%" echo sh.CurrentDirectory = "%DIR%"
>> "%VBS%" echo sh.Run "node server.js", 0, False

echo Virtual Office will now start by itself when you sign in to Windows.
echo Starting it now as well...
wscript "%VBS%"
echo Open http://127.0.0.1:4317 in your browser. To undo, run uninstall-autostart.cmd.
