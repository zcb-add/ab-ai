# LabAI - 重启指定的三个 Node 服务（需管理员）
# 用于让「只绑 IPv4 + 登录限流」的改动生效
$ErrorActionPreference = 'Continue'
Start-Transcript -Path 'D:\lab-ai\logs\restart-node.log' -Force | Out-Null

$targets = @(
    @{ Task = 'LabAI-Web18080'; Port = 18080 },
    @{ Task = 'LabAI-Rag18082'; Port = 18082 },
    @{ Task = 'LabAI-Proxy8083'; Port = 8083 }
)

foreach ($t in $targets) {
    Write-Output ("重启 {0} ..." -f $t.Task)
    & schtasks.exe /end /tn $t.Task 2>&1 | Out-Null
    Start-Sleep -Seconds 4
    & schtasks.exe /run /tn $t.Task 2>&1 | Out-Null
    Start-Sleep -Seconds 3

    $deadline = (Get-Date).AddSeconds(60)
    $ok = $false
    while ((Get-Date) -lt $deadline) {
        $c = New-Object Net.Sockets.TcpClient
        try { $ok = $c.ConnectAsync('127.0.0.1', $t.Port).Wait(1200) -and $c.Connected } catch { }
        $c.Close()
        if ($ok) { break }
        Start-Sleep -Seconds 3
    }
    Write-Output ("  {0} 端口 {1} -> {2}" -f $t.Task, $t.Port, $(if ($ok) { 'OK' } else { 'FAIL' }))
}

Write-Output '=== 最终端口与绑定点 ==='
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -in 18080, 18082, 8083 } |
    Select-Object LocalAddress, LocalPort |
    Sort-Object LocalPort |
    Format-Table -AutoSize | Out-String | Write-Output

Stop-Transcript | Out-Null
