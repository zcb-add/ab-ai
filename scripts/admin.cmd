@echo off
rem LabAI - admin helper wrapper
rem Usage (from cmd):
rem   admin.cmd stats
rem   admin.cmd reset-password lab07 [newpass]
rem   admin.cmd disable lab07
rem   admin.cmd enable lab07
rem   admin.cmd delete lab07 --yes
rem Keep this file ASCII-only.
set PY=C:\Users\ASUS\AppData\Roaming\uv\tools\open-webui\Scripts\python.exe
"%PY%" "D:\lab-ai\scripts\admin-tool.py" %*
if "%~1"=="" pause
