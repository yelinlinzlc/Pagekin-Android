# Windows 本地包装：转发参数到 upstream-tests.mjs。
# 用法示例：
#   powershell -ExecutionPolicy Bypass -File 安卓移植\ci\upstream-tests.ps1 --mode fast
#   powershell -ExecutionPolicy Bypass -File 安卓移植\ci\upstream-tests.ps1 --mode fast --only typecheck,node
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$script = Join-Path $PSScriptRoot 'upstream-tests.mjs'
& node $script @args
exit $LASTEXITCODE
