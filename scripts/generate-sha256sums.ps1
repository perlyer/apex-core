param(
    [string]$ArtifactsDir = ""
)

$ErrorActionPreference = "Stop"

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$targets = @()

if (-not [string]::IsNullOrWhiteSpace($ArtifactsDir)) {
    if (-not (Test-Path $ArtifactsDir)) {
        Write-Error "Artifacts directory not found: $ArtifactsDir"
        exit 1
    }
    $outDir = (Resolve-Path $ArtifactsDir).Path
    $targets = @(
        Get-ChildItem $outDir -File |
            Where-Object { $_.Extension -ne ".sha256" -and $_.Name -ne "SHA256SUMS.txt" } |
            Sort-Object Name
    )
    if ($targets.Count -eq 0) {
        Write-Error "No release artifacts found in $outDir."
        exit 1
    }
    $label = $outDir
} else {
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
    $outDir = Join-Path $releaseDir "bundle"
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null

    $exe = Join-Path $releaseDir "ApexCore.exe"
    $portable = Join-Path $outDir "ApexCore-portable-x64.exe"
    if (Test-Path $exe) {
        Copy-Item $exe $portable -Force
        $targets += Get-Item $portable
    }

    $nsisDir = Join-Path $outDir "nsis"
    if (Test-Path $nsisDir) {
        $targets += Get-ChildItem $nsisDir -Filter "*_${ver}_x64-setup.exe" -File
    }

    $msiDir = Join-Path $outDir "msi"
    if (Test-Path $msiDir) {
        $targets += Get-ChildItem $msiDir -Filter "*_${ver}_*.msi" -File
    }

    $targets = @($targets | Sort-Object Name)
    if ($targets.Count -eq 0) {
        Write-Error "No release binaries found for v$ver in $releaseDir. Run 'npm run tauri build' first."
        exit 1
    }
    $label = "v$ver"
}

$outFile = Join-Path $outDir "SHA256SUMS.txt"

$lines = @()
foreach ($file in $targets) {
    $hash = (Get-FileHash -Path $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $entry = "$hash  $($file.Name)"
    $sidecarPath = "$($file.FullName).sha256"
    [System.IO.File]::WriteAllLines($sidecarPath, @($entry), $utf8NoBom)
    $lines += $entry
}

[System.IO.File]::WriteAllLines($outFile, $lines, $utf8NoBom)
if ((Get-Item $outFile).Length -lt 64) {
    throw "SHA256SUMS.txt is empty or invalid: $outFile"
}
Write-Output "Generated $outFile + per-file .sha256 sidecars ($label)"
$lines | ForEach-Object { Write-Output "  $_" }
