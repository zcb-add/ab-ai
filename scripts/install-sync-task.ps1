# LabAI - 注册知识库自动同步任务（需管理员）
# 每 10 分钟扫描 D:\lab-ai\knowledge，把新文档同步进 Open WebUI 知识库
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path 'D:\lab-ai\logs' | Out-Null
Start-Transcript -Path 'D:\lab-ai\logs\sync-task.log' -Force | Out-Null

$root = 'D:\lab-ai'
$node = Join-Path $root 'tools\node\node.exe'
$script = Join-Path $root 'scripts\sync-knowledge.mjs'

$action = New-ScheduledTaskAction -Execute $node -Argument ('"{0}"' -f $script)
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) `
    -RepetitionInterval (New-TimeSpan -Minutes 10)
$triggerBoot = New-ScheduledTaskTrigger -AtStartup

$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 30) `
    -MultipleInstances IgnoreNew

try {
    Register-ScheduledTask -TaskName 'LabAI-SyncKnowledge' -Action $action `
        -Trigger @($triggerBoot, $trigger) -User 'SYSTEM' -RunLevel Highest `
        -Settings $settings -Force -ErrorAction Stop | Out-Null
    Write-Output 'LabAI-SyncKnowledge 注册成功（开机 + 每 10 分钟）'
} catch {
    Write-Output ("注册失败: {0}" -f $_.Exception.Message)
}

Write-Output '=== 立即执行一次 ==='
& $node $script 2>&1 | ForEach-Object { "  $_" }

Stop-Transcript | Out-Null
