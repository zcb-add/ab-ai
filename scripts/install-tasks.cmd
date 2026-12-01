@echo off
rem LabAI - register boot tasks with admin rights (double-click)
rem Keep this file ASCII-only.
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-tasks.ps1"
echo.
pause
