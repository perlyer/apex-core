$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$conf = Get-Content (Join-Path $repo "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json
$ver  = $conf.version

$msvcReleaseDir = Join-Path $repo "src-tauri\target\x86_64-pc-windows-msvc\release"
$defaultReleaseDir = Join-Path $repo "src-tauri\target\release"
if ((Test-Path (Join-Path $msvcReleaseDir "ApexCore.exe")) -or (Test-Path (Join-Path $msvcReleaseDir "bundle"))) {
    $releaseDir = $msvcReleaseDir
} else {
    $releaseDir = $defaultReleaseDir
}
$bundleDir = Join-Path $releaseDir "bundle"
New-Item -ItemType Directory -Force -Path $bundleDir | Out-Null

$targets = @()
$exe = Join-Path $releaseDir "ApexCore.exe"
$portable = Join-Path $bundleDir "ApexCore-portable-x64.exe"
if (Test-Path $exe) {
    Copy-Item $exe $portable -Force
    $targets += Get-Item $portable
}

$nsisDir = Join-Path $bundleDir "nsis"
if (Test-Path $nsisDir) {
    $targets += Get-ChildItem $nsisDir -Filter "*_${ver}_x64-setup.exe" -File
}

$msiDir = Join-Path $bundleDir "msi"
if (Test-Path $msiDir) {
    $targets += Get-ChildItem $msiDir -Filter "*_${ver}_*.msi" -File
}

if ($targets.Count -eq 0) {
    Write-Error "No release binaries found for v$ver in $releaseDir. Run 'npm run tauri build' first."
    exit 1
}

$outFile = Join-Path $bundleDir "SHA256SUMS.txt"

$lines = @()
foreach ($file in $targets) {
    $hash = (Get-FileHash -Path $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $lines += "$hash  $($file.Name)"
}

[System.IO.File]::WriteAllLines($outFile, $lines, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "Generated $outFile (v$ver)"
$lines | ForEach-Object { Write-Output "  $_" }
