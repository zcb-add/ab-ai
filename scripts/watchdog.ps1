# LabAI - 看门狗：每 5 分钟检查各服务端口，不通就重启对应计划任务
# 由计划任务 LabAI-Watchdog 以 SYSTEM 身份运行，不需要管理员手动干预。
# 日志：D:\lab-ai\logs\watchdog.log
$ErrorActionPreference = 'Continue'

$logDir = 'D:\lab-ai\logs'
$log    = Join-Path $logDir 'watchdog.log'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Write-Log($msg) {
    $line = ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg)
    Add-Content -Path $log -Value $line -Encoding UTF8
}

# 开机保护期：五个服务任务是错峰启动的（延迟 10~120 秒），
# 如果看门狗开机就开始查，会把"还没到启动时间"误判成"挂了"并强行重启。
$bootTime = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
$uptime = (Get-Date) - $bootTime
$guardSeconds = 240
if ($uptime.TotalSeconds -lt $guardSeconds) {
    $wait = [int]($guardSeconds - $uptime.TotalSeconds)
    Write-Log ("开机 {0:N0} 秒，处于保护期，等待 {1} 秒后再检查" -f $uptime.TotalSeconds, $wait)
    Start-Sleep -Seconds $wait
}

# 日志超过 2 MB 就截断，避免无限增长
if (Test-Path $log) {
    $size = (Get-Item $log).Length
    if ($size -gt 2MB) {
        Copy-Item $log "$log.1" -Force -ErrorAction SilentlyContinue
        Clear-Content $log -Force -ErrorAction SilentlyContinue
    }
}

function Test-Port($port) {
    $client = New-Object Net.Sockets.TcpClient
    try {
        $ok = $client.ConnectAsync('127.0.0.1', $port).Wait(1500) -and $client.Connected
        return $ok
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Test-Http($url) {
    try {
        $r = Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 8
        return ($r.StatusCode -ge 200 -and $r.StatusCode -lt 500)
    } catch {
        return $false
    }
}

$services = @(
    @{ Task = 'LabAI-Ollama';    Port = 11434; Check = $null;                          Label = 'Ollama' },
    @{ Task = 'LabAI-Web18080';  Port = 18080; Check = 'http://127.0.0.1:18080/';      Label = '登记站' },
    @{ Task = 'LabAI-Rag18082';  Port = 18082; Check = 'http://127.0.0.1:18082/api/health'; Label = '知识库' },
    @{ Task = 'LabAI-WebUI8080'; Port = 8080;  Check = 'http://127.0.0.1:8080/api/version'; Label = 'Open WebUI' },
    @{ Task = 'LabAI-Cotton18083'; Port = 18083; Check = 'http://127.0.0.1:18083/api/health'; Label = '棉花问数' },
    @{ Task = 'LabAI-Proxy8083'; Port = 8083;  Check = $null;                              Label = '网关' }
)

$restarted = 0

foreach ($s in $services) {
    $portOk = Test-Port $s.Port
    $httpOk = $true
    if ($portOk -and $s.Check) { $httpOk = Test-Http $s.Check }

    if ($portOk -and $httpOk) { continue }

    $reason = if (-not $portOk) { '端口不通' } else { '端口通但 HTTP 无响应（疑似假死）' }
    Write-Log ("{0} 异常（{1}，端口 {2}），重启任务 {3}" -f $s.Label, $reason, $s.Port, $s.Task)

    & schtasks.exe /end /tn $s.Task 2>&1 | Out-Null
    Start-Sleep -Seconds 3
    & schtasks.exe /run /tn $s.Task 2>&1 | Out-Null

    # 最多等 120 秒
    $deadline = (Get-Date).AddSeconds(120)
    $recovered = $false
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 5
        if (Test-Port $s.Port) { $recovered = $true; break }
    }

    if ($recovered) {
        Write-Log ("{0} 已恢复（端口 {1}）" -f $s.Label, $s.Port)
    } else {
        Write-Log ("{0} 重启后仍未恢复，需要人工检查（见 logs\{2}.log）" -f $s.Label, $s.Port, 'openwebui')
    }
    $restarted++
}

if ($restarted -gt 0) {
    Write-Log ("本轮共处理 {0} 个异常服务" -f $restarted)
}
