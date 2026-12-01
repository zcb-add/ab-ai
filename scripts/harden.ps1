# LabAI - 加固脚本（必须以管理员身份运行）
#  1) 给 5 个服务任务加「失败自动重启」，并取消默认的 72 小时执行上限
#  2) 新建每日备份任务（02:00）与日志轮转任务（03:00）
#  3) 关闭 Open WebUI 里没用到的 OpenAI 集成（消除日志噪音）
#  4) 重启受影响的服务
# 日志：D:\lab-ai\logs\harden.log
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path 'D:\lab-ai\logs' | Out-Null
Start-Transcript -Path 'D:\lab-ai\logs\harden.log' -Force | Out-Null

$root = 'D:\lab-ai'
$node = Join-Path $root 'tools\node\node.exe'

# ---------- 1. 服务任务：失败重启 + 不限执行时长 ----------
Write-Output '=== 1. 服务任务设置 ==='
$serviceTasks = 'LabAI-Ollama', 'LabAI-Web18080', 'LabAI-Rag18082', 'LabAI-WebUI8080', 'LabAI-Proxy8083'
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1)

foreach ($name in $serviceTasks) {
    try {
        Set-ScheduledTask -TaskName $name -Settings $settings -ErrorAction Stop | Out-Null
        Write-Output ("  {0,-18} OK（失败重启 3 次 / 不限时长）" -f $name)
    } catch {
        Write-Output ("  {0,-18} 失败: {1}" -f $name, $_.Exception.Message)
    }
}

# ---------- 2. 备份与日志轮转 ----------
Write-Output '=== 2. 运维任务 ==='
$daily = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Hours 2)

$jobs = @(
    @{ Name = 'LabAI-Backup';     Script = 'backup.ps1';      At = '02:00' },
    @{ Name = 'LabAI-LogRotate';  Script = 'rotate-logs.ps1'; At = '03:00' }
)

foreach ($j in $jobs) {
    $action  = New-ScheduledTaskAction -Execute 'powershell.exe' `
        -Argument ('-NoProfile -ExecutionPolicy Bypass -File "{0}\scripts\{1}"' -f $root, $j.Script)
    $trigger = New-ScheduledTaskTrigger -Daily -At $j.At
    try {
        Register-ScheduledTask -TaskName $j.Name -Action $action -Trigger $trigger `
            -User 'SYSTEM' -RunLevel Highest -Settings $daily -Force -ErrorAction Stop | Out-Null
        Write-Output ("  {0,-18} OK（每天 {1}）" -f $j.Name, $j.At)
    } catch {
        Write-Output ("  {0,-18} 失败: {1}" -f $j.Name, $_.Exception.Message)
    }
}

# ---------- 3. 关闭 OpenAI 集成 ----------
Write-Output '=== 3. 关闭 OpenAI 集成 ==='
try {
    & $node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('D:/lab-ai/open-webui/data/webui.db');const r=db.prepare('update config set value=? where key=?').run('false','openai.enable');console.log('updated rows:',r.changes);db.close();"
} catch {
    Write-Output ("  失败: {0}" -f $_.Exception.Message)
}

# ---------- 4. 重启受影响的服务 ----------
Write-Output '=== 4. 重启服务 ==='
foreach ($name in 'LabAI-Rag18082', 'LabAI-WebUI8080') {
    & schtasks.exe /end /tn $name 2>&1 | Out-Null
    Start-Sleep -Seconds 3
    & schtasks.exe /run /tn $name 2>&1 | Out-Null
    Write-Output ("  restarted {0}" -f $name)
}

Write-Output '=== 5. 等待并检查端口 ==='
Start-Sleep -Seconds 45
foreach ($p in 11434, 18080, 18082, 8080, 8083) {
    $c = New-Object Net.Sockets.TcpClient
    $ok = $false
    try { $ok = $c.ConnectAsync('127.0.0.1', $p).Wait(1500) -and $c.Connected } catch { }
    $c.Close()
    Write-Output ("  {0,-6} open={1}" -f $p, $ok)
}

Stop-Transcript | Out-Null
