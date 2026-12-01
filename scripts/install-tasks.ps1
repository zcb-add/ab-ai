# ============================================================
#  LabAI - register / update boot tasks  (run as Administrator)
#  Idempotent: stops old tasks, re-registers with current paths, starts them.
#  Logs to D:\lab-ai\logs\install.log
# ============================================================
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path 'D:\lab-ai\logs' | Out-Null
Start-Transcript -Path 'D:\lab-ai\logs\install.log' -Force | Out-Null

$root = 'D:\lab-ai'
$node = Join-Path $root 'tools\node\node.exe'
$apps = Join-Path $root 'apps'

Write-Output "node: $node"
Write-Output ("node exists: {0}" -f (Test-Path $node))

$tasks = @(
    @{ Name = 'LabAI-Ollama';    Cmd = (Join-Path $root 'scripts\ollama.cmd');                                    Delay = '0000:10' },
    @{ Name = 'LabAI-Web18080';  Cmd = ('"' + $node + '" "' + $apps + '\lab-web\server.mjs" 18080');             Delay = '0000:40' },
    @{ Name = 'LabAI-Rag18082';  Cmd = ('"' + $node + '" "' + $apps + '\lab-rag\server.mjs" 18082');             Delay = '0000:50' },
    @{ Name = 'LabAI-WebUI8080'; Cmd = (Join-Path $root 'scripts\openwebui.cmd');                                Delay = '0001:00' },
    @{ Name = 'LabAI-Proxy8083'; Cmd = ('"' + $node + '" "' + $apps + '\gateway\proxy.mjs" 8083 8080');          Delay = '0002:00' }
)

Write-Output '=== stop old tasks ==='
foreach ($t in $tasks) {
    & schtasks.exe /end /tn $t.Name 2>&1 | Out-Null
}
Start-Sleep -Seconds 4

Write-Output '=== register ==='
foreach ($t in $tasks) {
    $out = & schtasks.exe /create /tn $t.Name /tr $t.Cmd /sc onstart /delay $t.Delay /ru SYSTEM /rl HIGHEST /f 2>&1
    Write-Output ("{0,-18} exit={1} {2}" -f $t.Name, $LASTEXITCODE, ($out -join ' ').Trim())
}

Write-Output '=== start ==='
foreach ($t in $tasks) {
    & schtasks.exe /run /tn $t.Name 2>&1 | Out-Null
    Start-Sleep -Seconds 2
}

Write-Output '=== wait 100s ==='
Start-Sleep -Seconds 100

Write-Output '=== ports ==='
foreach ($p in 11434, 18080, 18082, 8080, 8083) {
    $c = New-Object Net.Sockets.TcpClient
    $ok = $false
    try { $ok = $c.ConnectAsync('127.0.0.1', $p).Wait(1500) -and $c.Connected } catch { }
    $c.Close()
    Write-Output ("  {0,-6} open={1}" -f $p, $ok)
}

Stop-Transcript | Out-Null
