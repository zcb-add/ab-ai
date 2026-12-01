# LabAI - 注册看门狗任务（需管理员）
#  1) 创建 LabAI-Watchdog：开机后启动，之后每 5 分钟跑一次
#  2) 立即执行一次，把当前挂掉的服务拉起来
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path 'D:\lab-ai\logs' | Out-Null
Start-Transcript -Path 'D:\lab-ai\logs\watchdog-install.log' -Force | Out-Null

$script = 'D:\lab-ai\scripts\watchdog.ps1'

$action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument ('-NoProfile -ExecutionPolicy Bypass -File "{0}"' -f $script)

$triggerBoot   = New-ScheduledTaskTrigger -AtStartup
$triggerRepeat = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Minutes 5)

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 15) `
    -RestartCount 2 `
    -RestartInterval (New-TimeSpan -Minutes 1)

try {
    Register-ScheduledTask -TaskName 'LabAI-Watchdog' -Action $action `
        -Trigger @($triggerBoot, $triggerRepeat) -User 'SYSTEM' -RunLevel Highest `
        -Settings $settings -Force -ErrorAction Stop | Out-Null
    Write-Output 'LabAI-Watchdog 注册成功（开机 + 每 5 分钟）'
} catch {
    Write-Output ("LabAI-Watchdog 注册失败: {0}" -f $_.Exception.Message)
}

Write-Output '=== 立即执行一次看门狗 ==='
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script

Write-Output '=== 端口检查 ==='
foreach ($p in 11434, 18080, 18082, 8080, 8083) {
    $c = New-Object Net.Sockets.TcpClient
    $ok = $false
    try { $ok = $c.ConnectAsync('127.0.0.1', $p).Wait(1500) -and $c.Connected } catch { }
    $c.Close()
    Write-Output ("  {0,-6} open={1}" -f $p, $ok)
}

Stop-Transcript | Out-Null
