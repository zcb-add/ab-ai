# LabAI - 数据备份（普通权限即可运行）
# 用法: powershell -ExecutionPolicy Bypass -File scripts\backup.ps1
$ErrorActionPreference = 'Stop'

$root    = 'D:\lab-ai'
$stamp   = Get-Date -Format 'yyyyMMdd-HHmmss'
$outDir  = Join-Path $root 'backups'
$out     = Join-Path $outDir "labai-$stamp.zip"

New-Item -ItemType Directory -Force -Path $outDir | Out-Null

# 只备份数据，不含模型和运行时
$targets = @(
    (Join-Path $root 'apps\lab-web\data'),
    (Join-Path $root 'apps\lab-rag\data'),
    (Join-Path $root 'openwebui\data'),
    (Join-Path $root 'theme'),
    (Join-Path $root 'scripts')
) | Where-Object { Test-Path $_ }

if (-not $targets) { throw '没有找到可备份的数据目录' }

Write-Output ("备份 {0} 个目录 -> {1}" -f $targets.Count, $out)
Compress-Archive -Path $targets -DestinationPath $out -CompressionLevel Optimal -Force

$size = [math]::Round((Get-Item $out).Length / 1MB, 1)
Write-Output ("完成: {0} ({1} MB)" -f $out, $size)

# 只保留最近 14 份
Get-ChildItem $outDir -Filter 'labai-*.zip' | Sort-Object LastWriteTime -Descending |
    Select-Object -Skip 14 | Remove-Item -Force -ErrorAction SilentlyContinue
