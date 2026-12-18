# Windows 本地包装：转发参数到 host-tests.mjs。
# 用法示例：
#   powershell -ExecutionPolicy Bypass -File 安卓移植\ci\host-tests.ps1
#   powershell -ExecutionPolicy Bypass -File 安卓移植\ci\host-tests.ps1 --only sqlite,entry
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$script = Join-Path $PSScriptRoot 'host-tests.mjs'
& node $script @args
exit $LASTEXITCODE
