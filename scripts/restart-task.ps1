# LabAI - restart one scheduled task (run as Administrator)
# 用法: powershell -ExecutionPolicy Bypass -File scripts\restart-task.ps1 -Name LabAI-Proxy8083
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('LabAI-Ollama', 'LabAI-Web18080', 'LabAI-Rag18082', 'LabAI-WebUI8080', 'LabAI-Proxy8083')]
    [string]$Name
)

$ErrorActionPreference = 'Continue'
$ports = @{
    'LabAI-Ollama'    = 11434
    'LabAI-Web18080'  = 18080
    'LabAI-Rag18082'  = 18082
    'LabAI-WebUI8080' = 8080
    'LabAI-Proxy8083' = 8083
}

$port = $ports[$Name]
Write-Output ("重启 {0}（端口 {1}）..." -f $Name, $port)

& schtasks.exe /end /tn $Name 2>&1 | Out-Null
Start-Sleep -Seconds 3
& schtasks.exe /run /tn $Name 2>&1 | Out-Null

$deadline = (Get-Date).AddSeconds(120)
while ((Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 3
    $c = New-Object Net.Sockets.TcpClient
    $ok = $false
    try { $ok = $c.ConnectAsync('127.0.0.1', $port).Wait(1200) -and $c.Connected } catch { }
    $c.Close()
    if ($ok) { Write-Output ("OK: 端口 {0} 已就绪" -f $port); exit 0 }
}

Write-Output ("超时: 端口 {0} 未就绪，请查看 D:\lab-ai\logs\" -f $port)
exit 1
