#Requires -Version 7
param([string]$Sdk = $env:MSFS2024_SDK)
$ErrorActionPreference = 'Stop'
if (!$Sdk) { $Sdk = 'C:\MSFS 2024 SDK' }
$root = Split-Path $PSScriptRoot
$wasm = Join-Path $Sdk 'WASM'
$bin = Join-Path $wasm 'llvm\bin'
$sys = Join-Path $wasm 'wasi-sysroot'
$lib = Join-Path $sys 'lib\wasm32-wasi'
$out = Join-Path $root 'build'
$null = New-Item -ItemType Directory -Path $out -Force

# Use the compiler and C++ runtime distributed with the 2024 SDK, not Emscripten.
$flags = @(
    '--driver-mode=g++', '--target=wasm32-wasi', "--sysroot=$sys", '-std=c++17', '-O2',
    '-fno-exceptions', '-fno-rtti', '-fms-extensions', '-fvisibility=hidden',
    '-D_LIBCPP_HAS_NO_THREADS', '-D_LIBCPP_HAS_NO_EXCEPTIONS', '-D_WINDLL',
    '-Wall', '-Wextra', '-Wno-unknown-pragmas', '-Wno-pragma-pack',
    '-isystem', "$sys\include\c++\v1", '-isystem', "$wasm\include",
    '-isystem', "$Sdk\SimConnect SDK\include",
    '-c', "$root\recorder\module.cpp", '-o', "$out\Threshold.o"
)
& "$bin\clang-cl.exe" @flags
if ($LASTEXITCODE) { throw "WASM compilation failed: $LASTEXITCODE" }

$link = @(
    '--no-entry', '--allow-undefined', '--export-table', '--export=__wasm_call_ctors',
    '--export=malloc', '--export=free', '--export=module_init', '--export=module_deinit',
    '--export=module_late_update', '--export=GetSimConnectVersion',
    '--export=GetExtensionVersionBuffer', '--export=GetExtensionVersion',
    '--gc-sections', '-O3', '--strip-debug', '-z', 'stack-size=262144',
    '-o', "$out\Threshold.wasm", "$out\Threshold.o",
    '--whole-archive', "$wasm\WasmVersions\MSFS_WasmVersions.a", '--no-whole-archive',
    "-L$lib", '-lc++', '-lc++abi', '-lc', "$lib\libclang_rt.builtins-wasm32.a"
)
& "$bin\wasm-ld.exe" @link
if ($LASTEXITCODE) { throw "WASM link failed: $LASTEXITCODE" }
Write-Host "Compiled build/Threshold.wasm ($((Get-Item "$out\Threshold.wasm").Length) bytes)"
