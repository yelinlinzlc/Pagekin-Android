#!/usr/bin/env node
// 安卓构建 / 产物校验脚本（P4-7）：
//   可选 `cap sync android` → gradlew assembleDebug|assembleRelease
//   （-PpagekinChannel / -PpagekinAbi / -PpagekinLegacyNativePackaging / 签名环境变量）
//   → 复制 APK 到 ci/out/（带版本/渠道/ABI 文件名）+ 写 .sha256
//   → zipalign -c -P 16 / apksigner verify / aapt2 dump badging 检查
//   → 写汇总 manifest（ci/out/android-build-manifest.json + manifests/<name>.json）。
//   → release 构建若 publishable=false（debug 回退签名、缺校验工具、占位版本号 1.0/1、校验错误等），
//     产物改名并移动到 ci/out/unpublished/<assetBase>.UNPUBLISHED.apk（连同 .sha256），避免被误当 Release 资产上传。
//
// 用法：node 安卓移植/ci/android-build.mjs [选项]
//   --channel github|play             更新渠道（默认 github）
//   --abi arm64-v8a|x86_64|all|a,b    目标 ABI（默认 arm64-v8a；all = 不传 -PpagekinAbi，沿用 Capacitor 默认三 ABI）
//   --legacy-packaging                -PpagekinLegacyNativePackaging=true（.so deflate 压缩，extractNativeLibs=true）
//   --release | --debug               构建类型（默认 release）
//   --sign                            要求环境变量 PAGEKIN_KEYSTORE_FILE / PAGEKIN_KEYSTORE_PASSWORD /
//                                     PAGEKIN_KEY_ALIAS / PAGEKIN_KEY_PASSWORD 四项齐全并校验产物证书非 debug；
//                                     未传 --sign 且四项均未提供时按 Gradle 规则回退 debug 签名（manifest 标注 debug-fallback）
//   --sync                            构建前执行 `npx cap sync android`（默认跳过；CI 传此参数）
//   --release-asset                   GitHub Release 资产命名：pagekin-android-arm64-<versionName>.apk（仅 release+github+arm64-v8a）
//   --asset-name <file.apk>           自定义输出文件名（仅 basename）
//   --out <dir>                       输出目录（默认 安卓移植/ci/out）
//   --no-zipalign                     跳过 zipalign 检查
//   --dry-run                         只打印计划执行的命令与检测结果，不构建、不写文件
//   --help, -h                        显示帮助
//
// 退出码：0 = 成功；1 = 构建/校验失败；2 = 参数/环境错误。
// 注意：不修改 app/ 源码；不写 app/build-output/；构建中间产物由 Gradle 写到 app/android/app/build/。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  isWindows,
  repoRoot,
  portRoot,
  outDir as defaultOutDir,
  ensureDir,
  writeJson,
  readJson,
  relRepo,
  runCommand,
  resolveNodeCli,
  sha256File,
  formatDuration,
  nowIso,
  stripAnsi,
} from './lib/common.mjs'

const APP_DIR = path.join(portRoot, 'app')
const ANDROID_DIR = path.join(APP_DIR, 'android')
const BUILD_GRADLE = path.join(ANDROID_DIR, 'app', 'build.gradle')
const ALLOWED_CHANNELS = ['github', 'play']
const ALLOWED_ABIS = ['arm64-v8a', 'armeabi-v7a', 'x86_64']
const SIGN_KEYS = ['PAGEKIN_KEYSTORE_FILE', 'PAGEKIN_KEYSTORE_PASSWORD', 'PAGEKIN_KEY_ALIAS', 'PAGEKIN_KEY_PASSWORD']

const HELP = `用法: node 安卓移植/ci/android-build.mjs [选项]

选项:
  --channel <github|play>        更新渠道（默认 github；play 会移除 REQUEST_INSTALL_PACKAGES）
  --abi <arm64-v8a|x86_64|all>   目标 ABI（默认 arm64-v8a；all 不传 -PpagekinAbi，使用 Capacitor 默认 ABI 集合）
  --legacy-packaging             使用 legacy native 打包（.so 压缩；arm64 release 约 50MB，现代打包约 134MB）
  --release                      构建 release（默认，R8 + shrinkResources）
  --debug                        构建 debug
  --sign                         读取 PAGEKIN_KEYSTORE_* 四项环境变量签名（缺失/不完整明确报错；仅 --release）
  --sync                         构建前执行 npx cap sync android
  --release-asset                按 pagekin-android-arm64-<versionName>.apk 命名（仅 --release --channel github --abi arm64-v8a；与 --asset-name 互斥）
  --asset-name <file.apk>        自定义输出 APK 文件名（非 release+github+arm64 构建不得使用 *android*arm64*.apk 这类 Release 资产名）
  --out <dir>                    输出目录（默认 安卓移植/ci/out）
  --no-zipalign                  跳过 zipalign -c -P 16 检查（会导致 release 产物 publishable=false 并被隔离）
  --dry-run                      只打印计划与检测结果，不执行构建、不写文件
  --help, -h                     显示帮助

签名环境变量（四个全有 → 正式签名；四个全无 → release 回退 debug 签名并标注；部分提供 → 报错）:
  PAGEKIN_KEYSTORE_FILE  PAGEKIN_KEYSTORE_PASSWORD  PAGEKIN_KEY_ALIAS  PAGEKIN_KEY_PASSWORD

可发布判定（publishable=true 需同时满足，否则 release 产物隔离到 out/unpublished/*.UNPUBLISHED.apk）:
  release 构建 + signing.mode=release-keystore + apksigner 校验通过且证书非 Android Debug
  + zipalign 通过 + aapt2 badging 通过且非 debuggable + 无校验错误
  + versionName/versionCode 不是占位值 1.0/1（请先按 RELEASE_CHECKLIST §1 更新版本号）

退出码: 0 = 成功；1 = 构建/校验失败；2 = 参数/环境错误。`

