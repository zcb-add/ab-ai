# LabAI - 配置 Tavily 联网搜索（需管理员：要重启 SYSTEM 任务）
# 用法（二选一）：
#   powershell -ExecutionPolicy Bypass -File apply-websearch.ps1 -ApiKey tvly-xxxx
#   或把 key 写进 D:\lab-ai\.tavily.key 后直接运行本脚本
param(
    [string]$ApiKey = '',
    [ValidateSet('basic', 'advanced')]
    [string]$SearchDepth = 'basic',
    [int]$ResultCount = 5
)

$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path 'D:\lab-ai\logs' | Out-Null
Start-Transcript -Path 'D:\lab-ai\logs\websearch.log' -Force | Out-Null

$root = 'D:\lab-ai'
$node = Join-Path $root 'tools\node\node.exe'
$keyFile = Join-Path $root '.tavily.key'

if (-not $ApiKey -and (Test-Path $keyFile)) {
    $ApiKey = (Get-Content $keyFile -Raw).Trim()
}
if (-not $ApiKey) {
    Write-Output 'ERROR: 没有拿到 API Key。用 -ApiKey 参数传入，或写入 .tavily.key 文件。'
    Stop-Transcript | Out-Null
    exit 1
}
if (-not $ApiKey.StartsWith('tvly-')) {
    Write-Output "WARN: key 不是以 tvly- 开头（当前长度 $($ApiKey.Length)），仍会尝试写入"
}

# 把配置写进 Open WebUI 的数据库（它在启动时读取，所以随后必须重启服务）
$settings = @{
    'web.search.enable'         = 'true'
    'web.search.engine'         = 'tavily'
    'web.search.tavily_api_key' = $ApiKey
    'web.search.tavily_search_depth' = $SearchDepth
    'web.search.result_count'   = [string]$ResultCount
    'web.search.confirmation.enable' = 'true'
    'openai.enable'             = 'false'
} | ConvertTo-Json -Compress

$js = @"
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('D:/lab-ai/open-webui/data/webui.db');
const settings = $settings;
const now = Math.floor(Date.now() / 1000);
for (const [k, v] of Object.entries(settings)) {
  const row = db.prepare('select 1 from config where key = ?').get(k);
  if (row) db.prepare('update config set value = ?, updated_at = ? where key = ?').run(v, now, k);
  else db.prepare('insert into config (key, value, updated_at) values (?, ?, ?)').run(k, v, now);
  console.log('set', k, '=', String(v).slice(0, 40));
}
db.close();
"@
$tmp = Join-Path $root 'tools\_apply-websearch.mjs'
[IO.File]::WriteAllText($tmp, $js, [Text.UTF8Encoding]::new($false))
& $node $tmp
Remove-Item $tmp -Force -ErrorAction SilentlyContinue

Write-Output '=== 重启 Open WebUI ==='
& schtasks.exe /end /tn 'LabAI-WebUI8080' 2>&1 | Out-Null
Start-Sleep -Seconds 5
& schtasks.exe /run /tn 'LabAI-WebUI8080' 2>&1 | Out-Null

Write-Output '=== 等待服务就绪（最长 120s）==='
$deadline = (Get-Date).AddSeconds(120)
$ok = $false
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 5
    $c = New-Object Net.Sockets.TcpClient
    try { $ok = $c.ConnectAsync('127.0.0.1', 8080).Wait(1500) -and $c.Connected } catch { }
    $c.Close()
    if ($ok) { break }
}
Write-Output ("8080 open={0}" -f $ok)

Stop-Transcript | Out-Null
