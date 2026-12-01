# LabAI - 通用 blob 下载器（Ollama 下载卡住/损坏时用）
# 用法：
#   powershell -ExecutionPolicy Bypass -File fetch-blob.ps1 -Repo qwen2.5vl:7b -Tag 7b
# 说明：
#   Ollama 自己的下载器在尾段经常断流，还会留下内容损坏的分块。
#   这里直接按 Range 分块从 registry.ollama.ai 拉，下完校验 sha256 再落位。
param(
    [Parameter(Mandatory = $true)][string]$Name,     # 如 qwen2.5vl
    [string]$Tag = '7b',
    [int]$Workers = 8,
    [int]$ChunkMB = 32
)

$ErrorActionPreference = 'Continue'
$root    = 'D:\lab-ai\ollama-models'
$blobs   = Join-Path $root 'blobs'
$tmpDir  = Join-Path $env:TEMP 'ollama-blob-fetch'

New-Item -ItemType Directory -Force -Path $blobs  | Out-Null
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null

# 1. 取 manifest
$manifestUrl = "https://registry.ollama.ai/v2/library/$Name/manifests/$Tag"
$man = curl.exe -s -L --max-time 30 -H "Accept: application/vnd.docker.distribution.manifest.v2+json" $manifestUrl
if (-not $man) { throw "取 manifest 失败: $manifestUrl" }
$json = $man | ConvertFrom-Json
$layer = $json.layers | Where-Object { $_.mediaType -like '*model*' } | Select-Object -First 1
if (-not $layer) { throw "manifest 里没有 model 层" }

$digest = ($layer.digest -replace '^sha256:', '')
$size   = [int64]$layer.size
Write-Output ("目标: {0}:{1}  blob={2}  {3:N2} GB" -f $Name, $Tag, $digest, ($size / 1GB))

$final    = Join-Path $blobs "sha256-$digest"
$workFile = Join-Path $tmpDir  "$digest.bin"
if (Test-Path $workFile) { Remove-Item $workFile -Force }
if (Test-Path $final)    { Remove-Item $final -Force }
# 清掉可能存在的损坏分块
Get-ChildItem $blobs -Filter "sha256-$digest*" -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

$url = "https://registry.ollama.ai/v2/library/$Name/blobs/sha256:$digest"
$chunk = [int64]$ChunkMB * 1MB
$count = [math]::Floor(($size - 1) / $chunk) + 1
Write-Output ("分块 {0} 个，并发 {1}" -f $count, $Workers)

# 2. 并发分块下载到临时文件（按偏移写入，最后合并）
$parts = Join-Path $tmpDir "parts-$digest"
if (Test-Path $parts) { Remove-Item $parts -Recurse -Force }
New-Item -ItemType Directory -Force -Path $parts | Out-Null

$running = @{}
$failed  = New-Object System.Collections.ArrayList
$next    = 0
$sw = [Diagnostics.Stopwatch]::StartNew()

while ($next -lt $count -or $running.Count -gt 0) {
    while ($running.Count -lt $Workers -and $next -lt $count) {
        $i = $next; $next++
        $start = [int64]$i * $chunk
        $end   = [math]::Min($start + $chunk - 1, $size - 1)
        $file  = Join-Path $parts ("c{0:D5}.bin" -f $i)
        $p = Start-Process curl.exe -NoNewWindow -PassThru -ArgumentList @(
            '-s','-L','--max-time','300','--speed-limit','20000','--speed-time','20',
            '-r',"$start-$end",'-o',$file,$url
        )
        $running[$p.Id] = [pscustomobject]@{ Id=$i; File=$file; Want=($end-$start+1); P=$p; Tries=1 }
    }
    Start-Sleep -Milliseconds 400
    foreach ($k in @($running.Keys)) {
        $job = $running[$k]
        if (-not $job.P.HasExited) { continue }
        $ok = (Test-Path $job.File) -and ((Get-Item $job.File).Length -eq $job.Want)
        if ($ok) { $running.Remove($k); continue }
        if ($job.Tries -ge 3) {
            [void]$failed.Add($job.Id); Remove-Item $job.File -Force -ErrorAction SilentlyContinue; $running.Remove($k)
        } else {
            $start = [int64]$job.Id * $chunk
            $end   = [math]::Min($start + $chunk - 1, $size - 1)
            $job.Tries++
            $job.P = Start-Process curl.exe -NoNewWindow -PassThru -ArgumentList @(
                '-s','-L','--max-time','300','--speed-limit','20000','--speed-time','20',
                '-r',"$start-$end",'-o',$job.File,$url
            )
            $running[$job.P.Id] = $job
            $running.Remove($k)
        }
    }
}
Write-Output ("首轮完成，失败 {0} 块，用时 {1:N0}s" -f $failed.Count, $sw.Elapsed.TotalSeconds)

foreach ($i in $failed) {
    $start = [int64]$i * $chunk
    $end   = [math]::Min($start + $chunk - 1, $size - 1)
    $file  = Join-Path $parts ("c{0:D5}.bin" -f $i)
    for ($t = 1; $t -le 10; $t++) {
        Remove-Item $file -Force -ErrorAction SilentlyContinue
        & curl.exe -s -L --max-time 300 -r "$start-$end" -o $file $url
        if ((Test-Path $file) -and ((Get-Item $file).Length -eq ($end - $start + 1))) { break }
        Start-Sleep -Seconds 2
    }
}

# 3. 合并
$fs = [IO.File]::Open($workFile, 'Create', 'Write')
$missing = 0
for ($i = 0; $i -lt $count; $i++) {
    $file  = Join-Path $parts ("c{0:D5}.bin" -f $i)
    $start = [int64]$i * $chunk
    $end   = [math]::Min($start + $chunk - 1, $size - 1)
    $want  = $end - $start + 1
    if ((Test-Path $file) -and ((Get-Item $file).Length -eq $want)) {
        $bytes = [IO.File]::ReadAllBytes($file)
        $fs.Write($bytes, 0, $bytes.Length)
        Remove-Item $file -Force -ErrorAction SilentlyContinue
    } else { $missing++ }
}
$fs.Close()
Remove-Item $parts -Recurse -Force -ErrorAction SilentlyContinue

$got = (Get-Item $workFile).Length
Write-Output ("合并完成: {0:N0} / {1:N0} 字节，缺块 {2}" -f $got, $size, $missing)

# 4. 校验
Write-Output '校验 sha256...'
$h = (Get-FileHash $workFile -Algorithm SHA256).Hash.ToLower()
if ($h -ne $digest) {
    Write-Output "HASH MISMATCH 实际=$h"
    Remove-Item $workFile -Force -ErrorAction SilentlyContinue
    exit 1
}
Write-Output 'HASH OK'

Move-Item $workFile $final -Force
Remove-Item $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
Write-Output "已落位: $final"
Write-Output "接下来执行: ollama pull $Name`:$Tag"
