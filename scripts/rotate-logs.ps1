# LabAI - 日志轮转（普通权限即可运行）
# 规则：单个日志超过 5 MB 就归档成 .1，最多保留 5 份
$ErrorActionPreference = 'Continue'

$logDir  = 'D:\lab-ai\logs'
$maxSize = 5MB
$keep    = 5

if (-not (Test-Path $logDir)) { exit 0 }

Get-ChildItem $logDir -File -Filter *.log | ForEach-Object {
    if ($_.Length -lt $maxSize) { return }

    # 已有的归档整体后移一位，最老的丢掉
    for ($i = $keep - 1; $i -ge 1; $i--) {
        $from = Join-Path $logDir ("{0}.{1}" -f $_.Name, $i)
        $to   = Join-Path $logDir ("{0}.{1}" -f $_.Name, ($i + 1))
        if (Test-Path $from) { Move-Item $from $to -Force -ErrorAction SilentlyContinue }
    }

    $archive = Join-Path $logDir ("{0}.1" -f $_.Name)
    try {
        # 服务可能正占用文件，用「复制 + 截断」而不是直接重命名
        Copy-Item $_.FullName $archive -Force -ErrorAction Stop
        Clear-Content $_.FullName -Force -ErrorAction Stop
        Write-Output ("rotated {0} -> {1}" -f $_.Name, (Split-Path $archive -Leaf))
    } catch {
        Write-Output ("skip {0}: {1}" -f $_.Name, $_.Exception.Message)
    }
}
