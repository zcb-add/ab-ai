@echo off
rem LabAI - Ollama server (runs as SYSTEM at boot)
rem Ollama 默认安装到当前用户目录，用环境变量避免写死用户名
set OLLAMA_MODELS=D:\lab-ai\ollama-models
set OLLAMA_HOST=127.0.0.1:11434
if not exist D:\lab-ai\logs mkdir D:\lab-ai\logs
if not exist "%LOCALAPPDATA%\Programs\Ollama\ollama.exe" (
    echo [ERROR] ollama.exe not found in %LOCALAPPDATA%\Programs\Ollama
    exit /b 1
)
"%LOCALAPPDATA%\Programs\Ollama\ollama.exe" serve >> D:\lab-ai\logs\ollama.log 2>&1
