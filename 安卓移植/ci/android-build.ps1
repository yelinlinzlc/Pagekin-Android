# Windows 本地包装：转发参数到 android-build.mjs（Node 脚本本体跨平台，CI/Linux 直接用 node）。
# 用法示例：
#   powershell -ExecutionPolicy Bypass -File 安卓移植\ci\android-build.ps1 --debug --abi x86_64
#   powershell -ExecutionPolicy Bypass -File 安卓移植\ci\android-build.ps1 --release --channel github --abi arm64-v8a --legacy-packaging --release-asset
#   powershell -ExecutionPolicy Bypass -File 安卓移植\ci\android-build.ps1 --release --sign   # 需先设置 PAGEKIN_KEYSTORE_* 环境变量
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$env:PYTHONIOENCODING = 'utf-8'
$script = Join-Path $PSScriptRoot 'android-build.mjs'
& node $script @args
exit $LASTEXITCODE
