@echo off
chcp 65001 >nul
rem 双击运行即可：自动请求管理员权限并执行 hardening
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0harden.ps1"
echo.
pause