function fail(message) {
  console.error(`[android-build] ${message}`)
  process.exit(2)
}

function parseCli(argv) {
  const opts = {
    channel: 'github',
    abi: 'arm64-v8a',
    legacyPackaging: false,
    release: true,
    debug: false,
    sign: false,
    sync: false,
    releaseAsset: false,
    assetName: null,
    out: defaultOutDir,
    noZipalign: false,
    dryRun: false,
    help: false,
  }
  const takesValue = new Set(['channel', 'abi', 'asset-name', 'out'])
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      opts.help = true
      continue
    }
    if (!arg.startsWith('--')) fail(`意外的位置参数: ${arg}`)
    const eq = arg.indexOf('=')
    const name = eq >= 0 ? arg.slice(0, eq) : arg
    const inline = eq >= 0 ? arg.slice(eq + 1) : null
    const readValue = () => {
      if (inline !== null) {
        if (inline === '') fail(`${name} 需要非空值`)
        return inline
      }
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) fail(`${name} 需要值`)
      return v
    }
    switch (name) {
      case '--channel':
        opts.channel = readValue().trim().toLowerCase()
        break
      case '--abi':
        opts.abi = readValue().trim().toLowerCase()
        break
      case '--legacy-packaging':
        opts.legacyPackaging = true
        break
      case '--release':
        opts.release = true
        opts.debug = false
        break
      case '--debug':
        opts.debug = true
        opts.release = false
        break
      case '--sign':
        opts.sign = true
        break
      case '--sync':
        opts.sync = true
        break
      case '--release-asset':
        opts.releaseAsset = true
        break
      case '--asset-name':
        opts.assetName = readValue()
        break
      case '--out':
        opts.out = path.resolve(process.cwd(), readValue())
        break
      case '--no-zipalign':
        opts.noZipalign = true
        break
      case '--dry-run':
        opts.dryRun = true
        break
      default:
        fail(`未知选项: ${name}（--help 查看用法）`)
    }
  }
  return opts
}

function normalizeAbi(raw) {
  if (raw === 'all') return { abi: 'all', abiSlug: 'all', gradleAbi: '' }
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean)
  if (!parts.length) fail('--abi 不能为空')
  const bad = parts.filter((p) => !ALLOWED_ABIS.includes(p))
  if (bad.length) fail(`不支持的 ABI: ${bad.join(', ')}（可选: arm64-v8a, x86_64, armeabi-v7a, all）`)
  const unique = [...new Set(parts)]
  const abi = unique.join(',')
  let abiSlug
  if (unique.length === 1) {
    abiSlug = unique[0] === 'arm64-v8a' ? 'arm64' : unique[0]
  } else {
    abiSlug = unique.map((a) => (a === 'arm64-v8a' ? 'arm64' : a)).join('+')
  }
  return { abi, abiSlug, gradleAbi: abi }
}

function readVersionInfo() {
  let text = ''
  try {
    text = fs.readFileSync(BUILD_GRADLE, 'utf8')
  } catch (error) {
    fail(`无法读取 ${relRepo(BUILD_GRADLE)}: ${error.message}`)
  }
  const pick = (re) => {
    const m = text.match(re)
    return m ? m[1] : null
  }
  const versionName = pick(/versionName\s+["']([^"']+)["']/u)
  const versionCodeRaw = pick(/versionCode\s+(\d+)/u)
  const applicationId = pick(/applicationId\s+["']([^"']+)["']/u)
  const namespace = pick(/namespace\s*=\s*["']([^"']+)["']/u)
  if (!versionName || !/^[0-9A-Za-z][0-9A-Za-z._+-]*$/u.test(versionName) || versionName.includes('..')) {
    fail(`build.gradle 的 versionName 缺失或含不安全字符（仅允许字母/数字/._+-，且不能含 ..）: ${versionName ?? '(missing)'}`)
  }
  if (versionCodeRaw === null || !Number.isSafeInteger(Number(versionCodeRaw)) || Number(versionCodeRaw) <= 0) {
    fail(`build.gradle 的 versionCode 缺失或不是正整数: ${versionCodeRaw ?? '(missing)'}`)
  }
  const versionCode = Number(versionCodeRaw)
  return {
    applicationId,
    namespace,
    versionName,
    versionCode,
    // P4-11 M-10：build.gradle 仍为占位 1.0/1 时不允许标记可发布（避免误发 v1.0 tag）
    isPlaceholder: versionName === '1.0' && versionCode === 1,
  }
}

