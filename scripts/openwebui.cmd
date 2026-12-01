@echo off
rem LabAI - Open WebUI (runs as SYSTEM at boot)
rem uv 把可执行文件装在 %USERPROFILE%\.local\bin，用环境变量避免写死用户名
set DATA_DIR=D:\lab-ai\open-webui\data
set OLLAMA_BASE_URL=http://127.0.0.1:11434
set RAG_EMBEDDING_ENGINE=ollama
set RAG_EMBEDDING_MODEL=bge-m3
set RAG_OLLAMA_BASE_URL=http://127.0.0.1:11434

rem 联网搜索（Tavily）：数据库里的配置项容易被 JSON 解析规则坑，
rem 这里用环境变量显式开启，更可靠。密钥在 openwebui.secret.cmd（不入库）。
set ENABLE_WEB_SEARCH=True
set ENABLE_WEB_SEARCH_CONFIRMATION=True
set WEB_SEARCH_ENGINE=tavily
set WEB_SEARCH_RESULT_COUNT=5
if exist "%~dp0openwebui.secret.cmd" call "%~dp0openwebui.secret.cmd"

if not exist D:\lab-ai\logs mkdir D:\lab-ai\logs
if not exist "%USERPROFILE%\.local\bin\open-webui.exe" (
    echo [ERROR] open-webui.exe not found. Install it with: uv tool install open-webui
    exit /b 1
)
"%USERPROFILE%\.local\bin\open-webui.exe" serve --host 127.0.0.1 --port 8080 >> D:\lab-ai\logs\openwebui.log 2>&1
