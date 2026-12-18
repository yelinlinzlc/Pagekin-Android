'use strict';

/*
 * 书童 Pagekin · P1-7 应用更新机制自动化验收脚本
 * - 设备：仅 MEmu 127.0.0.1:21503（Android 9 / API 28 / x86_64 / WebView 104）
 * - 本地 mock HTTP 服务（宿主 Node，127.0.0.1:8790）+ adb reverse tcp:8790 tcp:8790
 * - 覆盖：
 *   1) mock 服务器 / adb reverse / window.pkUpdate 垫片可用 / 渠道 BuildConfig.UPDATE_CHANNEL
 *   2) checkForUpdate：latest release 解析（tag/name/assets/body 摘要/digest/companion .sha256）、
 *      默认资产筛选 *android*arm64*.apk（不区分大小写）、自定义 assetPattern、
 *      版本数字比较（1.5.6 vs 1.5.7、-android.N 后缀、1.9.9 vs 1.10.0、同版本）、302 重定向
 *   3) NO_ANDROID_ASSET / HTTP 404 / 坏 JSON / 超时 / 非法 URL / 连接拒绝 / 缺 tag_name
 *   4) play 渠道（github 构建用参数 channel:'play' 覆盖；play 构建用默认渠道）：storeManaged:true 且不下载
 *   5) downloadAndInstallUpdate：错误 sha256 → UPDATE_SHA256_MISMATCH + .part/目标文件清理；
 *      404 下载错误；非法 sha256/URL；
 *      正确 sha256Url（<url>.sha256 文本）→ 流式下载（进度事件/耗时/大小/落盘路径/设备端 sha256sum 比对）
 *      → 未授权「安装未知应用」时返回 needsInstallPermission:true 并打开系统设置页（dumpsys 证据）
 *   6) appops 授予 REQUEST_INSTALL_PACKAGES → installDownloadedUpdate({}) 用 FileProvider 调起系统安装器
 *      （dumpsys/logcat/返回 uri 证据）→ 返回取消安装
 *   7) 重复调用 downloadAndInstallUpdate 跳过已下载缓存（cacheHit:true，服务器 /update.apk 命中数不增加）
 *   8) Manifest/APK 静态校验：渠道权限集合（github 含 REQUEST_INSTALL_PACKAGES / play 不含）、
 *      FileProvider、file_paths updates、<queries>、update-shim.js 已打包
 *   9) logcat 健康（无 FATAL、无 updateProgress 通知失败、关键更新日志齐全）
 * - 结果写入 app/build-output/update-e2e-results.json（可用 PK_RESULTS_FILE 重定向）
 *
 * 运行：node tools/update-e2e.js   （宿主 Node >= 22，内置 WebSocket/fetch）
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const ANDROID_DIR = path.join(ROOT, 'android');
const OUT_DIR = path.join(ROOT, 'build-output');
const OUT_FILE = process.env.PK_RESULTS_FILE ? path.resolve(process.env.PK_RESULTS_FILE) : path.join(OUT_DIR, 'update-e2e-results.json');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const AAPT2 = process.env.AAPT2 || 'D:\\android-sdk\\build-tools\\37.0.0\\aapt2.exe';
const SERIAL = process.env.PK_SERIAL || '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const CDP_PORT = Number(process.env.CDP_PORT || 9228);
const MOCK_PORT = Number(process.env.PK_MOCK_PORT || 8790);
const APK_FILE = process.env.PK_APK_FILE ? path.resolve(process.env.PK_APK_FILE) : path.join(OUT_DIR, 'pagekin-dev-shell-debug.apk');
const EXPECT_CHANNEL = (process.env.PK_EXPECT_CHANNEL || 'github').trim().toLowerCase();
// P2-12 T2: 包名/签名预检要求 mock 更新包与被测应用同包名同签名 → 使用当前 debug 壳 APK
const MOCK_APK_FILE = path.join(OUT_DIR, 'update-mock-same-pkg-debug.apk');
const MOCK_FALLBACK_APK = path.join(OUT_DIR, 'pagekin-dev-shell-debug.apk');
const MOCK_BAD_PKG_APK = path.resolve(ROOT, '..', 'poc', 'platform', 'build-output', 'pagekin-poc-platform-debug.apk');
const MOCK_BAD_SIGN_APK = path.join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------------------
// 基础设施：adb / CDP / 断言 / 结果
// ---------------------------------------------------------------------------
function adb(...args) {
  try {
    const out = execFileSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', timeout: 90000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
    return { ok: true, out: String(out || '').trim(), code: 0 };
  } catch (e) {
    const out = String((e.stdout || '') + (e.stderr || '')).trim();
    return { ok: false, out, code: e.status === undefined ? -1 : e.status, error: String(e.message || e).slice(0, 300) };
  }
}
function adbOk(...args) {
  const r = adb(...args);
  if (!r.ok) throw new Error('adb ' + args.join(' ') + ' 失败: ' + r.out.slice(0, 500));
  return r.out;
}
function runAsSh(script) {
  if (script.includes("'")) throw new Error('runAsSh script must not contain single quotes: ' + script);
  return adb('shell', "run-as " + PKG + " sh -c '" + script + "'");
}
function getPid() {
  const r = adb('shell', 'pidof', PKG);
  const m = String(r.out).match(/\d+/);
  return m ? m[0] : '';
}
function amStartW() {
  const r = adb('shell', 'am', 'start', '-W', '-n', ACTIVITY);
  const text = r.out;
  const num = (key) => {
    const m = text.match(new RegExp(key + ':\\s*(\\d+)'));
    return m ? Number(m[1]) : null;
  };
  return { ok: r.ok, raw: text, thisTimeMs: num('ThisTime'), totalTimeMs: num('TotalTime'), waitTimeMs: num('WaitTime'), statusOk: /Status:\s*ok/.test(text) };
}
function forwardCdp(pid) {
  adbOk('forward', 'tcp:' + CDP_PORT, 'localabstract:webview_devtools_remote_' + pid);
}
function httpGetJson(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('bad json: ' + data.slice(0, 200))); } });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('http timeout')); });
    req.on('error', reject);
  });
}
async function waitFor(fn, timeoutMs, intervalMs, label) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e;
    }
    await sleep(intervalMs || 200);
  }
  throw new Error('waitFor 超时 (' + timeoutMs + 'ms): ' + label + (lastErr ? ' / lastError=' + lastErr.message : ''));
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.closed = false;
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 8000);
      this.ws.onopen = () => { clearTimeout(t); resolve(); };
      this.ws.onerror = () => { clearTimeout(t); reject(new Error('CDP WebSocket 连接失败')); };
    });
    this.ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch (_) { return; }
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        p.resolve(m);
      }
    };
    this.ws.onclose = () => {
      this.closed = true;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP 连接已关闭'));
      }
      this.pending.clear();
    };
  }
  send(method, params = {}, timeoutMs = 45000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error('CDP 未连接'));
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP 超时 ' + timeoutMs + 'ms: ' + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
  async evaluate(expression, opts = {}) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: opts.awaitPromise !== false,
      userGesture: false,
    }, opts.timeoutMs || 45000);
    if (r.error) throw new Error('CDP error: ' + JSON.stringify(r.error).slice(0, 300));
    if (r.result && r.result.exceptionDetails) {
      const d = r.result.exceptionDetails;
      const desc = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception';
      throw new Error('JS exception: ' + String(desc).slice(0, 1500));
    }
    const res = r.result && r.result.result;
    if (!res || res.type === 'undefined') return undefined;
    return res.value;
  }
  async evalJson(expression, opts = {}) {
    const wrapped = '(async () => { try { const __v = await (async () => { return (' + expression + '); })(); return JSON.stringify({ ok: true, value: __v === undefined ? null : __v }); } catch (e) { return JSON.stringify({ ok: false, error: { name: (e && e.name) || "Error", message: (e && e.message) || String(e), code: (e && e.code !== undefined) ? e.code : null, stack: e && e.stack ? String(e.stack).split("\\n").slice(0, 4).join(" | ") : null } }); } })()';
    const s = await this.evaluate(wrapped, opts);
    let parsed;
    try { parsed = JSON.parse(s); } catch (e) { throw new Error('evalJson 解析失败: ' + String(s).slice(0, 300)); }
    if (!parsed.ok) {
      const err = new Error(parsed.error.message);
      err.remote = parsed.error;
      throw err;
    }
    return parsed.value;
  }
  close() {
    try { if (this.ws) this.ws.close(); } catch (_) {}
  }
}

function assert(cond, message, details) {
  if (!cond) {
    const e = new Error(message);
    if (details !== undefined) e.details = details;
    throw e;
  }
}
function deepEqual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

const results = {
  meta: {
    startedAt: nowIso(),
    finishedAt: null,
    device: SERIAL,
    package: PKG,
    hostNode: process.version,
    hostPlatform: process.platform + ' ' + process.arch,
    adb: ADB,
    cdpPort: CDP_PORT,
    mockPort: MOCK_PORT,
    expectChannel: EXPECT_CHANNEL,
    apkPath: APK_FILE,
    apkBytes: null,
    apkSha256: null,
    mockApkPath: null,
    mockApkBytes: null,
    mockApkSha256: null,
  },
  environment: {},
  tests: [],
};
function save() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(results, null, 2), 'utf8');
}
async function step(id, title, fn) {
  const t0 = Date.now();
  console.log('\n[STEP] ' + id + ' — ' + title);
  try {
    const details = await fn();
    const rec = { id, title, pass: true, ms: Date.now() - t0, details: details === undefined ? null : details, error: null };
    results.tests.push(rec);
    console.log('  PASS ' + id + ' (' + rec.ms + ' ms)');
    save();
    return rec;
  } catch (e) {
    const rec = { id, title, pass: false, ms: Date.now() - t0, details: e && e.details !== undefined ? e.details : null, error: String((e && e.stack) || e).slice(0, 2500) };
    results.tests.push(rec);
    console.log('  FAIL ' + id + ' (' + rec.ms + ' ms): ' + ((e && e.message) || e));
    save();
    return rec;
  }
}

// ---------------------------------------------------------------------------
// 本地 mock HTTP 服务（宿主 Node，127.0.0.1:8790，经 adb reverse 暴露给设备）
// ---------------------------------------------------------------------------
const BASE = 'http://127.0.0.1:' + MOCK_PORT;
const hits = [];
const heldSockets = new Set();
let apkBytes = null;
let apkSha = null;
let badPkgBuf = null;
let badPkgSha = null;
let badSignBuf = null;
let badSignSha = null;

function jsonRes(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function releaseJson(tag, name, assets, body) {
  return {
    tag_name: tag,
    name: name,
    html_url: 'https://github.com/yelinlinzlc/Pagekin-Android/releases/tag/' + tag,
    published_at: '2026-12-18T00:00:00Z',
    body: body || ('## 更新说明\n- Pagekin ' + tag + ' 测试版本\n- 修复若干问题并优化更新体验\n'),
    assets: assets,
  };
}
function androidAsset(fileName, url, extra) {
  return Object.assign({ name: fileName, browser_download_url: url, size: apkBytes }, extra || {});
}
function startMockServer() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, BASE);
      const p = u.pathname;
      hits.push({ path: p, at: Date.now(), ua: req.headers['user-agent'] || null, accept: req.headers.accept || null });
      if (req.method !== 'GET') { jsonRes(res, 405, { message: 'Method Not Allowed' }); return; }
      if (p === '/releases/latest') {
        jsonRes(res, 200, releaseJson('v99.0.0', 'Pagekin 99.0.0', [
          { name: 'pagekin-windows-x64-99.0.0.exe', browser_download_url: BASE + '/not-android.exe', size: 12345678 },
          androidAsset('pagekin-android-arm64-99.0.0.apk', BASE + '/update.apk', { digest: 'sha256:' + apkSha }),
          { name: 'pagekin-android-arm64-99.0.0.apk.sha256', browser_download_url: BASE + '/update.apk.sha256', size: 80 },
        ], '## 更新说明\n- 修复若干问题\n- 优化更新体验\n- 测试资产筛选与 SHA-256 校验\n\n' + '更多说明 '.repeat(20)));
        return;
      }
      if (p === '/releases/v1.5.7') {
        jsonRes(res, 200, releaseJson('v1.5.7', 'Pagekin 1.5.7', [androidAsset('pagekin-android-arm64-1.5.7.apk', BASE + '/update.apk')]));
        return;
      }
      if (p === '/releases/v1.10.0') {
        jsonRes(res, 200, releaseJson('v1.10.0', 'Pagekin 1.10.0', [androidAsset('pagekin-android-arm64-1.10.0.apk', BASE + '/update.apk')]));
        return;
      }
      if (p === '/releases/mixed-case') {
        jsonRes(res, 200, releaseJson('v99.0.1', 'Pagekin 99.0.1', [androidAsset('Pagekin-Android-ARM64-99.0.1.APK', BASE + '/update.apk')]));
        return;
      }
      if (p === '/releases/no-asset') {
        jsonRes(res, 200, releaseJson('v99.0.0', 'Pagekin 99.0.0', [
          { name: 'pagekin-windows-x64-99.0.0.exe', browser_download_url: BASE + '/not-android.exe', size: 12345678 },
          { name: 'pagekin-linux-x64-99.0.0.tar.gz', browser_download_url: BASE + '/not-android.tar.gz', size: 22222222 },
        ]));
        return;
      }
      if (p === '/releases/no-tag') {
        jsonRes(res, 200, { name: 'No tag', assets: [androidAsset('pagekin-android-arm64-99.0.0.apk', BASE + '/update.apk')] });
        return;
      }
      if (p === '/releases/bad-json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"tag_name": "v99.0.0", "assets": [');
        return;
      }
      if (p === '/releases/404') {
        jsonRes(res, 404, { message: 'Not Found', documentation_url: 'https://docs.github.com/rest' });
        return;
      }
      if (p === '/releases/redirect') {
        res.writeHead(302, { Location: BASE + '/releases/latest' });
        res.end();
        return;
      }
      if (p === '/timeout') {
        heldSockets.add(req.socket);
        req.socket.on('close', () => heldSockets.delete(req.socket));
        return; // 故意不响应，触发客户端读取超时
      }
      if (p === '/releases/sha-first') {
        jsonRes(res, 200, releaseJson('v98.0.0', 'Pagekin 98.0.0', [
          { name: 'pagekin-android-arm64-98.0.0.apk.sha256', browser_download_url: BASE + '/update.apk.sha256', size: 80 },
          androidAsset('pagekin-android-arm64-98.0.0.apk', BASE + '/update.apk'),
        ]));
        return;
      }
      if (p === '/releases/no-sha') {
        jsonRes(res, 200, releaseJson('v98.0.1', 'Pagekin 98.0.1', [androidAsset('pagekin-android-arm64-98.0.1.apk', BASE + '/update.apk')]));
        return;
      }
      if (p === '/wrongpkg.apk' && badPkgBuf) {
        res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': badPkgBuf.length });
        res.end(badPkgBuf);
        return;
      }
      if (p === '/wrongpkg.apk.sha256' && badPkgSha) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(badPkgSha + '  wrongpkg.apk\n');
        return;
      }
      if (p === '/wrongsign.apk' && badSignBuf) {
        res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': badSignBuf.length });
        res.end(badSignBuf);
        return;
      }
      if (p === '/wrongsign.apk.sha256' && badSignSha) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(badSignSha + '  wrongsign.apk\n');
        return;
      }
      if (p === '/update.apk') {
        if (req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': apkBytes });
          const st = fs.createReadStream(MOCK_APK_FILE);
          st.on('error', () => { try { res.destroy(); } catch (_) {} });
          st.pipe(res);
          return;
        }
      }
      if (p === '/update.apk.sha256') {
        const body = apkSha + '  update.apk\n';
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
        res.end(body);
        return;
      }
      if (p === '/missing.apk' || p === '/update-404.apk') {
        const body = 'not found';
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end(body);
        return;
      }
      jsonRes(res, 404, { message: 'Not Found' });
    });
    srv.on('error', reject);
    srv.listen(MOCK_PORT, '127.0.0.1', () => resolve(srv));
  });
}
let mockServer = null;
function hitsOf(p) { return hits.filter((h) => h.path === p).length; }

// ---------------------------------------------------------------------------
// 设备 / Activity 辅助
// ---------------------------------------------------------------------------
function parseFocus() {
  const raw = adbOk('shell', 'dumpsys', 'window', 'windows');
  return raw.split(/\r?\n/).filter((l) => /mCurrentFocus|mFocusedApp/.test(l)).map((l) => l.trim().slice(0, 260));
}
function activityDump() {
  return adb('shell', 'dumpsys', 'activity', 'activities').out;
}
function resumedLine() {
  const raw = activityDump();
  const m = raw.match(/mResumedActivity:.*/);
  return m ? m[0].trim() : null;
}
function isForegroundMain() {
  const res = resumedLine() || '';
  const focus = parseFocus().join(' ');
  return /com\.pagekin\.shutong\/\.MainActivity/.test(res) && /com\.pagekin\.shutong\/\.MainActivity/.test(focus);
}
function activityState() {
  return { resumed: resumedLine(), focus: parseFocus() };
}
async function waitTop(pattern, timeoutMs, label) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    const s = activityState();
    last = s;
    const text = (s.resumed || '') + ' ' + s.focus.join(' ');
    if (pattern.test(text)) return { matched: true, ms: Date.now() - start, ...s };
    await sleep(150);
  }
  return { matched: false, ms: Date.now() - start, ...(last || {}) };
}
function dumpUiXml() {
  adb('shell', 'uiautomator', 'dump', '/data/local/tmp/pk_update_ui.xml');
  const r = adb('shell', 'cat', '/data/local/tmp/pk_update_ui.xml');
  return r.out || '';
}
function uiTexts(xml) {
  return Array.from(xml.matchAll(/text="([^"]+)"/g)).map((m) => m[1]).filter(Boolean);
}
function findUiButton(xml, labels) {
  for (const label of labels) {
    const re = new RegExp('<node[^>]*?text="' + label + '"[^>]*?bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"');
    const m = xml.match(re);
    if (m) {
      return {
        label,
        bounds: '[' + m[1] + ',' + m[2] + '][' + m[3] + ',' + m[4] + ']',
        tapX: Math.round((Number(m[1]) + Number(m[3])) / 2),
        tapY: Math.round((Number(m[2]) + Number(m[4])) / 2),
      };
    }
  }
  return null;
}
// 检测系统安装器是否在前台；若设备存在多个 APK 处理程序（如 MEmu 预装第三方商店），
// 系统会先弹 ResolverActivity 选择器：自动点「仅此一次」（无则「始终」）再等 PackageInstaller Activity。
async function ensureInstallerTop() {
  const direct = await waitTop(/packageinstaller|PackageInstaller|InstallStart|InstallInstalling|InstallStaging/i, 2500, 'installer direct');
  if (direct.matched) return { matched: true, direct: true, viaChooser: false, ms: direct.ms, resumed: direct.resumed, focus: direct.focus };
  let chooser = null;
  const start = Date.now();
  while (Date.now() - start < 3000) {
    const s = activityState();
    const text = (s.resumed || '') + ' ' + s.focus.join(' ');
    if (/ResolverActivity/.test(text)) { chooser = s; break; }
    if (/packageinstaller|PackageInstaller/i.test(text)) return { matched: true, direct: true, viaChooser: false, ms: Date.now() - start, resumed: s.resumed, focus: s.focus };
    await sleep(150);
  }
  if (!chooser) return { matched: false, direct: false, viaChooser: false, ...activityState() };
  const xml = dumpUiXml();
  const btn = findUiButton(xml, ['仅此一次', 'Only once', 'Just once', 'Once']) || findUiButton(xml, ['始终', 'Always']);
  const info = { texts: uiTexts(xml).slice(0, 12), button: btn };
  if (!btn) return { matched: false, direct: false, viaChooser: true, chooser: { resumed: chooser.resumed, focus: chooser.focus }, chooserInfo: info };
  adb('shell', 'input', 'tap', String(btn.tapX), String(btn.tapY));
  const after = await waitTop(/packageinstaller|PackageInstaller|InstallStart|InstallInstalling|InstallStaging/i, 6000, 'installer after chooser');
  return { matched: after.matched, direct: false, viaChooser: true, chooser: { resumed: chooser.resumed, focus: chooser.focus }, chooserInfo: info, ms: after.ms, resumed: after.resumed, focus: after.focus };
}
async function pressBackToMain(maxPresses = 4) {
  const presses = [];
  for (let i = 0; i < maxPresses; i++) {
    if (isForegroundMain()) return { backToMain: true, presses };
    const before = activityState();
    adb('shell', 'input', 'keyevent', '4');
    presses.push({ before: before.resumed, focus: before.focus });
    await sleep(600);
  }
  return { backToMain: isForegroundMain(), presses, after: activityState() };
}
function listUpdatesCache() {
  const r = runAsSh('ls -la cache/updates 2>&1');
  const raw = r.out;
  const names = [];
  raw.split(/\r?\n/).forEach((l) => {
    const t = l.trim();
    if (!t.startsWith('-')) return; // 仅 ls -la 普通文件行（-rw-r--r-- ...）
    const parts = t.split(/\s+/);
    const name = parts[parts.length - 1];
    if (name && name !== '.' && name !== '..') names.push(name);
  });
  return { ok: r.ok, raw, names };
}
function deviceSha256(relPath) {
  const r = runAsSh('sha256sum ' + relPath + ' 2>&1');
  const m = r.out.match(/([0-9a-f]{64})/i);
  return { ok: r.ok && !!m, sha256: m ? m[1].toLowerCase() : null, raw: r.out };
}
function logcatUpdateLines() {
  const full = adb('logcat', '-d').out;
  const lines = full.split(/\r?\n/);
  return {
    full,
    updateLines: lines.filter((l) => /PagekinPlatformPlugin/.test(l) && /update /.test(l)).slice(-80),
    fatalLines: lines.filter((l) => /FATAL EXCEPTION|AndroidRuntime: FATAL|beginning of crash/.test(l)).slice(0, 10),
    notifyFailed: lines.filter((l) => /notifyListeners\(updateProgress\) failed/.test(l)).slice(0, 10),
  };
}

