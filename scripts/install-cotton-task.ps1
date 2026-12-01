# LabAI - 注册棉花问数服务为开机任务（需管理员）
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path 'D:\lab-ai\logs' | Out-Null
Start-Transcript -Path 'D:\lab-ai\logs\cotton-task.log' -Force | Out-Null

$root = 'D:\lab-ai'
$node = Join-Path $root 'tools\node\node.exe'
$cmd = ('"' + $node + '" "' + $root + '\apps\cotton-data\server.mjs" 18083')

$out = & schtasks.exe /create /tn 'LabAI-Cotton18083' /tr $cmd /sc onstart /delay '0000:55' /ru SYSTEM /rl HIGHEST /f 2>&1
Write-Output ("注册: exit={0} {1}" -f $LASTEXITCODE, ($out -join ' ').Trim())

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)
Set-ScheduledTask -TaskName 'LabAI-Cotton18083' -Settings $settings | Out-Null
Write-Output '任务设置：失败重启 3 次 / 不限时长'

& schtasks.exe /run /tn 'LabAI-Cotton18083' 2>&1 | Out-Null
Start-Sleep -Seconds 10

$c = New-Object Net.Sockets.TcpClient
$ok = $false
try { $ok = $c.ConnectAsync('127.0.0.1', 18083).Wait(2000) -and $c.Connected } catch { }
$c.Close()
Write-Output ("18083 open={0}" -f $ok)

Stop-Transcript | Out-Null
