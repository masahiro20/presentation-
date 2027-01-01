@echo off
rem Light calculation helper (runs only inside this PC). Keep this window open while using the tool.
setlocal
chcp 65001 >nul
set "HERE=%~dp0"
set "BLENDER="
for /d %%D in ("%ProgramFiles%\Blender Foundation\Blender*") do if exist "%%D\blender.exe" set "BLENDER=%%D\blender.exe"
if "%BLENDER%"=="" (
  echo [ERROR] Blender was not found. Install Blender from https://www.blender.org/download/ and run again.
  pause
  exit /b 1
)
rem Blender ships with its own Python, so no other install is needed.
set "PY="
for /d %%V in ("%BLENDER%\..\*") do if exist "%%V\python\bin\python.exe" set "PY=%%V\python\bin\python.exe"
if "%PY%"=="" (
  echo [ERROR] Python inside Blender was not found.
  pause
  exit /b 1
)
"%PY%" "%HERE%light_server.py"
pause
