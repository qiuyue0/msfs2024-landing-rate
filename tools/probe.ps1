#Requires -Version 7
param([switch]$BuildOnly)
# Optional: validate SimConnect schema on a running simulator. This does not install anything.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$dest = Join-Path $root 'build\probe'
$null = New-Item -ItemType Directory -Path $dest -Force
$vs = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (!$vs) { throw 'Install Visual Studio with the Desktop C++ workload.' }
Import-Module "$vs\Common7\Tools\Microsoft.VisualStudio.DevShell.dll"
Enter-VsDevShell -VsInstallPath $vs -SkipAutomaticLocation -DevCmdArguments '-arch=x64 -host_arch=x64' | Out-Null
$sc = Join-Path $env:MSFS2024_SDK 'SimConnect SDK'
Copy-Item "$sc\lib\SimConnect.dll" $dest -Force
& cl.exe /nologo /std:c++17 /EHsc /O2 "/I$sc\include" "/Fo$dest\probe.obj" "/Fe$dest\probe.exe" "$root\tests\probe.cpp" "$sc\lib\SimConnect.lib"
if ($LASTEXITCODE) { throw 'Probe build failed.' }
if ($BuildOnly) { return }
& "$dest\probe.exe"
exit $LASTEXITCODE