function inspectSigning(env, { release, sign }) {
  const present = []
  const missing = []
  const values = {}
  for (const key of SIGN_KEYS) {
    const value = (env[key] ?? '').trim()
    values[key] = value
    if (value) present.push(key)
    else missing.push(key)
  }
  if (present.length > 0 && present.length < SIGN_KEYS.length) {
    return {
      error: `签名环境变量不完整：已提供 ${present.join(', ')}，缺少 ${missing.join(', ')}。请补齐全部四项，或全部清空让 release 按 Gradle 规则回退 debug 签名。`,
    }
  }
  const all = present.length === SIGN_KEYS.length
  if (sign) {
    if (!release) return { error: '--sign 只能与 --release 一起使用（debug 变体固定由 Gradle 使用 debug 签名）' }
    if (!all) return { error: `--sign 需要四个签名环境变量全部提供，缺少: ${missing.join(', ')}` }
    const keystoreFile = values.PAGEKIN_KEYSTORE_FILE
    if (!fs.existsSync(keystoreFile)) return { error: `PAGEKIN_KEYSTORE_FILE 指向的文件不存在: ${keystoreFile}` }
  }
  let mode
  if (!release) mode = 'debug-build'
  else if (all) mode = 'release-keystore'
  else mode = 'debug-fallback'
  return { mode, envProvided: present, missing, allProvided: all, usesReleaseKeystore: all && release }
}

function listDirs(dir) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
  } catch {
    return []
  }
}

function findJavaHome(env) {
  const hasJava = (dir) => Boolean(dir) && fs.existsSync(path.join(dir, 'bin', isWindows ? 'java.exe' : 'java'))
  if (hasJava(env.JAVA_HOME)) return env.JAVA_HOME
  const candidates = []
  if (isWindows) {
    candidates.push('D:/Tools/jdk21')
    for (const base of [
      'D:/Tools',
      'D:/Software',
      'C:/Program Files/Eclipse Adoptium',
      'C:/Program Files/Java',
      'C:/Program Files/Microsoft',
      'C:/Program Files/Zulu',
      'C:/Program Files/Android/Android Studio',
    ]) {
      for (const name of listDirs(base)) {
        if (base.endsWith('Android Studio')) candidates.push(path.join(base, name))
        else if (/jdk[-_ ]?21|jdk21|21\./iu.test(name)) candidates.push(path.join(base, name))
      }
    }
    for (const base of ['C:/Program Files', 'D:/Tools']) {
      for (const name of listDirs(base)) {
        if (/jdk[-_ ]?21|temurin-21/iu.test(name)) candidates.push(path.join(base, name))
      }
    }
  } else {
    for (const base of ['/usr/lib/jvm', '/opt/java', '/opt/hostedtoolcache/Java_Temurin_HotSpot']) {
      for (const name of listDirs(base)) candidates.push(path.join(base, name))
    }
  }
  const score = (p) => (/21/u.test(p) ? 2 : 0) + (/jdk/u.test(p) ? 1 : 0)
  return [...new Set(candidates)].sort((a, b) => score(b) - score(a)).find(hasJava) ?? null
}

function findAndroidHome(env) {
  const candidates = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    'D:/android-sdk',
    path.join(process.env.HOME ?? '', 'Android', 'Sdk'),
    '/usr/local/lib/android/sdk',
  ]
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c
  }
  return null
}

function compareVersions(a, b) {
  const pa = a.split(/[.\-+]/u).map((n) => Number.parseInt(n, 10) || 0)
  const pb = b.split(/[.\-+]/u).map((n) => Number.parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

function findBuildTool(sdkHome, name) {
  if (!sdkHome) return null
  const root = path.join(sdkHome, 'build-tools')
  const versions = listDirs(root).sort(compareVersions).reverse()
  for (const version of versions) {
    const fileName = isWindows ? `${name}.${name === 'apksigner' ? 'bat' : 'exe'}` : name
    const toolPath = path.join(root, version, fileName)
    if (fs.existsSync(toolPath)) {
      return { path: toolPath, version, shell: isWindows && fileName.toLowerCase().endsWith('.bat') }
    }
  }
  return null
}

function javaVersionLine(javaHome, env) {
  if (!javaHome) return null
  const bin = path.join(javaHome, 'bin', isWindows ? 'java.exe' : 'java')
  try {
    const res = spawnSync(bin, ['-version'], { encoding: 'utf8', env, windowsHide: true, timeout: 15000 })
    const text = stripAnsi(`${res.stdout ?? ''}\n${res.stderr ?? ''}`).trim()
    return text.split(/\r?\n/u)[0] || null
  } catch {
    return null
  }
}

function gitInfo() {
  try {
    const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repoRoot, encoding: 'utf8', windowsHide: true })
    if (head.status !== 0) return null
    const ref = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoRoot, encoding: 'utf8', windowsHide: true })
    return { commit: head.stdout.trim(), ref: ref.status === 0 ? ref.stdout.trim() : null }
  } catch {
    return null
  }
}

