@echo off
rem Stops Virtual Office from starting with Windows, and stops the copy that is running now.
setlocal
set "VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\VirtualOffice.vbs"
if not defined PORT set "PORT=4317"

if exist "%VBS%" (
  del "%VBS%"
  echo Removed Virtual Office from Windows startup.
) else (
  echo Virtual Office was not set to start with Windows.
)

rem Stop only the process listening on the office port.
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do (
  taskkill /PID %%p /F >nul 2>nul && echo Stopped the office that was running on port %PORT%.
)
exit /b 0