// ---------------------------------------------------------------------------
// 应用生命周期 / CDP
// ---------------------------------------------------------------------------
let cdp = null;
let pid = '';

async function waitAppReady(c, timeoutMs = 30000) {
  return await waitFor(async () => {
    const o = await c.evalJson('(() => ({ ready: !!(window.__pkBridge && window.__pkBridge.isReady()), ui: !!(document.querySelector("#root") && document.querySelector("#root").children.length > 0 && document.querySelector(".stage-shell")), pkUpdate: !!(window.pkUpdate && window.pkUpdate.isAvailable()), channel: window.pkUpdate && window.pkUpdate.getState ? null : null }))()');
    return o.ready && o.ui && o.pkUpdate ? o : null;
  }, timeoutMs, 200, '桥接 ready + 原型 UI + window.pkUpdate');
}
async function coldStart() {
  adb('shell', 'am', 'force-stop', PKG);
  await sleep(800);
  adb('logcat', '-c');
  const launch = amStartW();
  pid = await waitFor(() => getPid() || null, 10000, 150, '应用进程启动');
  forwardCdp(pid);
  const list = await waitFor(async () => {
    const l = await httpGetJson('http://127.0.0.1:' + CDP_PORT + '/json');
    const t = (Array.isArray(l) ? l : []).find((x) => x.type === 'page' && /localhost/.test(x.url || ''));
    return t || null;
  }, 25000, 250, 'WebView CDP target');
  cdp = new Cdp(list.webSocketDebuggerUrl);
  await cdp.connect();
  await waitAppReady(cdp, 30000);
  return { launch, pid };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  save();

  // 准备：mock APK、APK 元数据、mock server、adb reverse
  assert(fs.existsSync(MOCK_APK_FILE), 'mock APK 不存在: ' + MOCK_APK_FILE);
  const mockApkBuf = fs.readFileSync(MOCK_APK_FILE);
  apkBytes = mockApkBuf.length;
  apkSha = crypto.createHash('sha256').update(mockApkBuf).digest('hex');
  if (fs.existsSync(MOCK_BAD_PKG_APK)) { badPkgBuf = fs.readFileSync(MOCK_BAD_PKG_APK); badPkgSha = crypto.createHash('sha256').update(badPkgBuf).digest('hex'); }
  if (fs.existsSync(MOCK_BAD_SIGN_APK)) { badSignBuf = fs.readFileSync(MOCK_BAD_SIGN_APK); badSignSha = crypto.createHash('sha256').update(badSignBuf).digest('hex'); }
  results.meta.mockBadPkgApk = badPkgBuf ? { path: MOCK_BAD_PKG_APK, bytes: badPkgBuf.length, sha256: badPkgSha } : null;
  results.meta.mockBadSignApk = badSignBuf ? { path: MOCK_BAD_SIGN_APK, bytes: badSignBuf.length, sha256: badSignSha } : null;
  results.meta.mockApkPath = MOCK_APK_FILE;
  results.meta.mockApkBytes = apkBytes;
  results.meta.mockApkSha256 = apkSha;
  if (fs.existsSync(APK_FILE)) {
    const apkBuf = fs.readFileSync(APK_FILE);
    results.meta.apkBytes = apkBuf.length;
    results.meta.apkSha256 = crypto.createHash('sha256').update(apkBuf).digest('hex').toUpperCase();
  }
  save();

  // 强制初始「安装未知应用」为未授权（默认即可，但显式确保确定性）
  adb('shell', 'appops', 'set', PKG, 'REQUEST_INSTALL_PACKAGES', 'ignore');
  // 清理旧的下载缓存
  runAsSh('rm -rf cache/updates');

  mockServer = await startMockServer();
  const reverse = adb('reverse', 'tcp:' + MOCK_PORT, 'tcp:' + MOCK_PORT);
  assert(reverse.ok, 'adb reverse 失败: ' + reverse.out, reverse);
  const reverseList = adb('reverse', '--list').out;
  results.environment.adbReverse = reverseList;
  assert(reverseList.includes('tcp:' + MOCK_PORT), 'adb reverse 列表未包含 tcp:' + MOCK_PORT, reverseList);

  const cold = await coldStart();
  results.environment.coldStart = cold;
  results.meta.pid = cold.pid;

  // ---------------- 1. mock / 垫片 / 渠道 ----------------
  await step('update.plugin_and_channel', 'window.pkUpdate 垫片可用 + 原生 getUpdateState 初始状态 + BuildConfig.UPDATE_CHANNEL 与期望渠道一致', async () => {
    const r = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const st = await P.getUpdateState({});
      const pk = window.pkUpdate;
      const nativeCheck = await (async () => { try { return await P.checkForUpdate ? 'has-method' : 'missing'; } catch (e) { return 'err:' + e.message; } })();
      return {
        hasPkUpdate: typeof pk === 'object' && pk !== null,
        keys: pk ? Object.keys(pk) : [],
        available: pk ? pk.isAvailable() : false,
        scripts: Array.from(document.scripts).map(s => s.getAttribute('src')).filter(Boolean),
        firstScript: document.scripts[0] ? document.scripts[0].getAttribute('src') : null,
        initial: st,
        nativeMethods: {
          checkForUpdate: typeof P.checkForUpdate, downloadAndInstallUpdate: typeof P.downloadAndInstallUpdate,
          installDownloadedUpdate: typeof P.installDownloadedUpdate, getUpdateState: typeof P.getUpdateState,
          addListener: typeof P.addListener,
        },
      };
    })()`);
    assert(r.hasPkUpdate === true && r.available === true, 'window.pkUpdate 不可用', r);
    ['check', 'downloadAndInstall', 'installDownloaded', 'getState', 'addProgressListener'].forEach((k) => assert(r.keys.includes(k), 'pkUpdate 缺少方法 ' + k, r.keys));
    assert(r.scripts.some((s) => /bridge-shim\.js$/.test(s || '')) && r.scripts.some((s) => /update-shim\.js$/.test(s || '')) && r.scripts.some((s) => /upstream-back\.js$/.test(s || '')), '脚本顺序异常（upstream-back → bridge-shim → update-shim → module）', r.scripts);
    assert(r.nativeMethods.addListener === 'function' && r.nativeMethods.getUpdateState === 'function', '原生更新方法/监听未导出', r.nativeMethods);
    assert(r.initial.configuredChannel === EXPECT_CHANNEL, 'BuildConfig.UPDATE_CHANNEL 与期望渠道不一致', { got: r.initial.configuredChannel, expect: EXPECT_CHANNEL });
    assert(r.initial.state === 'idle' && r.initial.canInstallPackages === false, '初始状态应为 idle 且未授权安装未知应用', { state: r.initial.state, canInstallPackages: r.initial.canInstallPackages });
    return { ...r, expectChannel: EXPECT_CHANNEL };
  });

  // ---------------- 2. checkForUpdate：可用更新 + 资产筛选 + 解析 ----------------
  await step('update.check_available', 'checkForUpdate(/releases/latest)：tag v99.0.0 → latest 99.0.0，筛出 pagekin-android-arm64-99.0.0.apk（跳过 windows 资产），解析 size/digest/sha256Url/notes/releaseUrl', async () => {
    const r = await cdp.evalJson(`(async () => {
      const t0 = performance.now();
      const res = await window.pkUpdate.check({ feedUrl: ${JSON.stringify(BASE + '/releases/latest')} });
      return { elapsedMs: Math.round((performance.now() - t0) * 10) / 10, res };
    })()`);
    const x = r.res;
    assert(!x.error, 'check 返回错误: ' + (x.error || '') + ' ' + (x.code || ''), x);
    assert(x.updateAvailable === true, 'updateAvailable 应为 true（当前 1.0 < 99.0.0）', x);
    const installedVersion = ((adb('shell', 'dumpsys', 'package', PKG).out.match(/versionName=([^\s]+)/) || [])[1]) || null;
  assert(installedVersion && x.currentVersion === installedVersion, 'currentVersion 应取 PackageManager versionName=' + installedVersion, x.currentVersion);
    assert(x.latestVersion === '99.0.0' && x.tagName === 'v99.0.0', 'latestVersion/tagName 异常', x);
    assert(x.assetName === 'pagekin-android-arm64-99.0.0.apk', '资产筛选应命中 android arm64 apk（跳过 exe 与 .sha256 伴生资产）', x.assetName);
    assert(x.assetUrl === BASE + '/update.apk', 'assetUrl 异常', x.assetUrl);
    assert(x.size === apkBytes, 'size 应等于 mock APK 大小 ' + apkBytes, { got: x.size, expect: apkBytes });
    assert(x.sha256Url === BASE + '/update.apk.sha256', 'sha256Url 应指向伴生 .sha256 资产', x.sha256Url);
    assert(x.sha256 === apkSha, 'sha256 应解析自 asset.digest', { got: x.sha256, expect: apkSha });
    assert(typeof x.notes === 'string' && x.notes.includes('更新说明') && x.notes.length <= 1600, 'notes 摘要异常', x.notes && x.notes.slice(0, 120));
    assert(x.releaseUrl === 'https://github.com/yelinlinzlc/Pagekin-Android/releases/tag/v99.0.0', 'releaseUrl 异常', x.releaseUrl);
    assert(x.releaseName === 'Pagekin 99.0.0' && typeof x.fetchMs === 'number', 'releaseName/fetchMs 异常', { releaseName: x.releaseName, fetchMs: x.fetchMs });
    const last = hits[hits.length - 1];
    assert(last && last.path === '/releases/latest' && /Pagekin-Android-Update\//.test(last.ua || '') && last.accept === 'application/vnd.github+json', '请求头 User-Agent/Accept 不符', last);
    return { elapsedMs: r.elapsedMs, ...x, requestHeaders: { userAgent: last.ua, accept: last.accept } };
  });

  // ---------------- 3. 版本比较 / 资产模式 / 重定向 ----------------
  await step('update.check_version_compare', '版本号数字比较矩阵（1.5.6→1.5.7 true；1.5.7-android.12→false；1.9.9 vs 1.10.0 true；同版本 false）、自定义 assetPattern、大小写不敏感、302 重定向', async () => {
    const r = await cdp.evalJson(`(async () => {
      const base = ${JSON.stringify(BASE)};
      const cases = {};
      cases.v157_from_156 = await window.pkUpdate.check({ feedUrl: base + '/releases/v1.5.7', currentVersion: '1.5.6' });
      cases.v157_suffix_equal = await window.pkUpdate.check({ feedUrl: base + '/releases/v1.5.7', currentVersion: '1.5.7-android.12' });
      cases.v157_suffix_higher = await window.pkUpdate.check({ feedUrl: base + '/releases/v1.5.7', currentVersion: '1.6.0-android.3' });
      cases.v110_from_199 = await window.pkUpdate.check({ feedUrl: base + '/releases/v1.10.0', currentVersion: '1.9.9' });
      cases.v110_equal = await window.pkUpdate.check({ feedUrl: base + '/releases/v1.10.0', currentVersion: '1.10.0' });
      cases.v99_suffix_equal = await window.pkUpdate.check({ feedUrl: base + '/releases/latest', currentVersion: '99.0.0-android.3' });
      cases.custom_pattern_windows = await window.pkUpdate.check({ feedUrl: base + '/releases/latest', assetPattern: '*windows*.exe' });
      cases.mixed_case_asset = await window.pkUpdate.check({ feedUrl: base + '/releases/mixed-case' });
      cases.redirect_302 = await window.pkUpdate.check({ feedUrl: base + '/releases/redirect' });
      return cases;
    })()`);
    const c = r;
    const checks = {
      v157_from_156: c.v157_from_156.latestVersion === '1.5.7' && c.v157_from_156.currentVersion === '1.5.6' && c.v157_from_156.updateAvailable === true && c.v157_from_156.assetName === 'pagekin-android-arm64-1.5.7.apk',
      v157_suffix_equal: c.v157_suffix_equal.latestVersion === '1.5.7' && c.v157_suffix_equal.currentVersion === '1.5.7-android.12' && c.v157_suffix_equal.updateAvailable === false,
      v157_suffix_higher: c.v157_suffix_higher.updateAvailable === false,
      v110_from_199: c.v110_from_199.latestVersion === '1.10.0' && c.v110_from_199.updateAvailable === true,
      v110_equal: c.v110_equal.updateAvailable === false,
      v99_suffix_equal: c.v99_suffix_equal.updateAvailable === false,
      custom_pattern_windows: c.custom_pattern_windows.updateAvailable === true && c.custom_pattern_windows.assetName === 'pagekin-windows-x64-99.0.0.exe' && c.custom_pattern_windows.assetUrl === BASE + '/not-android.exe',
      mixed_case_asset: c.mixed_case_asset.latestVersion === '99.0.1' && c.mixed_case_asset.assetName === 'Pagekin-Android-ARM64-99.0.1.APK' && c.mixed_case_asset.updateAvailable === true && c.mixed_case_asset.sha256Url === null && c.mixed_case_asset.sha256 === null,
      redirect_302: c.redirect_302.latestVersion === '99.0.0' && c.redirect_302.assetName === 'pagekin-android-arm64-99.0.0.apk' && c.redirect_302.updateAvailable === true,
    };
    assert(Object.values(checks).every(Boolean), '版本比较/资产模式矩阵存在失败项', { checks, cases: c });
    return { checks, summary: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, { latestVersion: v.latestVersion, currentVersion: v.currentVersion, updateAvailable: v.updateAvailable, assetName: v.assetName || null, sha256Url: v.sha256Url === undefined ? null : v.sha256Url }])) };
  });

  // ---------------- 3b. P2-12 T2：伴生 .sha256 资产顺序无关 / 缺校验信息 ------------
  await step('update.t2_sha_assets', 'P2-12 T2：伴生 .sha256 排在 APK 之前仍被识别；无 digest 且无伴生 .sha256 时 sha256/sha256Url 均为 null', async () => {
    const r = await cdp.evalJson(`(async () => {
      const base = ${JSON.stringify(BASE)};
      return {
        shaFirst: await window.pkUpdate.check({ feedUrl: base + '/releases/sha-first' }),
        noSha: await window.pkUpdate.check({ feedUrl: base + '/releases/no-sha' }),
      };
    })()`);
    assert(r.shaFirst.assetName === 'pagekin-android-arm64-98.0.0.apk' && r.shaFirst.sha256Url === BASE + '/update.apk.sha256' && r.shaFirst.sha256 === null, '.sha256 资产排在 APK 之前未被识别', r.shaFirst);
    assert(r.noSha.assetName === 'pagekin-android-arm64-98.0.1.apk' && r.noSha.sha256Url === null && r.noSha.sha256 === null, 'no-sha release 字段异常', r.noSha);
    return { shaFirst: { assetName: r.shaFirst.assetName, sha256Url: r.shaFirst.sha256Url, sha256: r.shaFirst.sha256 }, noSha: { assetName: r.noSha.assetName, sha256Url: r.noSha.sha256Url, sha256: r.noSha.sha256 } };
  });

  // ---------------- 4. 无 Android 资产 ----------------
  await step('update.check_no_asset', 'checkForUpdate(/releases/no-asset)：仅 exe/tar.gz → { updateAvailable:false, reason:NO_ANDROID_ASSET, currentVersion, latestVersion, releaseUrl }', async () => {
    const x = await cdp.evalJson(`window.pkUpdate.check({ feedUrl: ${JSON.stringify(BASE + '/releases/no-asset')} })`);
    assert(x.updateAvailable === false && x.reason === 'NO_ANDROID_ASSET', '应返回 NO_ANDROID_ASSET', x);
    const installedVersion = ((adb('shell', 'dumpsys', 'package', PKG).out.match(/versionName=([^\s]+)/) || [])[1]) || null;
    assert(installedVersion && x.currentVersion === installedVersion && x.latestVersion === '99.0.0', '版本字段异常', x);
    assert(typeof x.releaseUrl === 'string' && x.releaseUrl.includes('/releases/tag/v99.0.0'), 'releaseUrl 缺失', x.releaseUrl);
    assert(x.assetName === undefined, '无匹配资产时不应返回 assetName', x.assetName);
    return x;
  });

  // ---------------- 5. checkForUpdate 错误路径 ----------------
  await step('update.check_errors', 'checkForUpdate 错误路径：HTTP 404、坏 JSON、超时(TIMEOUT)、非法 URL(URL_NOT_ALLOWED)、连接拒绝(NETWORK_ERROR)、缺 tag_name(INVALID_RELEASE)', async () => {
    const r = await cdp.evalJson(`(async () => {
      const base = ${JSON.stringify(BASE)};
      const out = {};
      out.http404 = await window.pkUpdate.check({ feedUrl: base + '/releases/404' });
      out.badJson = await window.pkUpdate.check({ feedUrl: base + '/releases/bad-json' });
      const t0 = performance.now();
      out.timeout = await window.pkUpdate.check({ feedUrl: base + '/timeout', timeoutMs: 2500 });
      out.timeoutElapsedMs = Math.round(performance.now() - t0);
      out.notHttps = await window.pkUpdate.check({ feedUrl: 'http://example.com/releases/latest' });
      out.ftpScheme = await window.pkUpdate.check({ feedUrl: 'ftp://127.0.0.1/releases/latest' });
      const t1 = performance.now();
      out.connRefused = await window.pkUpdate.check({ feedUrl: 'http://127.0.0.1:8799/releases/latest' });
      out.connRefusedElapsedMs = Math.round(performance.now() - t1);
      out.noTag = await window.pkUpdate.check({ feedUrl: base + '/releases/no-tag' });
      return out;
    })()`, { timeoutMs: 30000 });
    const checks = {
      http404: r.http404.code === 'HTTP_404' && r.http404.httpStatus === 404 && /404/.test(r.http404.error || ''),
      badJson: r.badJson.code === 'JSON_PARSE_ERROR' && typeof r.badJson.error === 'string',
      timeout: r.timeout.code === 'TIMEOUT' && /超时/.test(r.timeout.error || '') && r.timeoutElapsedMs >= 2000 && r.timeoutElapsedMs <= 6000,
      notHttps: r.notHttps.code === 'URL_NOT_ALLOWED',
      ftpScheme: r.ftpScheme.code === 'URL_NOT_ALLOWED',
      connRefused: r.connRefused.code === 'NETWORK_ERROR' && r.connRefusedElapsedMs < 4000,
      noTag: r.noTag.code === 'INVALID_RELEASE',
    };
    assert(Object.values(checks).every(Boolean), 'checkForUpdate 错误路径断言失败', { checks, r });
    return { checks, responses: r };
  });

  // ---------------- 6. play 渠道行为（不下载、不调安装器） ----------------
  await step('update.play_channel', 'play 渠道：storeManaged:true 且不下载、不调安装器（github 构建用 channel:"play" 覆盖；play 构建用默认渠道）', async () => {
    const before = { updateApk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256'), total: hits.length };
    const r = await cdp.evalJson(`(async () => {
      const base = ${JSON.stringify(BASE)};
      const expect = ${JSON.stringify(EXPECT_CHANNEL)};
      const out = {};
      if (expect === 'play') {
        out.downloadDefault = await window.pkUpdate.downloadAndInstall({ url: base + '/update.apk', fileName: 'play-should-not-download.apk' });
        out.installDefault = await window.pkUpdate.installDownloaded({});
        out.downloadChannelOverride = await window.pkUpdate.downloadAndInstall({ url: base + '/update.apk', fileName: 'play-should-not-download-2.apk', channel: 'github' });
        out.installChannelOverride = await window.pkUpdate.installDownloaded({ channel: 'github' });
        out.state = await window.pkUpdate.getState();
      } else {
        // T2：github 构建忽略调用方 channel:'play'，不会返回 storeManaged（继续按 github 流程校验）
        out.downloadPlayOverride = await window.pkUpdate.downloadAndInstall({ url: base + '/update.apk', sha256: '0'.repeat(64), fileName: 'channel-ignored.apk', channel: 'play' });
        out.installPlayOverride = await window.pkUpdate.installDownloaded({ channel: 'play', sha256: '0'.repeat(64) });
        out.badSha = { length: 64 };
        out.state = await window.pkUpdate.getState();
      }
      return out;
    })()`, { timeoutMs: 120000 });
    const after = { updateApk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256'), total: hits.length };
    if (EXPECT_CHANNEL === 'play') {
      const res = r.downloadDefault;
      assert(res.channel === 'play' && res.storeManaged === true, 'play 渠道应返回 { channel:"play", storeManaged:true }', res);
      const res2 = r.installDefault;
      assert(res2.channel === 'play' && res2.storeManaged === true, 'installDownloaded 在 play 渠道也应返回 storeManaged', res2);
      assert(r.downloadChannelOverride.channel === 'play' && r.downloadChannelOverride.storeManaged === true, 'play 构建应忽略 channel:"github" 覆盖', r.downloadChannelOverride);
      assert(r.installChannelOverride.channel === 'play' && r.installChannelOverride.storeManaged === true, 'play 构建 installDownloaded 应忽略 channel:"github"', r.installChannelOverride);
      assert(after.updateApk === before.updateApk && after.sha === before.sha && after.total === before.total, 'play 渠道不应发起任何下载请求', { before, after });
      const cache = listUpdatesCache();
      assert(!cache.names.includes('play-should-not-download.apk') && !cache.names.includes('play-should-not-download.apk.part') && !cache.names.includes('play-should-not-download-2.apk'), 'play 渠道不应落盘文件', cache);
      assert(isForegroundMain(), 'play 渠道不应离开应用界面', activityState());
      return { expectChannel: EXPECT_CHANNEL, downloadResult: res, installResult: res2, channelOverride: r.downloadChannelOverride, stateAfter: { state: r.state.state, channel: r.state.channel, configuredChannel: r.state.configuredChannel }, hitsBefore: before, hitsAfter: after, cache };
    }
    // github 构建：channel:'play' 被忽略 → 按 github 流程下载并因错误 sha 失败（绝不 storeManaged）
    const res = r.downloadPlayOverride;
    assert(!res.storeManaged && res.channel !== 'play' && res.code === 'UPDATE_SHA256_MISMATCH', 'github 构建不应被 channel:"play" 绕过', res);
    const res2 = r.installPlayOverride;
    assert(!res2.storeManaged && res2.channel !== 'play', 'github 构建 installDownloaded 不应被 channel:"play" 绕过', res2);
    assert(after.updateApk === before.updateApk + 1, 'github 构建 channel:"play" 覆盖仍应按 github 下载一次', { before, after });
    const cache = listUpdatesCache();
    assert(!cache.names.includes('channel-ignored.apk') && !cache.names.includes('channel-ignored.apk.part'), 'sha 校验失败后不应残留文件', cache);
    assert(isForegroundMain(), '失败后不应离开应用界面', activityState());
    return { expectChannel: EXPECT_CHANNEL, channelOverrideIgnored: res, installChannelOverrideIgnored: res2, stateAfter: { state: r.state.state, channel: r.state.channel, configuredChannel: r.state.configuredChannel }, hitsBefore: before, hitsAfter: after, cache };
  });

  // github 直装渠道专属流程（play 渠道下载/安装均被 storeManaged 短路，不执行以下步骤）
  if (EXPECT_CHANNEL === 'github') {
  // ---------------- 7. SHA-256 不一致 ----------------
  await step('update.sha256_mismatch', 'downloadAndInstallUpdate 错误 sha256：下载完成 → 校验失败 → { error:"UPDATE_SHA256_MISMATCH", expected, actual }，目标文件与 .part 均清理，状态 error', async () => {
    const beforeHits = hitsOf('/update.apk');
    const r = await cdp.evalJson(`(async () => {
      const base = ${JSON.stringify(BASE)};
      window.__pkUpdateEvents = [];
      if (!window.__pkRemoveProgress && window.pkUpdate.addProgressListener) {
        window.__pkRemoveProgress = window.pkUpdate.addProgressListener(function (ev) { window.__pkUpdateEvents.push(ev); });
      }
      window.pkUpdate.resetProgressStats();
      const t0 = performance.now();
      const res = await window.pkUpdate.downloadAndInstall({
        url: base + '/update.apk',
        sha256: '${'0'.repeat(64)}',
        fileName: 'pk-mismatch.apk',
      });
      const elapsedMs = Math.round(performance.now() - t0);
      await new Promise(function (r) { setTimeout(r, 400); });
      const state = await window.pkUpdate.getState();
      const stats = window.pkUpdate.getProgressStats();
      return { elapsedMs, res, state, stats, domEvents: window.__pkUpdateEvents.slice() };
    })()`, { timeoutMs: 240000 });
    const x = r.res;
    assert(x.error === 'UPDATE_SHA256_MISMATCH' && x.code === 'UPDATE_SHA256_MISMATCH', '应返回 UPDATE_SHA256_MISMATCH', x);
    assert(x.expected === '0'.repeat(64) && x.actual === apkSha, 'expected/actual 不符', { expected: x.expected, actual: x.actual, wantActual: apkSha });
    assert(x.deleted === true, '应标记已删除临时文件', x);
    const cache = listUpdatesCache();
    assert(!cache.names.includes('pk-mismatch.apk') && !cache.names.includes('pk-mismatch.apk.part'), '校验失败后目标文件与 .part 应被清理', cache);
    assert(r.state.state === 'error' && r.state.errorCode === 'UPDATE_SHA256_MISMATCH' && r.state.sha256Actual === apkSha && r.state.sha256Expected === '0'.repeat(64), 'getUpdateState 错误态字段异常', r.state);
    assert(hitsOf('/update.apk') === beforeHits + 1, '应实际下载一次 /update.apk', { beforeHits, after: hitsOf('/update.apk') });
    const phases = r.stats.phases || {};
    assert(r.stats.events >= 2 && phases.downloading >= 1 && phases.verifying >= 1 && r.stats.maxPercent === 100, '进度事件应包含 downloading/verifying 并到达 100%', r.stats);
    assert(r.domEvents.length >= 2 && r.domEvents.some((e) => e.phase === 'downloading') && r.domEvents.some((e) => e.phase === 'verifying'), 'addProgressListener 回调未收到事件', r.domEvents);
    assert(!isForegroundMain() === false, '校验失败不应调起设置/安装器', activityState());
    return { elapsedMs: r.elapsedMs, result: x, stateAfter: { state: r.state.state, errorCode: r.state.errorCode, sha256Expected: r.state.sha256Expected, sha256Actual: r.state.sha256Actual, eventsEmitted: r.state.eventsEmitted }, progressStats: { events: r.stats.events, phases: r.stats.phases, maxPercent: r.stats.maxPercent, first: r.stats.history[0], last: r.stats.history[r.stats.history.length - 1], historyLen: r.stats.history.length, domEvents: r.domEvents.length }, cache, hits: { before: beforeHits, after: hitsOf('/update.apk') } };
  });

  // ---------------- 8. 下载错误路径 ----------------
  await step('update.download_errors', 'downloadAndInstallUpdate 错误路径：HTTP 404 / 非法 URL / 非法 sha256 均 resolve { error, code } 且不残留文件', async () => {
    const r = await cdp.evalJson(`(async () => {
      const base = ${JSON.stringify(BASE)};
      const out = {};
      out.http404 = await window.pkUpdate.downloadAndInstall({ url: base + '/missing.apk', sha256: '0'.repeat(64), fileName: 'pk-404.apk' });
      out.badUrl = await window.pkUpdate.downloadAndInstall({ url: 'http://example.com/update.apk', fileName: 'pk-badurl.apk' });
      out.badSha = await window.pkUpdate.downloadAndInstall({ url: base + '/update.apk', sha256: 'not-a-sha', fileName: 'pk-badsha.apk' });
      out.noSha = await window.pkUpdate.downloadAndInstall({ url: base + '/update.apk', fileName: 'pk-nosha.apk' });
      out.missingUrl = await window.pkUpdate.downloadAndInstall({ fileName: 'pk-nourl.apk' });
      out.state = await window.pkUpdate.getState();
      return out;
    })()`);
    const checks = {
      http404: r.http404.code === 'HTTP_404' && r.http404.httpStatus === 404 && /404/.test(r.http404.error || ''),
      badUrl: r.badUrl.code === 'URL_NOT_ALLOWED',
      badSha: r.badSha.code === 'INVALID_SHA256',
      noSha: r.noSha.code === 'UPDATE_SHA256_REQUIRED' && !r.noSha.sha256Verified,
      missingUrl: r.missingUrl.code === 'MISSING_URL',
    };
    assert(Object.values(checks).every(Boolean), '下载错误路径断言失败', { checks, r });
    const cache = listUpdatesCache();
    ['pk-404.apk', 'pk-404.apk.part', 'pk-badurl.apk', 'pk-badsha.apk', 'pk-nosha.apk', 'pk-nourl.apk'].forEach((n) => assert(!cache.names.includes(n), '不应残留文件 ' + n, cache));
    return { checks, responses: r, cache };
  });

  // ---------------- 8b. P2-12 T2：缺 sha256 拒绝 / 包名不符 / 签名不符（安装前 PackageArchiveInfo 预检） ----------------
  await step('update.t2_fail_closed', 'P2-12 T2 fail-closed：无 sha256/sha256Url 拒绝下载；包名不符 APK → UPDATE_APK_PACKAGE_MISMATCH 删除；签名不符 APK → UPDATE_APK_SIGNATURE_MISMATCH 删除；均不调起安装器', async () => {
    const hitsBefore = hitsOf('/update.apk');
    const r = await cdp.evalJson(`(async () => {
      const base = ${JSON.stringify(BASE)};
      const out = {};
      out.noSha = await window.pkUpdate.downloadAndInstall({ url: base + '/update.apk', fileName: 'pk-t2-nosha.apk' });
      out.noShaHits = null;
      out.wrongPkg = await window.pkUpdate.downloadAndInstall({ url: base + '/wrongpkg.apk', sha256Url: base + '/wrongpkg.apk.sha256', fileName: 'pk-t2-wrongpkg.apk' });
      out.wrongSign = await window.pkUpdate.downloadAndInstall({ url: base + '/wrongsign.apk', sha256Url: base + '/wrongsign.apk.sha256', fileName: 'pk-t2-wrongsign.apk' });
      out.installNoSha = await window.pkUpdate.installDownloaded({ fileName: 'pk-t2-wrongpkg.apk' });
      out.state = await window.pkUpdate.getState();
      return out;
    })()`, { timeoutMs: 120000 });
    assert(r.noSha.code === 'UPDATE_SHA256_REQUIRED' && hitsOf('/update.apk') === hitsBefore, '缺 sha256/sha256Url 应直接 UPDATE_SHA256_REQUIRED 且不下载', { res: r.noSha, hitsBefore, after: hitsOf('/update.apk') });
    assert(r.wrongPkg.code === 'UPDATE_APK_PACKAGE_MISMATCH' && r.wrongPkg.deleted === true, '包名不符 APK 应被 UPDATE_APK_PACKAGE_MISMATCH 拒绝并删除', r.wrongPkg);
    assert(r.wrongSign.code === 'UPDATE_APK_SIGNATURE_MISMATCH' && r.wrongSign.deleted === true, '签名不符 APK 应被 UPDATE_APK_SIGNATURE_MISMATCH 拒绝并删除', r.wrongSign);
    assert(r.installNoSha.code === 'UPDATE_SHA256_REQUIRED' || r.installNoSha.code === 'NO_DOWNLOADED_UPDATE', 'installDownloaded 缺预期哈希/文件应 fail-closed', r.installNoSha);
    assert(isForegroundMain(), '被拒更新不应离开应用界面/调起安装器', activityState());
    const cache = listUpdatesCache();
    ['pk-t2-nosha.apk', 'pk-t2-wrongpkg.apk', 'pk-t2-wrongsign.apk', 'pk-t2-wrongpkg.apk.part', 'pk-t2-wrongsign.apk.part'].forEach((n) => assert(!cache.names.includes(n), '被拒更新不应残留文件 ' + n, cache));
    return { noSha: r.noSha, wrongPkg: r.wrongPkg, wrongSign: r.wrongSign, installNoSha: r.installNoSha, stateAfter: { state: r.state.state, errorCode: r.state.errorCode, phase: r.state.phase }, cache, foreground: isForegroundMain() };
  });

  // ---------------- 9. 正确 sha256Url → 下载 → 校验 → 未授权 → 设置页 ----------------
  await step('update.download_verify_needs_permission', 'downloadAndInstallUpdate（sha256Url 同源文本）：进度事件/耗时/大小/落盘路径 → 校验一致 → 未授权「安装未知应用」→ 返回 needsInstallPermission:true 并打开系统设置页；设备端 sha256sum 比对', async () => {
    const hitsBefore = { apk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256') };
    // 显式确保未授权
    adb('shell', 'appops', 'set', PKG, 'REQUEST_INSTALL_PACKAGES', 'ignore');
    await sleep(250);
    const pre = await cdp.evalJson('window.pkUpdate.getState()');
    assert(pre.canInstallPackages === false, '测试前 canRequestPackageInstalls 应为 false', pre.canInstallPackages);
    const r = await cdp.evalJson(`(async () => {
      const base = ${JSON.stringify(BASE)};
      window.__pkUpdateEvents = [];
      window.pkUpdate.resetProgressStats();
      const t0 = performance.now();
      const res = await window.pkUpdate.downloadAndInstall({
        url: base + '/update.apk',
        sha256Url: base + '/update.apk.sha256',
        fileName: 'pagekin-android-arm64-99.0.0.apk',
      });
      const elapsedMs = Math.round(performance.now() - t0);
      await new Promise(function (r) { setTimeout(r, 400); });
      const state = await window.pkUpdate.getState();
      const stats = window.pkUpdate.getProgressStats();
      return { elapsedMs, res, state, stats, domEvents: window.__pkUpdateEvents.slice() };
    })()`, { timeoutMs: 240000 });
    const x = r.res;
    assert(!x.error, '下载/校验不应失败: ' + (x.error || '') + ' ' + (x.code || ''), x);
    assert(x.needsInstallPermission === true && x.installing === undefined, '未授权时应返回 needsInstallPermission:true（不调起安装器）', x);
    assert(x.settingsLaunched === true && x.settingsAction === 'android.settings.MANAGE_UNKNOWN_APP_SOURCES', '应打开 ACTION_MANAGE_UNKNOWN_APP_SOURCES 设置页', x);
    assert(x.channel === 'github' && x.fileName === 'pagekin-android-arm64-99.0.0.apk' && x.size === apkBytes, '返回文件信息异常', x);
    assert(x.sha256 === apkSha && x.sha256Verified === true && x.cacheHit === false && x.downloadedBytes === apkBytes, 'sha256/大小字段异常', x);
    assert(typeof x.filePath === 'string' && x.filePath.endsWith('/cache/updates/pagekin-android-arm64-99.0.0.apk'), 'filePath 应位于 cacheDir/updates/', x.filePath);
    assert(typeof x.downloadMs === 'number' && typeof x.verifyMs === 'number', 'downloadMs/verifyMs 应为数字', { d: x.downloadMs, v: x.verifyMs });
    assert(hitsOf('/update.apk') === hitsBefore.apk + 1 && hitsOf('/update.apk.sha256') === hitsBefore.sha + 1, '应各下载一次 update.apk 与 .sha256', { hitsBefore, after: { apk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256') } });
    // 进度
    const phases = r.stats.phases || {};
    assert(r.stats.events >= 2 && phases.downloading >= 1 && phases.verifying >= 1 && r.stats.maxPercent === 100, '进度事件应包含 downloading/verifying 且到达 100%', r.stats);
    assert(r.domEvents.length >= 2 && r.domEvents[0].phase === 'downloading' && r.domEvents.some((e) => e.phase === 'verifying'), 'JS 进度监听未收到完整阶段', r.domEvents);
    assert(r.state.state === 'ready' && r.state.phase === 'needs_install_permission' && r.state.needsInstallPermission === true && r.state.installing === false, '状态应为 ready/needs_install_permission', r.state);
    assert(r.state.sha256Actual === apkSha && r.state.sha256Expected === apkSha && r.state.size === apkBytes && r.state.filePath === x.filePath, '状态字段异常', r.state);
    // 设备端文件与哈希
    const cache = listUpdatesCache();
    assert(cache.names.includes('pagekin-android-arm64-99.0.0.apk') && !cache.names.includes('pagekin-android-arm64-99.0.0.apk.part'), 'cache/updates 应有目标文件且无 .part', cache);
    const sha = deviceSha256('cache/updates/pagekin-android-arm64-99.0.0.apk');
    assert(sha.ok && sha.sha256 === apkSha, '设备端 sha256sum 与 mock APK 不一致', sha);
    // 系统设置页证据
    const settings = await waitTop(/MANAGE_UNKNOWN_APP_SOURCES|InstallUnknownApps|ManageUnknownAppSources|com\.android\.settings/i, 5000, '未知来源设置页');
    assert(settings.matched === true, '未检测到系统设置页（ACTION_MANAGE_UNKNOWN_APP_SOURCES）', settings);
    const appops = adb('shell', 'appops', 'get', PKG, 'REQUEST_INSTALL_PACKAGES').out;
    results.environment.settingsPage = { resumed: settings.resumed, focus: settings.focus, ms: settings.ms };
    const back = await pressBackToMain(3);
    assert(back.backToMain === true, '返回键未能从设置页回到应用', back);
    await sleep(300);
    return {
      elapsedMs: r.elapsedMs, downloadMs: x.downloadMs, verifyMs: x.verifyMs, fileName: x.fileName, filePath: x.filePath, size: x.size,
      result: x, stateAfter: { state: r.state.state, phase: r.state.phase, needsInstallPermission: r.state.needsInstallPermission, installing: r.state.installing, sha256Actual: r.state.sha256Actual, sha256Expected: r.state.sha256Expected, size: r.state.size, eventsEmitted: r.state.eventsEmitted },
      progressStats: { events: r.stats.events, phases: r.stats.phases, maxPercent: r.stats.maxPercent, first: r.stats.history[0], last: r.stats.history[r.stats.history.length - 1], historyLen: r.stats.history.length, domEvents: r.domEvents.length },
      deviceCache: cache, deviceSha256: sha, settingsPage: { matched: settings.matched, ms: settings.ms, resumed: settings.resumed, focus: settings.focus }, appopsBeforeBack: appops, backToMain: back,
      hits: { before: hitsBefore, after: { apk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256') } },
    };
  });

  // ---------------- 10. 授予权限 → installDownloadedUpdate 调起系统安装器 ----------------
  await step('update.grant_permission_install', 'appops allow 授予 REQUEST_INSTALL_PACKAGES → canInstallPackages=true → installDownloadedUpdate({}) 不重新下载，经 FileProvider 返回 content:// URI 并调起系统安装器（dumpsys + logcat 证据）→ 返回取消', async () => {
    const grant = adb('shell', 'appops', 'set', PKG, 'REQUEST_INSTALL_PACKAGES', 'allow');
    assert(grant.ok, 'appops set allow 失败: ' + grant.out, grant);
    const can = await waitFor(async () => {
      const s = await cdp.evalJson('window.pkUpdate.getState()');
      return s.canInstallPackages === true ? s : null;
    }, 4000, 150, 'canInstallPackages=true');
    const hitsBefore = { apk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256') };
    const r = await cdp.evalJson(`(async () => {
      const t0 = performance.now();
      const res = await window.pkUpdate.installDownloaded({});
      const elapsedMs = Math.round(performance.now() - t0);
      const state = await window.pkUpdate.getState();
      return { elapsedMs, res, state };
    })()`, { timeoutMs: 120000 });
    const x = r.res;
    assert(x.installing === true, 'installDownloaded 应返回 installing:true', x);
    assert(x.channel === 'github' && x.fileName === 'pagekin-android-arm64-99.0.0.apk' && x.size === apkBytes, '安装返回文件信息异常', x);
    assert(typeof x.uri === 'string' && x.uri.startsWith('content://com.pagekin.shutong.fileprovider/'), '应通过 FileProvider 生成 content:// URI', x.uri);
    assert(x.installPermissionGranted === true && x.needsInstallPermission === false, '已授权应直接调起安装器', x);
    assert(x.cacheHit === true && hitsOf('/update.apk') === hitsBefore.apk && hitsOf('/update.apk.sha256') === hitsBefore.sha, 'installDownloaded 不应重新下载', { hitsBefore, after: { apk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256') } });
    assert(r.state.state === 'installing' && r.state.installing === true && r.state.phase === 'installer_started', '状态应为 installing/installer_started', r.state);
    const inst = await ensureInstallerTop();
    assert(inst.matched === true && /packageinstaller|PackageInstaller/i.test((inst.resumed || '') + ' ' + (inst.focus || []).join(' ')), '未检测到系统安装器 Activity（dumpsys）', { inst, res: x, activity: activityDump().slice(0, 1200) });
    results.environment.installerActivity = { resumed: inst.resumed, focus: inst.focus, ms: inst.ms, viaChooser: inst.viaChooser === true, chooserInfo: inst.chooserInfo || null, installerPackage: x.installerPackage || null };
    const logs = logcatUpdateLines().updateLines.filter((l) => /update installer started/.test(l));
    assert(logs.length >= 1 && /content:\/\/com\.pagekin\.shutong\.fileprovider\//.test(logs[logs.length - 1]), 'logcat 未见 update installer started + FileProvider URI', logs.slice(-3));
    const back = await pressBackToMain(4);
    assert(back.backToMain === true, '返回键未能从系统安装器回到应用', back);
    await sleep(350);
    const stateAfterBack = await cdp.evalJson('window.pkUpdate.getState()');
    return { grant: grant.out, canInstallPackages: can.canInstallPackages, elapsedMs: r.elapsedMs, result: x, stateAfter: { state: r.state.state, phase: r.state.phase, installing: r.state.installing, needsInstallPermission: r.state.needsInstallPermission, cacheHit: r.state.cacheHit }, installerActivity: { matched: inst.matched, ms: inst.ms, direct: inst.direct === true, viaChooser: inst.viaChooser === true, chooserInfo: inst.chooserInfo || null, resumed: inst.resumed, focus: inst.focus }, installerLog: logs.slice(-2), backToMain: back, stateAfterBackToMain: { state: stateAfterBack.state, installing: stateAfterBack.installing, eventsEmitted: stateAfterBack.eventsEmitted }, hits: { before: hitsBefore, after: { apk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256') } } };
  });

  // ---------------- 11. 重复调用下载并安装 → 命中缓存跳过下载 ----------------
  await step('update.cache_reuse', '重复调用 downloadAndInstallUpdate（相同 url/sha256/fileName）：cacheHit:true、服务器 /update.apk 命中数不增加，直接再次调起系统安装器', async () => {
    const hitsBefore = { apk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256') };
    const r = await cdp.evalJson(`(async () => {
      const base = ${JSON.stringify(BASE)};
      window.pkUpdate.resetProgressStats();
      const t0 = performance.now();
      const res = await window.pkUpdate.downloadAndInstall({
        url: base + '/update.apk',
        sha256: ${JSON.stringify(apkSha)},
        fileName: 'pagekin-android-arm64-99.0.0.apk',
      });
      const elapsedMs = Math.round(performance.now() - t0);
      const state = await window.pkUpdate.getState();
      return { elapsedMs, res, state };
    })()`, { timeoutMs: 120000 });
    const x = r.res;
    assert(x.installing === true && x.cacheHit === true, '重复调用应命中缓存并进入安装', x);
    assert(x.sha256 === apkSha && x.sha256Verified === true && x.downloadedBytes === apkBytes, '缓存命中校验信息异常', x);
    assert(hitsOf('/update.apk') === hitsBefore.apk && hitsOf('/update.apk.sha256') === hitsBefore.sha, '缓存命中不应再次请求 mock 服务器', { hitsBefore, after: { apk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256') } });
    const inst = await ensureInstallerTop();
    assert(inst.matched === true && /packageinstaller|PackageInstaller/i.test((inst.resumed || '') + ' ' + (inst.focus || []).join(' ')), '缓存复用后未检测到系统安装器 Activity', inst);
    const back = await pressBackToMain(4);
    assert(back.backToMain === true, '返回键未能从系统安装器回到应用', back);
    await sleep(300);
    return { elapsedMs: r.elapsedMs, result: x, stateAfter: { state: r.state.state, installing: r.state.installing, cacheHit: r.state.cacheHit, eventsEmitted: r.state.eventsEmitted }, installerActivity: { matched: inst.matched, ms: inst.ms, direct: inst.direct === true, viaChooser: inst.viaChooser === true, chooserInfo: inst.chooserInfo || null, resumed: inst.resumed, focus: inst.focus }, backToMain: back, hits: { before: hitsBefore, after: { apk: hitsOf('/update.apk'), sha: hitsOf('/update.apk.sha256') } } };
  });
  } else {
    await step('update.play_short_circuit', 'play 渠道构建：downloadAndInstall/installDownloaded 均 storeManaged 短路，无下载无安装器无进度事件', async () => {
      const before = { total: hits.length, apk: hitsOf('/update.apk') };
      const r = await cdp.evalJson(`(async () => {
        const base = ${JSON.stringify(BASE)};
        window.pkUpdate.resetProgressStats();
        const d = await window.pkUpdate.downloadAndInstall({ url: base + '/update.apk', fileName: 'play-build-should-not-download.apk' });
        const i = await window.pkUpdate.installDownloaded({});
        await new Promise(function (r) { setTimeout(r, 300); });
        return { d, i, state: await window.pkUpdate.getState(), stats: window.pkUpdate.getProgressStats() };
      })()`);
      assert(r.d.channel === 'play' && r.d.storeManaged === true, 'play 构建默认 downloadAndInstall 应返回 storeManaged', r.d);
      assert(r.i.channel === 'play' && r.i.storeManaged === true, 'play 构建 installDownloaded 应返回 storeManaged', r.i);
      assert(hits.length === before.total && hitsOf('/update.apk') === before.apk, 'play 渠道不应请求 mock 下载地址', { before, after: { total: hits.length, apk: hitsOf('/update.apk') } });
      assert(r.state.configuredChannel === 'play' && r.state.state === 'idle', 'play 构建状态应保持 idle 且 configuredChannel=play', { state: r.state.state, configuredChannel: r.state.configuredChannel });
      assert(r.state.eventsEmitted === 0 && r.stats.events === 0, 'play 渠道不应产生进度事件', { emitted: r.state.eventsEmitted, events: r.stats.events });
      assert(isForegroundMain(), 'play 渠道不应离开应用界面', activityState());
      const cache = listUpdatesCache();
      assert(!cache.names.some((n) => /play-build-should-not-download/.test(n)), 'play 渠道不应落盘文件', cache);
      return { result: { download: r.d, install: r.i }, state: { state: r.state.state, configuredChannel: r.state.configuredChannel, eventsEmitted: r.state.eventsEmitted, canInstallPackages: r.state.canInstallPackages }, statsEvents: r.stats.events, hitsBefore: before, hitsAfter: { total: hits.length, apk: hitsOf('/update.apk') }, cache, foreground: isForegroundMain() };
    });
  }

  // ---------------- 12. Manifest / APK 静态校验 ----------------
  await step('update.manifest_static', 'Manifest/APK 静态校验：渠道权限集合（github 7 项含 REQUEST_INSTALL_PACKAGES / play 6 项无）、FileProvider + file_paths updates、<queries>、update-shim.js 已打包且与 www 一致', async () => {
    assert(fs.existsSync(APK_FILE), 'APK 不存在: ' + APK_FILE);
    const buf = fs.readFileSync(APK_FILE);
    const sha = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
    let badging = '';
    let xmltree = '';
    try {
      badging = execFileSync(AAPT2, ['dump', 'badging', APK_FILE], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
      xmltree = execFileSync(AAPT2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', APK_FILE], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
    } catch (e) {
      throw new Error('aapt2 执行失败: ' + String(e.message || e).slice(0, 300));
    }
    const permissions = Array.from(new Set((badging.match(/uses-permission: name='([^']+)'/g) || []).map((s) => s.replace(/^uses-permission: name='/, '').replace(/'$/, '')))).sort();
    const basePermissions = [
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
      'android.permission.INTERNET',
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.WAKE_LOCK',
      'com.pagekin.shutong.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION',
    ];
    const expectedPermissions = (EXPECT_CHANNEL === 'play' ? basePermissions : basePermissions.concat(['android.permission.REQUEST_INSTALL_PACKAGES'])).sort();
    assert(deepEqual(permissions, expectedPermissions), 'APK 权限集合与渠道不符', { permissions, expectedPermissions, expectChannel: EXPECT_CHANNEL });
    const hasInstallPermDecl = /uses-permission: name='android\.permission\.REQUEST_INSTALL_PACKAGES'/.test(badging);
    const manifest = {
      fileProvider: /androidx\.core\.content\.FileProvider/.test(xmltree),
      fileProviderAuthorities: /authorities\(0x01010018\)="com\.pagekin\.shutong\.fileprovider"/.test(xmltree),
      fileProviderPathsMeta: /android\.support\.FILE_PROVIDER_PATHS/.test(xmltree),
      exportedFalse: /exported\(0x01010010\)=false/.test(xmltree),
      queriesBlock: /E: queries/.test(xmltree),
      packageArchiveMime: /application\/vnd\.android\.package-archive/.test(xmltree),
      requestInstallPermission: hasInstallPermDecl,
    };
    assert(manifest.fileProvider && manifest.fileProviderAuthorities && manifest.fileProviderPathsMeta && manifest.exportedFalse, 'FileProvider 声明异常', manifest);
    assert(manifest.queriesBlock && manifest.packageArchiveMime, '<queries> 安装器可见性声明缺失', manifest);
    if (EXPECT_CHANNEL === 'play') assert(manifest.requestInstallPermission === false, 'play 渠道 APK 不应声明 REQUEST_INSTALL_PACKAGES', permissions);
    else assert(manifest.requestInstallPermission === true, 'github 渠道 APK 应声明 REQUEST_INSTALL_PACKAGES', permissions);
    const filePaths = fs.readFileSync(path.join(ANDROID_DIR, 'app', 'src', 'main', 'res', 'xml', 'file_paths.xml'), 'utf8');
    assert(/<cache-path\s+name="updates"\s+path="updates\/"\s*\/>/.test(filePaths), 'file_paths.xml 缺少 updates cache-path', filePaths);
    const zipList = execFileSync('tar', ['-tf', APK_FILE], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 }).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    assert(zipList.includes('assets/public/update-shim.js'), 'APK assets 缺少 update-shim.js', zipList.filter((z) => /update-shim|index\.html/.test(z)));
    const wwwShim = fs.readFileSync(path.join(ROOT, 'www', 'update-shim.js'));
    const assetShim = execFileSync('tar', ['-xOf', APK_FILE, 'assets/public/update-shim.js'], { timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
    assert(crypto.createHash('sha256').update(wwwShim).digest('hex') === crypto.createHash('sha256').update(assetShim).digest('hex'), 'APK 内 update-shim.js 与 www/update-shim.js 不一致');
    const pluginSrc = fs.readFileSync(path.join(ANDROID_DIR, 'app', 'src', 'main', 'java', 'com', 'pagekin', 'shutong', 'PagekinPlatformPlugin.java'), 'utf8');
    const gradleSrc = fs.readFileSync(path.join(ANDROID_DIR, 'app', 'build.gradle'), 'utf8');
    const sourceChecks = {
      pluginHasMethods: ['checkForUpdate', 'downloadAndInstallUpdate', 'installDownloadedUpdate', 'getUpdateState'].every((m) => new RegExp('public void ' + m + '\\(').test(pluginSrc)),
      pluginUrlPolicy: /checkUpdateUrl/.test(pluginSrc) && /isLoopbackHost/.test(pluginSrc) && /"https"\.equals\(proto\)/.test(pluginSrc),
      pluginChannelGate: /"play"\.equals\(channel\)/.test(pluginSrc) && /res\.put\("storeManaged", true\)/.test(pluginSrc) && /BuildConfig\.UPDATE_CHANNEL/.test(pluginSrc),
      pluginInstallPermissionFlow: /Settings\.ACTION_MANAGE_UNKNOWN_APP_SOURCES/.test(pluginSrc) && /canRequestPackageInstalls\(\)/.test(pluginSrc) && /needsInstallPermission/.test(pluginSrc),
      pluginFileProviderInstall: /FileProvider\.getUriForFile/.test(pluginSrc) && /application\/vnd\.android\.package-archive/.test(pluginSrc) && /FLAG_GRANT_READ_URI_PERMISSION/.test(pluginSrc),
      pluginSha256: /MessageDigest\.getInstance\("SHA-256"\)/.test(pluginSrc) && /UPDATE_SHA256_MISMATCH/.test(pluginSrc),
      pluginT2FailClosed: /UPDATE_SHA256_REQUIRED/.test(pluginSrc) && /effectiveUpdateChannel\(\)/.test(pluginSrc) && /UPDATE_MAX_DOWNLOAD_BYTES/.test(pluginSrc) && /DOWNLOAD_TOO_LARGE/.test(pluginSrc),
      pluginApkVerify: /getPackageArchiveInfo/.test(pluginSrc) && /GET_SIGNING_CERTIFICATES/.test(pluginSrc) && /UPDATE_APK_PACKAGE_MISMATCH/.test(pluginSrc) && /UPDATE_APK_SIGNATURE_MISMATCH/.test(pluginSrc) && /verifyUpdateApk/.test(pluginSrc),
      pluginProgress: /notifyListeners\("updateProgress"/.test(pluginSrc),
      gradleChannel: /buildConfigField "String", "UPDATE_CHANNEL"/.test(gradleSrc) && /findProperty\('pagekinChannel'\)/.test(gradleSrc) && /addStaticManifestFile\('src\/play\/AndroidManifest\.xml'\)/.test(gradleSrc),
      playManifestOverlay: fs.existsSync(path.join(ANDROID_DIR, 'app', 'src', 'play', 'AndroidManifest.xml')) && /tools:node="remove"/.test(fs.readFileSync(path.join(ANDROID_DIR, 'app', 'src', 'play', 'AndroidManifest.xml'), 'utf8')),
    };
    assert(Object.values(sourceChecks).every(Boolean), '源码静态检查存在失败项', sourceChecks);
    results.meta.apkBytes = buf.length;
    results.meta.apkSha256 = sha;
    return {
      apkPath: APK_FILE, apkBytes: buf.length, apkMiB: round1(buf.length / 1048576), apkSha256: sha,
      expectChannel: EXPECT_CHANNEL, permissions, expectedPermissions, hasInstallPermDecl, manifest, filePaths,
      updateShim: { inApk: true, assetSha256: crypto.createHash('sha256').update(assetShim).digest('hex'), wwwSha256: crypto.createHash('sha256').update(wwwShim).digest('hex') },
      sourceChecks,
      package: (badging.match(/package: name='([^']+)'/) || [])[1] || null,
      versionName: (badging.match(/versionName='([^']+)'/) || [])[1] || null,
      nativeCode: (badging.match(/native-code: (.+)/) || [])[1] || null,
    };
  });

  // ---------------- 13. logcat 健康 ----------------
  await step('update.logcat_health', 'logcat 健康：无 FATAL / 无 updateProgress 通知失败；关键更新日志齐全（check/download/sha256 mismatch/needs permission/installer started）', async () => {
    const lc = logcatUpdateLines();
    const joined = lc.updateLines.join('\n');
    let checks;
    if (EXPECT_CHANNEL === 'play') {
      checks = {
        noFatal: lc.fatalLines.length === 0,
        noNotifyFailed: lc.notifyFailed.length === 0,
        checkAvailable: /update check: updateAvailable=true/.test(joined),
        noDownloadOrInstaller: !/update download start|update download complete|update installer started|update needs install permission/.test(joined),
      };
    } else {
      checks = {
        noFatal: lc.fatalLines.length === 0,
        noNotifyFailed: lc.notifyFailed.length === 0,
        checkAvailable: /update check: updateAvailable=true/.test(joined),
        checkNoAsset: /update check: NO_ANDROID_ASSET/.test(joined),
        downloadStart: /update download start url=http:\/\/127\.0\.0\.1:8790\/update\.apk/.test(joined),
        downloadComplete: /update download complete/.test(joined),
        sha256Ok: /update sha256 ok sha256=[0-9a-f]{64}/.test(joined),
        sha256Mismatch: /update sha256 mismatch expected=0{64} actual=[0-9a-f]{64}/.test(joined),
        needsPermission: /update needs install permission; settingsLaunched=true/.test(joined),
        installerStarted: /update installer started uri=content:\/\/com\.pagekin\.shutong\.fileprovider\//.test(joined),
        cacheHit: /update cache hit/.test(joined),
      };
    }
    assert(Object.values(checks).every(Boolean), 'logcat 健康/关键更新日志断言失败', { checks, fatal: lc.fatalLines, notifyFailed: lc.notifyFailed, tail: lc.updateLines.slice(-15) });
    return { checks, updateLogLineCount: lc.updateLines.length, updateLogsTail: lc.updateLines.slice(-14) };
  });

  // 保持应用在前台
  try {
    if (!isForegroundMain()) {
      amStartW();
      await sleep(800);
    }
  } catch (_) {}
}

(async () => {
  try {
    await main();
  } catch (e) {
    console.error('\n[FATAL] ' + ((e && e.stack) || e));
    results.fatal = String((e && e.stack) || e).slice(0, 3000);
  } finally {
    if (cdp) { try { cdp.close(); } catch (_) {} }
    try { adb('reverse', '--remove', 'tcp:' + MOCK_PORT); } catch (_) {}
    if (mockServer) {
      try {
        for (const s of heldSockets) { try { s.destroy(); } catch (_) {} }
        await new Promise((r) => { try { mockServer.close(() => r()); } catch (_) { r(); } });
      } catch (_) {}
    }
    results.meta.finishedAt = nowIso();
    results.meta.mockHits = hits.reduce((acc, h) => { acc[h.path] = (acc[h.path] || 0) + 1; return acc; }, {});
    const passed = results.tests.filter((t) => t.pass).length;
    const failed = results.tests.filter((t) => !t.pass).length;
    results.summary = { total: results.tests.length, passed, failed, allPassed: failed === 0 && !results.fatal, failedIds: results.tests.filter((t) => !t.pass).map((t) => t.id) };
    save();
    console.log('\n===== SUMMARY =====');
    console.log(JSON.stringify(results.summary, null, 1));
    console.log('results written to ' + OUT_FILE);
    process.exitCode = failed > 0 || results.fatal ? 1 : 0;
    // 确保 mock 挂起连接清理后进程退出
    setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
  }
})();
