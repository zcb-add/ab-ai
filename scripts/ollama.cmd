@echo off
rem LabAI - Ollama server (runs as SYSTEM at boot)
rem Keep this file ASCII-only: cmd.exe parses .cmd in the OEM codepage,
rem and non-ASCII comments can break line parsing.
rem
rem IMPORTANT: runs as SYSTEM, so %LOCALAPPDATA% points to the system profile.
rem Always use the absolute path of the installed ollama.exe.
set OLLAMA_EXE=C:\Users\ASUS\AppData\Local\Programs\Ollama\ollama.exe

set OLLAMA_MODELS=D:\lab-ai\ollama-models
set OLLAMA_HOST=127.0.0.1:11434

if not exist D:\lab-ai\logs mkdir D:\lab-ai\logs
if not exist "%OLLAMA_EXE%" (
    echo [ERROR] ollama.exe not found at %OLLAMA_EXE%
    exit /b 1
)
"%OLLAMA_EXE%" serve >> D:\lab-ai\logs\ollama.log 2>&1
