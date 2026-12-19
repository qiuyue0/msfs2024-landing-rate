#Requires -Version 7
param([string]$Path = (Join-Path (Split-Path $PSScriptRoot) 'dist\qiuyue-msfs2024-landing-rate'))
$ErrorActionPreference = 'Stop'
$dir = (Resolve-Path -LiteralPath $Path).Path
$manifest = Get-Content -LiteralPath "$dir\manifest.json" -Raw | ConvertFrom-Json
$layout = (Get-Content -LiteralPath "$dir\layout.json" -Raw | ConvertFrom-Json).content
$definition = [xml](Get-Content -LiteralPath "$PSScriptRoot\..\sdk\PackageDefinitions\qiuyue-msfs2024-landing-rate.xml" -Raw)
if ($manifest.package_version -ne $definition.AssetPackage.Version) {
    throw 'Recompile both panel SPBs and the manifest with the SDK before packaging this version.'
}
if ($manifest.title -ne $definition.AssetPackage.ItemSettings.Title -or $manifest.title -ne 'Landing Rate') {
    throw 'Unexpected package title'
}
if ($manifest.builder -ne 'Microsoft Flight Simulator 2024' -or $manifest.package_order_hint -ne 'UI_PATCH') {
    throw 'Not a native 2024 UI package'
}
$actual = @(Get-ChildItem -LiteralPath $dir -Recurse -File | ForEach-Object {
    [IO.Path]::GetRelativePath($dir,$_.FullName).Replace('\','/').ToLowerInvariant()
} | Where-Object { $_ -notin 'manifest.json','layout.json' })
if (Compare-Object ($actual | Sort-Object) ($layout.path | Sort-Object)) { throw 'VFS file list mismatch' }
$total = 0L
foreach ($entry in $layout) {
    if ($entry.path.Contains('..') -or [IO.Path]::IsPathRooted($entry.path)) { throw 'Invalid VFS path' }
    $file = Get-Item -LiteralPath (Join-Path $dir $entry.path)
    if ($entry.size -ne $file.Length -or !$entry.date) { throw "Invalid layout entry: $($entry.path)" }
    $total += $file.Length
}
if ($total -ne [long]$manifest.total_package_size) { throw 'Incorrect total size' }
foreach ($name in 'ThresholdLR','ThresholdLRNotice') {
    $xml = [xml](Get-Content -LiteralPath "$PSScriptRoot\..\sdk\PackageSources\InGamePanels\$name.xml" -Raw)
    $panel = $xml.'SimBase.Document'.'InGamePanels.InGamePanelDefinition'
    $html = Get-Content -LiteralPath (Join-Path $dir $panel.url) -Raw
    if (!$html.Contains(('panel-id="{0}"' -f $panel.id)) -or !$html.Contains('content-fit="true"') -or
        !$html.Contains('id="thr-shortcut"') -or !$html.Contains('id="thr-minimize"') -or
        $panel.HAnchor -ne 'LEFT' -or $panel.defaultLeft -ne '0' -or [int]$panel.defaultWidth -ne 50 -or
        [int]$panel.defaultHeight -ne 32 -or [int]$panel.minHeight -gt 3 -or $panel.resizeDirections -ne 'x') {
        throw "Bad panel binding or placement: $name"
    }
    if ("InGamePanels/$name.spb" -notin $layout.path) {throw "Missing $name.spb"}
    if ($name -eq 'ThresholdLRNotice') {
        if (!$html.Contains('class="thr-silent"') -or $panel.buttonVisible -ne 'false') {throw 'Notification view must start hidden'}
    } else {
        @("html_ui/icons/toolbar/$($panel.icon).svg", "html_ui/Textures/Menu/toolbar/$($panel.icon).svg",
          'modules/Threshold.wasm') | ForEach-Object {
            if ($_ -notin $layout.path) { throw "Missing: $_" }
        }
    }
    foreach ($item in [regex]::Matches($html,'(?:src|href)="\./([^"]+)"')) {
        if ("html_ui/InGamePanels/ThresholdLR/$($item.Groups[1].Value)" -notin $layout.path) {
            throw "Missing panel asset: $item"
        }
    }
}
if ($actual | Where-Object {$_ -match '(preview|demo|probe|\.dll|\.exe|\.map$)'}) { throw 'Development artifact in Community package' }
Write-Host "Verified $($actual.Count) VFS entries ($total bytes): $dir"
