@echo off
rem LabAI - Open WebUI (runs as SYSTEM at boot)
rem
rem IMPORTANT: this script runs as SYSTEM, so %USERPROFILE% points to
rem C:\Windows\system32\config\systemprofile, which has no open-webui.exe.
rem Always use absolute paths here.
set OPENWEBUI_EXE=C:\Users\ASUS\.local\bin\open-webui.exe

set DATA_DIR=D:\lab-ai\open-webui\data
set OLLAMA_BASE_URL=http://127.0.0.1:11434
set RAG_EMBEDDING_ENGINE=ollama
set RAG_EMBEDDING_MODEL=bge-m3
set RAG_OLLAMA_BASE_URL=http://127.0.0.1:11434

rem Without this, raw Ollama models (not registered in the model table) are
rem admin-only: regular users see an empty model list. We only expose two
rem models to a closed lab, so bypass is the intended behaviour here.
set BYPASS_MODEL_ACCESS_CONTROL=true

rem Web search (Tavily) via env vars; API key lives in openwebui.secret.cmd
set ENABLE_WEB_SEARCH=True
set ENABLE_WEB_SEARCH_CONFIRMATION=False
set WEB_SEARCH_ENGINE=tavily
set WEB_SEARCH_RESULT_COUNT=5
if exist "D:\lab-ai\scripts\openwebui.secret.cmd" call "D:\lab-ai\scripts\openwebui.secret.cmd"

if not exist D:\lab-ai\logs mkdir D:\lab-ai\logs
if not exist "%OPENWEBUI_EXE%" (
    echo [ERROR] open-webui.exe not found at %OPENWEBUI_EXE%
    exit /b 1
)
"%OPENWEBUI_EXE%" serve --host 127.0.0.1 --port 8080 >> D:\lab-ai\logs\openwebui.log 2>&1
