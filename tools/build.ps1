#Requires -Version 7
param([string]$Sdk = $env:MSFS2024_SDK)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$name = 'qiuyue-msfs2024-landing-rate'
$dist = Join-Path $root 'dist'
$pkg = Join-Path $dist $name
& "$PSScriptRoot\compile.ps1" -Sdk $Sdk
& node --test --test-reporter=spec "$root\tests\recorder.test.mjs"
if ($LASTEXITCODE) { throw 'Recorder tests failed' }

# Only the toolbar definition needs the in-sim compiler. Reuse the validated
# SPB and manifest for this exact package; keep preview/test content outside it.
$panel = 'html_ui/InGamePanels/ThresholdLR'
# Separate simulator views share the same markup, controls and scripts.
# The non-toolbar view starts with zero visible content or click area.
$notice = (Get-Content -LiteralPath "$root\panel\ThresholdLR.html" -Raw).
    Replace('PANEL_THRESHOLD_LR_REPORT','PANEL_THRESHOLD_LR_SUMMARY').
    Replace('<ingamepanel-threshold-lr>', '<ingamepanel-threshold-lr class="thr-silent">')
Set-Content -LiteralPath "$root\build\ThresholdLRNotice.html" -Value $notice -Encoding utf8NoBOM -NoNewline
$files = [ordered]@{
    'InGamePanels/ThresholdLR.spb' = 'sdk/compiled/ThresholdLR.spb'
    'InGamePanels/ThresholdLRNotice.spb' = 'sdk/compiled/ThresholdLRNotice.spb'
    "$panel/LICENSE.txt" = 'LICENSE'
    "$panel/ThresholdLRNotice.html" = 'build/ThresholdLRNotice.html'
    'modules/Threshold.wasm' = 'build/Threshold.wasm'
    'html_ui/icons/toolbar/ICON_TOOLBAR_THRESHOLD_LR.svg' = 'assets/ICON_TOOLBAR_THRESHOLD_LR.svg'
    'html_ui/Textures/Menu/toolbar/ICON_TOOLBAR_THRESHOLD_LR.svg' = 'assets/ICON_TOOLBAR_THRESHOLD_LR.svg'
}
foreach ($file in 'ThresholdLR.html','panel.css','graphs.js','card.js','ui.js','bridge.js','host.js') {
    if ($file.EndsWith('.js')) {
        & node --check (Join-Path $root "panel/$file")
        if ($LASTEXITCODE) { throw "Syntax error: $file" }
    }
    $files["$panel/$file"]="panel/$file"
}

$total = 0L
$items = foreach ($file in $files.GetEnumerator()) {
    $target = Join-Path $pkg $file.Key
    $null = New-Item -ItemType Directory -Path (Split-Path $target) -Force
    Copy-Item -LiteralPath (Join-Path $root $file.Value) -Destination $target -Force
    $item = Get-Item -LiteralPath $target
    $total += $item.Length
    [ordered]@{
        path = $file.Key.ToLowerInvariant()
        size = $item.Length
        date = $item.LastWriteTimeUtc.ToFileTimeUtc()
    }
}
$manifest = Get-Content -LiteralPath "$root\sdk\compiled\manifest.json" -Raw | ConvertFrom-Json
$manifest.total_package_size = [string]$total
$manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath "$pkg\manifest.json" -Encoding utf8NoBOM
[ordered]@{ content = @($items | Sort-Object { $_.path }) } | ConvertTo-Json -Depth 4 |
    Set-Content -LiteralPath "$pkg\layout.json" -Encoding utf8NoBOM
& "$PSScriptRoot\verify.ps1" -Path $pkg

$zipPath = Join-Path $dist "$name-$($manifest.package_version).zip"
$stream = [IO.File]::Open($zipPath,[IO.FileMode]::Create)
try {
    $zip = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in @('manifest.json','layout.json') + @($files.Keys)) {
            $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,(Join-Path $pkg $file),"$name/$file")
        }
    } finally { $zip.Dispose() }
} finally { $stream.Dispose() }
$zip = [IO.Compression.ZipFile]::OpenRead($zipPath)
try {
    if ($zip.Entries.Count -ne $files.Count+2) { throw 'Incomplete archive' }
    foreach ($f in $zip.Entries) {
        if ($f.Length -ne (Get-Item -LiteralPath (Join-Path $dist $f.FullName)).Length) {
            throw "Archive entry size mismatch: $($f.FullName)"
        }
    }
} finally { $zip.Dispose() }
Write-Host "Packaged: $zipPath"
& node "$PSScriptRoot\preview.mjs"
if ($LASTEXITCODE) { throw 'Failed to generate preview' }
