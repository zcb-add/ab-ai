# LabAI - 数据备份
# 会先把运行中的 SQLite 用 VACUUM INTO 做成一致性快照，再压缩，服务不用停。
# 计划任务 LabAI-Backup 每天 02:00 以 SYSTEM 运行；也可手动跑：
#   powershell -ExecutionPolicy Bypass -File scripts\backup.ps1
$ErrorActionPreference = 'Stop'

$root   = 'D:\lab-ai'
$node   = Join-Path $root 'tools\node\node.exe'
$snap   = Join-Path $root 'scripts\sqlite-snapshot.mjs'
$stamp  = Get-Date -Format 'yyyyMMdd-HHmmss'
$outDir = Join-Path $root 'backups'
$work   = Join-Path $env:TEMP ("labai-snap-" + $stamp)

New-Item -ItemType Directory -Force -Path $outDir | Out-Null
New-Item -ItemType Directory -Force -Path $work   | Out-Null

# 需要备份的数据库（源文件 -> 快照里的相对路径）
$databases = @(
    @{ Src = "$root\apps\lab-web\data\lab.db"; Rel = 'lab-web\lab.db' },
    @{ Src = "$root\apps\lab-rag\data\rag.db"; Rel = 'lab-rag\rag.db' },
    @{ Src = "$root\open-webui\data\webui.db";  Rel = 'open-webui\webui.db' }
)

foreach ($db in $databases) {
    if (-not (Test-Path $db.Src)) { continue }
    $dest = Join-Path $work $db.Rel
    New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
    & $node $snap $db.Src $dest
}

# 非数据库文件直接复制（上传件、文档）
$trees = @(
    @{ Src = "$root\apps\lab-web\data\uploads";   Rel = 'lab-web\uploads' },
    @{ Src = "$root\apps\lab-rag\data\docs";      Rel = 'lab-rag\docs' },
    @{ Src = "$root\open-webui\data\uploads";     Rel = 'open-webui\uploads' },
    @{ Src = "$root\theme";                       Rel = 'theme' },
    @{ Src = "$root\scripts";                     Rel = 'scripts' }
)
foreach ($t in $trees) {
    if (-not (Test-Path $t.Src)) { continue }
    $dest = Join-Path $work $t.Rel
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    Copy-Item "$($t.Src)\*" $dest -Recurse -Force -ErrorAction SilentlyContinue
}

$out = Join-Path $outDir "labai-$stamp.zip"
Compress-Archive -Path "$work\*" -DestinationPath $out -CompressionLevel Optimal -Force
Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue

Write-Output ("备份完成: {0} ({1:N1} MB)" -f $out, ((Get-Item $out).Length / 1MB))

# 只保留最近 14 份
Get-ChildItem $outDir -Filter 'labai-*.zip' | Sort-Object LastWriteTime -Descending |
    Select-Object -Skip 14 | Remove-Item -Force -ErrorAction SilentlyContinue