function parseApksigner(text) {
  const clean = stripAnsi(text)
  const scheme = (n) => {
    const m = clean.match(new RegExp(`Verified using v${n} scheme[^:]*:\\s*(true|false)`, 'iu'))
    return m ? m[1].toLowerCase() === 'true' : null
  }
  // apksigner 输出两种格式：旧版 `Signer #1 certificate DN: ...`，新版 `V2 Signer: certificate DN: ...`
  const dn =
    clean.match(/^(?:Signer #1|V\d(?:\.\d)? Signer):\s*certificate DN:\s*(.+)$/mu)?.[1]?.trim() ??
    clean.match(/certificate DN:\s*(.+)$/mu)?.[1]?.trim() ??
    null
  const digest =
    clean.match(/^(?:Signer #1|V\d(?:\.\d)? Signer):\s*certificate SHA-256 digest:\s*([0-9a-f]+)/imu)?.[1]?.toLowerCase() ??
    clean.match(/certificate SHA-256 digest:\s*([0-9a-f]+)/imu)?.[1]?.toLowerCase() ??
    null
  return {
    schemes: { v1: scheme(1), v2: scheme(2), v3: scheme(3) },
    signerDn: dn,
    signerSha256: digest,
    isDebugCertificate: dn ? /Android Debug/iu.test(dn) : null,
  }
}

function parseBadging(text) {
  const clean = stripAnsi(text)
  const pkgLine = clean.match(/^package:\s+(.+)$/mu)?.[1] ?? ''
  const attr = (name) => pkgLine.match(new RegExp(`${name}='([^']*)'`, 'u'))?.[1] ?? null
  const nativeLine = clean.match(/^native-code:\s*(.+)$/mu)?.[1] ?? ''
  const nativeCode = [...nativeLine.matchAll(/'([^']+)'/gu)].map((m) => m[1])
  const permissions = [...clean.matchAll(/^uses-permission:\s+name='([^']+)'/gmu)].map((m) => m[1])
  const sdkVersion = clean.match(/^(?:minSdkVersion|sdkVersion):'([^']+)'/mu)?.[1] ?? null
  const targetSdkVersion = clean.match(/^targetSdkVersion:'([^']+)'/mu)?.[1] ?? null
  return {
    packageName: attr('name'),
    versionCode: attr('versionCode'),
    versionName: attr('versionName'),
    compileSdkVersion: attr('compileSdkVersion'),
    sdkVersion,
    targetSdkVersion,
    nativeCode,
    permissions,
    hasRequestInstallPackages: permissions.includes('android.permission.REQUEST_INSTALL_PACKAGES'),
    debuggable: /^application-debuggable\b/mu.test(clean),
  }
}

// release 构建不可发布时：把产物移到 out/unpublished/ 并加 .UNPUBLISHED 后缀，避免被误当 Release 资产上传。
function isolateUnpublishedRelease({ outRoot, outApk, sha256File_, assetBase, assetName, sha256, summary, warnings }) {
  const unpublishedDir = path.join(outRoot, 'unpublished')
  ensureDir(unpublishedDir)
  const newName = `${assetBase}.UNPUBLISHED.apk`
  const newApk = path.join(unpublishedDir, newName)
  const newShaFile = path.join(unpublishedDir, `${newName}.sha256`)
  for (const p of [newApk, newShaFile]) {
    try {
      fs.rmSync(p, { force: true })
    } catch {
      /* ignore */
    }
  }
  const originalPath = relRepo(outApk)
  fs.renameSync(outApk, newApk)
  try {
    fs.renameSync(sha256File_, newShaFile)
  } catch {
    /* 旧 .sha256 不在时下面重写 */
  }
  fs.writeFileSync(newShaFile, `${sha256}  ${newName}\n`, 'utf8')
  const reasons = summary.signing.publishableReasons ?? []
  const reasonText = reasons.length ? reasons.join('；') : 'publishable=false'
  summary.artifact = {
    ...summary.artifact,
    fileName: newName,
    originalFileName: assetName,
    path: relRepo(newApk),
    absolutePath: newApk,
    sha256File: relRepo(newShaFile),
    originalPath,
    isolated: true,
    unpublished: true,
    isolationReason: reasonText,
  }
  warnings.push(`release 产物不可发布（${reasonText}）：已隔离到 ${relRepo(newApk)}（原文件名 ${assetName} 不再位于 out 根目录，禁止上传为 Release 资产）。`)
  console.log(`[android-build] 不可发布 release 产物已隔离 -> ${newApk}`)
}

async function main() {
  const opts = parseCli(process.argv.slice(2))
  if (opts.help) {
    console.log(HELP)
    return
  }
  const channel = opts.channel
  if (!ALLOWED_CHANNELS.includes(channel)) fail(`--channel 只能是 github 或 play（收到: ${channel}）`)
  const abiInfo = normalizeAbi(opts.abi)
  const buildType = opts.release ? 'release' : 'debug'
  const version = readVersionInfo()
  const signing = inspectSigning(process.env, { release: opts.release, sign: opts.sign })
  if (signing.error) fail(signing.error)
  if (opts.releaseAsset && !(opts.release && channel === 'github' && abiInfo.abi === 'arm64-v8a')) {
    fail('--release-asset 仅适用于 --release --channel github --abi arm64-v8a')
  }
  if (opts.releaseAsset && opts.assetName !== null) {
    fail('--release-asset 与 --asset-name 不能同时使用')
  }
  if (opts.assetName !== null) {
    const base = path.basename(opts.assetName)
    if (base !== opts.assetName || base.includes('..') || /[\\/]/u.test(opts.assetName) || !/\.apk$/iu.test(base)) {
      fail(`--asset-name 必须是纯文件名且以 .apk 结尾（收到: ${opts.assetName}）`)
    }
    // 应用内更新器按 *android*arm64*.apk 匹配 Release 资产：非正式 release+github+arm64 构建禁止占用这类文件名
    if (/android.*arm64.*\.apk$/iu.test(base) && !(opts.release && channel === 'github' && abiInfo.abi === 'arm64-v8a')) {
      fail(`--asset-name 不能使用 Release 资产模式名（*android*arm64*.apk），除非是 --release --channel github --abi arm64-v8a（收到: ${opts.assetName}）`)
    }
  }

  const assetName =
    opts.assetName ??
    (opts.releaseAsset
      ? `pagekin-android-arm64-${version.versionName}.apk`
      : `pagekin-android-${abiInfo.abiSlug}-${channel}-${version.versionName}-${buildType}${opts.legacyPackaging ? '-legacy' : ''}.apk`)
  const assetBase = assetName.replace(/\.apk$/iu, '')

  const outRoot = opts.out ?? defaultOutDir
  const logsRoot = path.join(outRoot, 'logs')
  const gradleTask = buildType === 'release' ? 'assembleRelease' : 'assembleDebug'
  const gradleArgs = [gradleTask, `-PpagekinChannel=${channel}`, '--console=plain']
  if (abiInfo.gradleAbi) gradleArgs.push(`-PpagekinAbi=${abiInfo.gradleAbi}`)
  if (opts.legacyPackaging) gradleArgs.push('-PpagekinLegacyNativePackaging=true')

  const javaHome = findJavaHome(process.env)
  const sdkHome = findAndroidHome(process.env)
  const buildEnv = { ...process.env }
  if (javaHome) {
    buildEnv.JAVA_HOME = javaHome
    const pathKey = Object.keys(buildEnv).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
    const newPath = `${path.join(javaHome, 'bin')}${path.delimiter}${buildEnv[pathKey] ?? ''}`
    buildEnv[pathKey] = newPath
    if (isWindows) buildEnv.PATH = newPath
  }
  if (sdkHome) {
    buildEnv.ANDROID_HOME = sdkHome
    buildEnv.ANDROID_SDK_ROOT = sdkHome
  }
  const buildTools = {
    zipalign: opts.noZipalign ? null : findBuildTool(sdkHome, 'zipalign'),
    apksigner: findBuildTool(sdkHome, 'apksigner'),
    aapt2: findBuildTool(sdkHome, 'aapt2'),
  }
  const gradleCmd = isWindows
    ? { command: path.join(ANDROID_DIR, 'gradlew.bat'), args: gradleArgs, shell: true }
    : { command: 'sh', args: [path.join(ANDROID_DIR, 'gradlew'), ...gradleArgs], shell: false }
  const npx = resolveNodeCli('npx')
  const syncCmd = { command: npx.command, args: [...npx.baseArgs, 'cap', 'sync', 'android'], shell: npx.shell }

  if (opts.dryRun) {
    console.log('[android-build] dry-run（不执行构建、不写文件）')
    console.log(JSON.stringify({ channel, abi: abiInfo, buildType, legacyPackaging: opts.legacyPackaging, sign: opts.sign, sync: opts.sync, releaseAsset: opts.releaseAsset, assetName, version, signing: { mode: signing.mode, envProvided: signing.envProvided }, willIsolateUnpublishedRelease: opts.release && (signing.mode !== 'release-keystore' || version.isPlaceholder === true), gradleTask, gradleArgs, javaHome, sdkHome, buildTools: { zipalign: buildTools.zipalign?.version ?? null, apksigner: buildTools.apksigner?.version ?? null, aapt2: buildTools.aapt2?.version ?? null }, outDir: outRoot }, null, 2))
    return
  }

  ensureDir(outRoot)
  ensureDir(logsRoot)
  ensureDir(path.join(outRoot, 'manifests'))

  const startedAt = nowIso()
  const t0 = Date.now()
  const warnings = []
  const errors = []
  const steps = []
  const logs = { gradle: null, capSync: null, zipalign: null, apksigner: null, badging: null }

  const summary = {
    schemaVersion: 1,
    kind: 'android-build',
    status: 'running',
    startedAt,
    finishedAt: null,
    durationMs: null,
    generatedAt: null,
    git: gitInfo(),
    inputs: {
      channel,
      abi: abiInfo.abi,
      abiSlug: abiInfo.abiSlug,
      gradleAbiArg: abiInfo.gradleAbi || null,
      legacyNativePackaging: opts.legacyPackaging,
      buildType,
      release: opts.release,
      signRequested: opts.sign,
      sync: opts.sync,
      releaseAsset: opts.releaseAsset,
      assetName,
    },
    version,
    toolchain: {
      node: process.version,
      javaHome,
      javaVersion: javaVersionLine(javaHome, buildEnv),
      androidHome: sdkHome,
      buildToolsVersion: buildTools.zipalign?.version ?? buildTools.apksigner?.version ?? buildTools.aapt2?.version ?? null,
      gradleTask,
      gradleArgs,
      capSyncCommand: opts.sync ? `${syncCmd.command} ${syncCmd.args.join(' ')}` : null,
    },
    signing: {
      mode: signing.mode,
      signRequested: opts.sign,
      envProvided: signing.envProvided,
      usesReleaseKeystore: signing.usesReleaseKeystore,
      certificate: null,
      isDebugCertificate: null,
      publishable: false,
      publishableReasons: [],
      warning: null,
    },
    artifact: null,
    checks: {},
    warnings,
    errors,
    logs,
    steps,
  }

  if (signing.mode === 'debug-fallback') {
    summary.signing.warning = 'release 构建未提供 PAGEKIN_KEYSTORE_*，按 Gradle 规则回退 debug 签名；仅可用于本地/测试，禁止用于正式发布。'
    warnings.push(summary.signing.warning)
  }
  if (!javaHome) warnings.push('未检测到 JDK 21（JAVA_HOME 未设置），依赖 PATH 上的 java。')
  if (!sdkHome) warnings.push('未检测到 Android SDK（ANDROID_HOME/ANDROID_SDK_ROOT 未设置）。')

  const finalize = (extraError = null) => {
    if (extraError) errors.push(extraError)
    summary.status = errors.length ? 'failed' : 'passed'
    summary.finishedAt = nowIso()
    summary.durationMs = Date.now() - t0
    summary.generatedAt = nowIso()
    const manifestPath = path.join(outRoot, 'android-build-manifest.json')
    writeJson(manifestPath, summary)
    writeJson(path.join(outRoot, 'manifests', `${assetBase}.json`), summary)
    console.log(`\n[android-build] 结果: ${summary.status}  用时 ${formatDuration(summary.durationMs)}`)
    if (summary.artifact) console.log(`[android-build] APK: ${summary.artifact.path} (${summary.artifact.sizeBytes} B, sha256=${summary.artifact.sha256})`)
    if (summary.signing.certificate) console.log(`[android-build] 签名: mode=${summary.signing.mode}, DN=${summary.signing.certificate.signerDn ?? 'n/a'}, debugCert=${summary.signing.isDebugCertificate}`)
    for (const w of warnings) console.log(`[android-build] WARN: ${w}`)
    for (const e of errors) console.error(`[android-build] ERROR: ${e}`)
    console.log(`[android-build] manifest -> ${manifestPath}`)
    if (summary.status !== 'passed') process.exit(1)
  }

  console.log(`[android-build] channel=${channel} abi=${abiInfo.abi} type=${buildType} legacy=${opts.legacyPackaging} sign=${signing.mode} sync=${opts.sync}`)
  console.log(`[android-build] versionName=${version.versionName} versionCode=${version.versionCode} applicationId=${version.applicationId} asset=${assetName}`)
  console.log(`[android-build] javaHome=${javaHome ?? '(PATH)'} androidHome=${sdkHome ?? '(unset)'}`)

  // 1) 可选 cap sync
  if (opts.sync) {
    const logFile = path.join(logsRoot, `${assetBase}.cap-sync.log`)
    logs.capSync = relRepo(logFile)
    const cmdText = `${syncCmd.command} ${syncCmd.args.join(' ')}`
    console.log(`\n[android-build] cap sync: ${cmdText}`)
    const res = await runCommand({ ...syncCmd, cwd: APP_DIR, env: buildEnv, logFile, echo: true })
    steps.push({ name: 'cap-sync', command: cmdText, exitCode: res.exitCode, durationMs: res.durationMs, log: relRepo(logFile) })
    if (res.exitCode !== 0) {
      finalize(`cap sync android 失败（exit ${res.exitCode}），日志: ${relRepo(logFile)}`)
      return
    }
  }

  // 2) Gradle 构建
  const gradleLog = path.join(logsRoot, `${assetBase}.gradle.log`)
  logs.gradle = relRepo(gradleLog)
  const gradleCmdText = `${isWindows ? 'gradlew.bat' : './gradlew'} ${gradleArgs.join(' ')}`
  console.log(`\n[android-build] gradle: ${gradleCmdText}`)
  const gradleRes = await runCommand({
    ...gradleCmd,
    cwd: ANDROID_DIR,
    env: buildEnv,
    logFile: gradleLog,
    echo: true,
  })
  steps.push({ name: 'gradle', command: gradleCmdText, exitCode: gradleRes.exitCode, durationMs: gradleRes.durationMs, log: relRepo(gradleLog) })
  const gradleOut = stripAnsi(`${gradleRes.stdout}\n${gradleRes.stderr}`)
  summary.gradleMarkers = [...gradleOut.matchAll(/^\[pagekin\].*$/gmu)].map((m) => m[0].trim())
  if (gradleRes.exitCode !== 0) {
    finalize(`Gradle ${gradleTask} 失败（exit ${gradleRes.exitCode}），日志: ${relRepo(gradleLog)}`)
    return
  }

  // 3) 收集 APK 并复制到 ci/out
  const sourceApk = path.join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', buildType, `app-${buildType}.apk`)
  if (!fs.existsSync(sourceApk)) {
    finalize(`Gradle 构建成功但未找到 APK: ${relRepo(sourceApk)}`)
    return
  }
  const outApk = path.join(outRoot, assetName)
  fs.copyFileSync(sourceApk, outApk)
  const sha256 = sha256File(outApk)
  const sizeBytes = fs.statSync(outApk).size
  const sha256File_ = path.join(outRoot, `${assetName}.sha256`)
  fs.writeFileSync(sha256File_, `${sha256}  ${assetName}\n`, 'utf8')
  summary.artifact = {
    fileName: assetName,
    path: relRepo(outApk),
    absolutePath: outApk,
    sha256File: relRepo(sha256File_),
    sha256: sha256,
    sizeBytes,
    sizeMiB: Number((sizeBytes / (1024 * 1024)).toFixed(2)),
    sourceApk: relRepo(sourceApk),
    outputMetadata: readJson(path.join(path.dirname(sourceApk), 'output-metadata.json')),
  }
  console.log(`[android-build] 已复制 APK -> ${outApk} (${sizeBytes} B, ${(sizeBytes / 1048576).toFixed(2)} MiB)`)

  // 4) zipalign -c -P 16
  if (!opts.noZipalign) {
    if (!buildTools.zipalign) {
      warnings.push('未找到 Android SDK build-tools 的 zipalign，跳过 16 KB 页对齐检查。')
      summary.checks.zipalign = { available: false, status: 'skipped' }
    } else {
      const logFile = path.join(logsRoot, `${assetBase}.zipalign.log`)
      logs.zipalign = relRepo(logFile)
      const zargs = ['-c', '-P', '16', '-v', '4', outApk]
      const res = await runCommand({ command: buildTools.zipalign.path, args: zargs, cwd: repoRoot, env: buildEnv, logFile, echo: false })
      const pass = res.exitCode === 0 && /Verification successful/iu.test(res.stdout)
      summary.checks.zipalign = {
        available: true,
        status: pass ? 'passed' : 'failed',
        tool: `build-tools/${buildTools.zipalign.version}/zipalign`,
        toolPath: buildTools.zipalign.path,
        buildToolsVersion: buildTools.zipalign.version,
        command: `zipalign ${zargs.join(' ')}`,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        log: relRepo(logFile),
      }
      console.log(`[android-build] zipalign -c -P 16: ${pass ? 'PASS' : 'FAIL'}`)
      if (!pass) errors.push(`zipalign -c -P 16 校验失败（exit ${res.exitCode}），日志: ${relRepo(logFile)}`)
    }
  } else {
    summary.checks.zipalign = { available: Boolean(buildTools.zipalign), status: 'skipped', reason: '--no-zipalign' }
  }

  // 5) apksigner verify
  if (!buildTools.apksigner) {
    warnings.push('未找到 Android SDK build-tools 的 apksigner，跳过签名校验（publishable 置 false）。')
    summary.checks.apksigner = { available: false, status: 'skipped' }
  } else {
    const logFile = path.join(logsRoot, `${assetBase}.apksigner.log`)
    logs.apksigner = relRepo(logFile)
    const aargs = ['verify', '--verbose', '--print-certs', outApk]
    const res = await runCommand({
      command: buildTools.apksigner.path,
      args: aargs,
      cwd: repoRoot,
      env: buildEnv,
      logFile,
      echo: false,
      shell: Boolean(buildTools.apksigner.shell),
    })
    const parsed = parseApksigner(`${res.stdout}\n${res.stderr}`)
    const verified = res.exitCode === 0
    summary.checks.apksigner = {
      available: true,
      status: verified ? 'passed' : 'failed',
      tool: `build-tools/${buildTools.apksigner.version}/apksigner`,
      toolPath: buildTools.apksigner.path,
      command: `apksigner ${aargs.join(' ')}`,
      exitCode: res.exitCode,
      verified,
      ...parsed,
      log: relRepo(logFile),
    }
    summary.signing.certificate = {
      signerDn: parsed.signerDn,
      signerSha256: parsed.signerSha256,
      schemes: parsed.schemes,
    }
    summary.signing.isDebugCertificate = parsed.isDebugCertificate
    console.log(`[android-build] apksigner: verified=${verified} DN=${parsed.signerDn ?? 'n/a'} debugCert=${parsed.isDebugCertificate}`)
    if (!verified) {
      errors.push(`apksigner verify 失败（exit ${res.exitCode}），日志: ${relRepo(logFile)}`)
    } else if (opts.release && signing.mode === 'release-keystore' && parsed.isDebugCertificate) {
      errors.push('release 构建声明使用正式 keystore 签名，但产物证书是 Android Debug 证书！')
    }
  }

  // 6) aapt2 badging（权限 / ABI / 版本核对）
  if (!buildTools.aapt2) {
    warnings.push('未找到 Android SDK build-tools 的 aapt2，跳过 badging 检查（ABI/权限/版本核对）。')
    summary.checks.badging = { available: false, status: 'skipped' }
  } else {
    const logFile = path.join(logsRoot, `${assetBase}.aapt2-badging.log`)
    logs.badging = relRepo(logFile)
    const bargs = ['dump', 'badging', outApk]
    const res = await runCommand({ command: buildTools.aapt2.path, args: bargs, cwd: repoRoot, env: buildEnv, logFile, echo: false })
    const parsed = parseBadging(res.stdout)
    const ok = res.exitCode === 0 && Boolean(parsed.packageName)
    summary.checks.badging = {
      available: true,
      status: ok ? 'passed' : 'failed',
      tool: `build-tools/${buildTools.aapt2.version}/aapt2`,
      toolPath: buildTools.aapt2.path,
      command: `aapt2 ${bargs.join(' ')}`,
      exitCode: res.exitCode,
      ...parsed,
      log: relRepo(logFile),
    }
    if (!ok) {
      errors.push(`aapt2 dump badging 失败（exit ${res.exitCode}），日志: ${relRepo(logFile)}`)
    } else {
      console.log(`[android-build] badging: pkg=${parsed.packageName} v${parsed.versionName}(${parsed.versionCode}) abi=[${parsed.nativeCode.join(',')}] permissions=${parsed.permissions.length}`)
      if (parsed.versionName !== version.versionName || String(parsed.versionCode) !== String(version.versionCode)) {
        warnings.push(`badging 版本 (${parsed.versionName}/${parsed.versionCode}) 与 build.gradle (${version.versionName}/${version.versionCode}) 不一致。`)
      }
      if (opts.release && parsed.debuggable) {
        errors.push('release 产物在 aapt2 badging 中标记为 application-debuggable（禁止发布）。')
      }
      if (channel === 'play' && parsed.hasRequestInstallPackages) {
        errors.push('play 渠道 APK 仍包含 android.permission.REQUEST_INSTALL_PACKAGES（Play 政策禁止）。')
      }
      if (channel === 'github' && !parsed.hasRequestInstallPackages) {
        warnings.push('github 渠道 APK 未包含 android.permission.REQUEST_INSTALL_PACKAGES（应用内更新安装会失败）。')
      }
      if (abiInfo.abi !== 'all') {
        const expectedAbis = abiInfo.abi.split(',')
        const got = new Set(parsed.nativeCode)
        if (got.size > 0 && (got.size !== expectedAbis.length || expectedAbis.some((a) => !got.has(a)))) {
          errors.push(`ABI 不匹配：期望 [${expectedAbis.join(', ')}]，APK 实际 native-code=[${parsed.nativeCode.join(', ')}]`)
        }
      }
    }
  }

  // 7) 签名与可发布性（任何一项不满足都不得标记 publishable；release 不可发布产物将被隔离）
  const publishableReasons = []
  if (!opts.release) {
    publishableReasons.push('debug 构建（非 release）')
  } else {
    if (signing.mode !== 'release-keystore') {
      publishableReasons.push(`签名模式为 ${signing.mode}（未使用正式 PAGEKIN_KEYSTORE_* release keystore）`)
    }
    const apksignerCheck = summary.checks.apksigner
    if (apksignerCheck?.verified !== true) {
      publishableReasons.push(apksignerCheck?.available === false ? '缺少 apksigner，未验证签名' : 'apksigner verify 未通过')
    }
    if (apksignerCheck?.isDebugCertificate !== false) {
      publishableReasons.push(apksignerCheck?.isDebugCertificate === true ? '签名证书为 Android Debug 证书' : '无法确认签名证书非 Android Debug')
    }
    if (summary.checks.zipalign?.status !== 'passed') {
      publishableReasons.push(`zipalign -c -P 16 未通过（${summary.checks.zipalign?.status ?? 'missing'}）`)
    }
    if (summary.checks.badging?.status !== 'passed') {
      publishableReasons.push(`aapt2 badging 未通过（${summary.checks.badging?.status ?? 'missing'}）`)
    }
    if (version.isPlaceholder === true) {
      publishableReasons.push('版本号仍为占位值 1.0/1（请先按 RELEASE_CHECKLIST §1 更新 versionName/versionCode）')
      warnings.push('build.gradle 版本号为占位值 1.0/1：即使使用正式 keystore 也不会标记为可发布，产物将被隔离。')
    }
    if (errors.length > 0) publishableReasons.push(`存在 ${errors.length} 项校验错误`)
  }
  summary.signing.publishableReasons = publishableReasons
  summary.signing.publishable = opts.release && publishableReasons.length === 0

  // 8) release 不可发布产物隔离（P4-11 H-04 / L-11）
  if (opts.release && !summary.signing.publishable && summary.artifact) {
    isolateUnpublishedRelease({ outRoot, outApk, sha256File_, assetBase, assetName, sha256, summary, warnings })
  }

  finalize()
}

main().catch((error) => {
  console.error(error?.stack ?? error)
  process.exit(1)
})
