#!/usr/bin/env node
// 由 android-build-manifest.json 生成 GitHub Release 说明（Markdown）。
// 用法：node 安卓移植/ci/release-notes.mjs <android-build-manifest.json> [apkDir] [out.md]
// 未指定 out.md 时输出到 stdout。环境变量 GITHUB_REPOSITORY / GITHUB_SERVER_URL / GITHUB_REF_NAME 可选。
import fs from 'node:fs'
import path from 'node:path'

const [manifestArg, apkDirArg, outArg] = process.argv.slice(2)
if (!manifestArg || manifestArg === '--help' || manifestArg === '-h') {
  console.log('用法: node 安卓移植/ci/release-notes.mjs <android-build-manifest.json> [apkDir] [out.md]')
  process.exit(manifestArg ? 0 : 2)
}

const m = JSON.parse(fs.readFileSync(path.resolve(manifestArg), 'utf8'))
const tag = process.env.GITHUB_REF_NAME || `v${m.version?.versionName ?? '?'}`
const repo = process.env.GITHUB_REPOSITORY || 'yelinlinzlc/Pagekin-Android'
const server = (process.env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/+$/u, '')
const sourceUrl = `${server}/${repo}/tree/${tag}`
const art = m.artifact ?? {}
const signing = m.signing ?? {}
const cert = signing.certificate ?? {}
const inputs = m.inputs ?? {}
const badging = m.checks?.badging ?? {}
const zipalign = m.checks?.zipalign ?? null

const apkFile = art.fileName ?? `pagekin-android-arm64-${m.version?.versionName ?? '?'}.apk`
let shaFromFile = null
if (apkDirArg) {
  const shaFile = path.join(path.resolve(apkDirArg), `${apkFile}.sha256`)
  try {
    shaFromFile = fs.readFileSync(shaFile, 'utf8').trim().split(/\s+/u)[0]
  } catch {
    /* ignore */
  }
}
const sha256 = shaFromFile || art.sha256 || ''
const sizeMiB = art.sizeMiB ?? (art.sizeBytes ? Number((art.sizeBytes / 1048576).toFixed(2)) : null)
const signingLabel =
  signing.mode === 'release-keystore'
    ? `正式 release keystore（${cert.signerDn ?? '证书 DN 未记录'}）`
    : `debug 签名回退（${signing.mode ?? 'unknown'}）—— 禁止用于正式分发`
const legacyLabel = inputs.legacyNativePackaging ? 'legacy native packaging（.so deflate 压缩，extractNativeLibs=true）' : '现代 native packaging（未压缩 .so）'
const publishable = signing.publishable === true

const lines = [
  ...(publishable ? [] : ['> **警告**：本构建的 `signing.publishable` 不为 `true`，仅用于测试/内部检查，禁止对外分发。', '']),
  `## 书童 Pagekin Android ${tag}`,
  '',
  `- **版本**: versionName \`${m.version?.versionName ?? '?'}\` / versionCode \`${m.version?.versionCode ?? '?'}\` / applicationId \`${m.version?.applicationId ?? '?'}\``,
  `- **渠道**: \`${inputs.channel ?? '?'}\`${inputs.channel === 'play' ? '（商店管理更新，无 REQUEST_INSTALL_PACKAGES）' : '（GitHub 直装，声明 REQUEST_INSTALL_PACKAGES）'}`,
  `- **ABI / 打包**: \`${inputs.abi ?? '?'}\`；${legacyLabel}`,
  `- **构建 / 签名**: ${m.inputs?.buildType ?? 'release'}（R8 + shrinkResources）；${signingLabel}`,
  `- **签名证书 SHA-256**: \`${cert.signerSha256 ?? '未记录'}\``,
  `- **文件**: \`${apkFile}\` · ${art.sizeBytes ?? '?'} B（${sizeMiB ?? '?'} MiB）`,
  `- **SHA-256**: \`${sha256}\`（同目录 \`${apkFile}.sha256\`，\`sha256sum -c\` 格式）`,
  `- **校验**: zipalign \`-c -P 16\` ${zipalign?.status ?? 'n/a'}；apksigner ${m.checks?.apksigner?.status ?? 'n/a'}（v2=${m.checks?.apksigner?.schemes?.v2 ?? '?'}）；native-code=[${(badging.nativeCode ?? []).join(', ')}]；权限 ${Array.isArray(badging.permissions) ? badging.permissions.length : '?'} 项`,
  '',
  '### 安装',
  '',
  '```bash',
  `# 校验下载文件（需同时下载 ${apkFile} 与 ${apkFile}.sha256）`,
  `sha256sum -c ${apkFile}.sha256`,
  '',
  `# 真机 / 模拟器安装（ADB 流式安装失败时可改用 push + pm install）`,
  `adb install -r ${apkFile}`,
  `adb push ${apkFile} /data/local/tmp/pagekin-release.apk && adb shell pm install -r /data/local/tmp/pagekin-release.apk`,
  '```',
  '',
  '**更新方式**：github 渠道可在 设置 → 关于 → 检查更新 中检查并下载更新：应用强制校验 SHA-256（缺少 `sha256`/`.sha256` 资产时 fail-closed 拒绝下载，安装前再校验包名与签名一致）后调起系统安装器，首次需允许「安装未知应用」；也可从本 Release 页面同时下载 APK 与 `.sha256`，先执行 `sha256sum -c` 校验通过后再手动安装。Play 渠道由应用商店托管更新（忽略调用方渠道参数，不下载、不调起安装器）。',
  '',
  '### 许可、隐私与源码',
  '',
  '- 本安卓衍生版遵循 **GPL-3.0-only**（完整许可文本见仓库根 `LICENSE` 与 APK 内 `assets/public/LICENSE`）；对应源码：' + sourceUrl,
  '- 本版本为上游书童 Pagekin 的 Android 平台适配衍生版（非上游官方发布），修改内容与构建方式见对应 tag 的 `安卓移植/` 目录。',
  '- 第三方组件与完整许可文本随 APK 分发：`assets/public/NOTICES.md`、`assets/public/licenses/`、`assets/public/fonts-mobile/licenses/`（仓库原件位于 `安卓移植/release-docs/`）；覆盖内嵌 Node.js 24.5 / libnode（nodejs-mobile v24.5.0-capawesome.1）、Capacitor 9、@capawesome/capacitor-nodejs 0.4.0、yauzl 2.10.0、WebView 前端依赖、SIL OFL 1.1 字体与 AndroidX（Apache-2.0）等。',
  '- 对应源码获取方式与修改声明见 APK 内 `assets/public/SOURCE_OFFER.md`（仓库 `安卓移植/release-docs/SOURCE_OFFER.md`）。',
  '- 隐私政策草案见仓库 `安卓移植/release-docs/PRIVACY.md`（随 APK 打包为 `assets/public/PRIVACY.md`）；数据处理方式与权限用途以该文件为准。',
  '',
  '### 已知限制',
  '',
  '- 现代打包（未压缩 .so）arm64 release 约 128 MiB，超过 120 MB 预算；默认发布资产采用 legacy 压缩打包（约 48 MiB）。',
  '- 若 `签名` 显示 debug 回退，此构建仅用于测试，不可对外分发。',
  '- 应用内更新已接入关于页（仅 github 渠道；Play 渠道由应用商店托管，不提供应用内下载安装）。',
  '',
]

const text = `${lines.join('\n')}\n`
if (outArg) {
  fs.mkdirSync(path.dirname(path.resolve(outArg)), { recursive: true })
  fs.writeFileSync(path.resolve(outArg), text, 'utf8')
} else {
  process.stdout.write(text)
}
