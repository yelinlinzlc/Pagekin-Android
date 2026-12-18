'use strict';

/*
 * 书童 Pagekin · P2-2b 设备端真实宿主自动化验收脚本
 * - 设备：仅 MEmu 127.0.0.1:21503（Android 9 / API 28 / x86_64 / WebView 104 / Node 24.5.0-capawesome.1）
 * - 覆盖：
 *   1) 原型 UI（30 屏/字体/7 个 aiNovelAPI 方法）+ page reload 无 JS 报错与 ipc:handshake 重连
 *   2) 真实 pagekin-host 运行时启动：Node 24.5 / sqlite 3.50.3 / 328 通道（305 上游 + 23 host:*）/ 真实路径 /
 *      httpProxyCompat=polyfilled / 真实 Android Keystore 主密钥（android_keystore_cached_aes256gcm）
 *   3) 真实上游通道：startup:get-state、config:get/set（含 proxy 启用/恢复）、writing-stats:read、llm:list-models、
 *      llm:get-default-model、prompt:load-global、skills:list-user、model-provider-resource:open 业务失败封套、window:minimize
 *   4) 桥接契约：host:echo 语义、失败封套透传、错误码（UNKNOWN_CHANNEL/INVALID_CHANNEL/脱敏/带 code）、
 *      1MB 中文往返 SHA-256、20 并发 id 关联、window:close-requested 真实上游事件推送 + resolve-close cancel
 *   5) 真实 SQLite 项目：host:create-project（迁移 0→13：55 表 + 4 视图 + WAL + integrity ok + FK 0）、
 *      ProjectCoreRepository / DraftRepository 写读（v1/v2、正文更新、listAll 仅元数据）
 *   6) 真机原生协同：getDeviceInfo、Android Keystore encrypt/decrypt + getOrCreateMasterKey 指纹、
 *      前台服务 startForegroundTask/stopForegroundTask、返回键分层（hub 抽屉 → keyevent 4 关闭）
 *   7) force-stop 重启后（新 Node 进程）：上游 config 持久化、同一 globalGeneration、项目重新 host:open-project、
 *      project_core 与草稿仍在、同一主密钥指纹（created=false）、重启前原生密文可解、主密钥后端仍为真机 Keystore
 *   8) APK 产物：大小/SHA-256/aapt2 badging/权限/APK assets 包含全部 nodejs 文件（含 node_modules/better-sqlite3）
 *   9) logcat 健康检查：无 FATAL、无 host uncaughtException/hostBootFailed、仅预期 ExperimentalWarning
 * - 结果写入 app/build-output/host-e2e-results.json（summary 通过/失败）
 *
 * 运行：node tools/host-e2e.js   （宿主 Node >= 22，内置 WebSocket/fetch）
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build-output');
const OUT_FILE = process.env.PK_RESULTS_FILE ? path.resolve(process.env.PK_RESULTS_FILE) : path.join(OUT_DIR, 'host-e2e-results.json');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const AAPT2 = process.env.AAPT2 || 'D:\\android-sdk\\build-tools\\37.0.0\\aapt2.exe';
const SERIAL = process.env.PK_SERIAL || '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const CDP_PORT = Number(process.env.CDP_PORT || 9227);
const APK_FILE = process.env.PK_APK_FILE ? path.resolve(process.env.PK_APK_FILE) : path.join(OUT_DIR, 'pagekin-dev-shell-debug.apk');
const HOST_DATA_DIR_CANONICAL = '/data/data/' + PKG + '/files';
const EXPECTED_KEYSTORE_BACKEND = 'android_keystore_cached_aes256gcm';
const EXPECTED_TEST_KEYSTORE_BACKEND = 'test_keystore_aes256gcm_deterministic_v1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const round1 = (n) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------------------
// 基础设施：adb / CDP / 断言 / 结果
// ---------------------------------------------------------------------------
function adb(...args) {
  try {
    const out = execFileSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', timeout: 60000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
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
function runAsSh(script) {
  if (script.includes("'")) throw new Error('runAsSh script must not contain single quotes: ' + script);
  return adbOk('shell', "run-as " + PKG + " sh -c '" + script + "'");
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
async function waitForTarget(pid, timeoutMs = 25000) {
  forwardCdp(pid);
  return await waitFor(async () => {
    const list = await httpGetJson('http://127.0.0.1:' + CDP_PORT + '/json');
    if (!Array.isArray(list)) return null;
    return list.find((t) => t.type === 'page' && /localhost/.test(t.url || '')) || null;
  }, timeoutMs, 250, 'WebView CDP target (pid ' + pid + ')');
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.events = [];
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
        return;
      }
      if (m.method) {
        this.events.push({ method: m.method, params: m.params, at: Date.now() });
        if (this.events.length > 1500) this.events.shift();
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
    apkPath: APK_FILE,
    apkBytes: null,
    apkSha256: null,
  },
  environment: {},
  state: {},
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
// 应用生命周期辅助
// ---------------------------------------------------------------------------
let cdp = null;
let pid = '';

async function waitAppReady(c, timeoutMs = 25000) {
  return await waitFor(async () => {
    const s = await c.evaluate("JSON.stringify({ ready: !!(window.__pkBridge && window.__pkBridge.isReady()), ui: !!(document.querySelector('#root') && document.querySelector('#root').children.length > 0 && !!document.querySelector('.stage-shell') && (document.body.innerText || '').length > 20), hasApi: typeof window.aiNovelAPI, hasBridge: !!window.__pkBridge, screen: window.PK && window.PK.state ? window.PK.state.screen : null })");
    const o = JSON.parse(s);
    return o.ready && o.ui && o.hasApi === 'object' && o.hasBridge ? o : null;
  }, timeoutMs, 200, '桥接 ready + 原型 UI 渲染');
}
function collectErrors(c, fromIndex) {
  const exceptions = [];
  const consoleErrors = [];
  const nativeBridgeRejections = [];
  const logErrors = [];
  for (let i = fromIndex; i < c.events.length; i++) {
    const e = c.events[i];
    if (e.method === 'Runtime.exceptionThrown') {
      const d = e.params && e.params.exceptionDetails || {};
      exceptions.push({ text: d.text || null, url: d.url || null, line: d.lineNumber, column: d.columnNumber, desc: d.exception && (d.exception.description || d.exception.value) || null });
    } else if (e.method === 'Runtime.consoleAPICalled' && e.params && e.params.type === 'error') {
      const rawArgs = (e.params.args || []).map((a) => ({
        type: a.type, subtype: a.subtype || null, className: a.className || null,
        value: a.value !== undefined ? a.value : undefined,
        description: a.description ? String(a.description).slice(0, 400) : null,
      }));
      const txt = rawArgs.map((a) => (a.value !== undefined ? String(a.value) : (a.description || a.className || a.type))).join(' ');
      const isNativeBridgeRejection = rawArgs.length === 1 && rawArgs[0].type === 'object' && !rawArgs[0].subtype;
      const rec = { text: txt.slice(0, 600), args: rawArgs, at: e.at };
      if (isNativeBridgeRejection) nativeBridgeRejections.push(rec);
      else consoleErrors.push(rec);
    } else if (e.method === 'Log.entryAdded' && e.params && e.params.entry && e.params.entry.level === 'error') {
      const en = e.params.entry;
      logErrors.push({ source: en.source, text: String(en.text || '').slice(0, 400), url: en.url || null });
    }
  }
  return { exceptions, consoleErrors, nativeBridgeRejections, logErrors };
}
function parseFocus() {
  const raw = adbOk('shell', 'dumpsys', 'window', 'windows');
  const lines = String(raw || '').split(/\r?\n/).filter((l) => /mCurrentFocus|mFocusedApp/.test(l));
  return lines.map((l) => l.trim().slice(0, 260));
}
function resumedLine() {
  const raw = adbOk('shell', 'dumpsys', 'activity', 'activities');
  const m = raw.match(/mResumedActivity:.*/);
  return m ? m[0].trim() : null;
}
function isForegroundMain() {
  const res = resumedLine() || '';
  const focus = parseFocus().join(' ');
  return /com\.pagekin\.shutong\/\.MainActivity/.test(res) && /com\.pagekin\.shutong\/\.MainActivity/.test(focus);
}
function appTagLogcat() {
  return adb('logcat', '-d', '-s', 'NodejsPlugin:V', 'PagekinPlatformPlugin:I', 'PagekinMain:I').out;
}
function hostLogLines(raw) {
  return String(raw || '').split(/\r?\n/).filter((l) => l.includes('NodejsPlugin') && l.includes('[host]'));
}
function parseHostStartup(raw) {
  const lines = hostLogLines(raw);
  const startupLine = lines.filter((l) => l.includes('host runtime 启动完成')).pop();
  if (!startupLine) return null;
  const idx = startupLine.indexOf('{');
  try { return JSON.parse(startupLine.slice(idx)); } catch (_) { return { raw: startupLine.slice(idx).slice(0, 1200) }; }
}
function logcatErrors(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const nodeLines = lines.filter((l) => l.includes('NodejsPlugin'));
  const eLines = nodeLines.filter((l) => /\sE NodejsPlugin:/.test(l));
  // 预期噪声：Node ExperimentalWarning、慢调用日志、以及负向用例故意触发的上游脱敏/缺失错误（含其多行 stack 续行）
  const INTENTIONAL_HEADER = /\[AI Novel IPC\] host:(throw|echo 返回未登记的失败|draft-get 抛出未登记的错误)|ExperimentalWarning: SQLite|trace-warnings|\[ipc-slow\]|\[event-loop-lag\]/;
  const CONTINUATION = /E NodejsPlugin:\s+(at |success:|failure:|extra:|note:|\}|\)|\[|code:)/;
  const nodeErrors = [];
  const intentionalNodeLogs = [];
  for (const l of eLines) {
    if (INTENTIONAL_HEADER.test(l) || CONTINUATION.test(l)) intentionalNodeLogs.push(l);
    else nodeErrors.push(l);
  }
  const hostErrors = hostLogLines(raw).filter((l) => /uncaughtException|hostBootFailed|unhandledRejection|宿主启动失败|bridge:node-error/.test(l));
  const fatal = adb('logcat', '-d').out.split(/\r?\n/).filter((l) => /FATAL EXCEPTION|AndroidRuntime: (Shutting down|FATAL)|process has died|libnode.*crash|SIGSEGV/.test(l) && /pagekin|shutong|NodejsPlugin|libnode|node/i.test(l));
  return { nodeErrors, hostErrors, fatal, intentionalNodeLogCount: intentionalNodeLogs.length };
}

async function coldStart() {
  adb('shell', 'am', 'force-stop', PKG);
  await sleep(900);
  adb('logcat', '-c');
  const launch = amStartW();
  pid = await waitFor(() => getPid() || null, 10000, 120, '应用进程启动');
  forwardCdp(pid);
  const target = await waitForTarget(pid, 25000);
  if (cdp) { try { cdp.close(); } catch (_) {} }
  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.connect();
  await waitAppReady(cdp, 25000);
  return { launch, pid, target: { url: target.url, title: target.title } };
}

async function restartApp() {
  const beforePid = pid;
  adbOk('shell', 'am', 'force-stop', PKG);
  await sleep(900);
  const pidGone = getPid();
  assert(pidGone === '', 'force-stop 后进程仍存在: ' + pidGone, { beforePid, pidGone });
  cdp.close();
  const launch = amStartW();
  const newPid = await waitFor(() => getPid() || null, 10000, 120, 'force-stop 后重启进程');
  assert(newPid !== beforePid, '重启后 PID 未变化', { beforePid, newPid });
  pid = newPid;
  forwardCdp(pid);
  const target = await waitForTarget(pid, 25000);
  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.connect();
  await waitAppReady(cdp, 25000);
  return { beforePid, newPid, pidGone, launch };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const nonce = 'p22b-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
  const projectName = '烟雨楼-' + nonce;
  results.state.nonce = nonce;
  results.state.projectName = projectName;
  save();

  const cold = await coldStart();
  results.environment.coldStart = { pid: cold.pid, amStart: cold.launch, target: cold.target };
  results.meta.pid = cold.pid;
  const initialPage = await cdp.evalJson('(() => ({ bridge: window.__pkBridge.info(), nav: performance.getEntriesByType("navigation")[0] ? { domInteractive: Math.round(performance.getEntriesByType("navigation")[0].domInteractive), domContentLoadedEventEnd: Math.round(performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd), loadEventEnd: Math.round(performance.getEntriesByType("navigation")[0].loadEventEnd) } : null, href: location.href, ua: navigator.userAgent }))()');
  results.environment.coldStart.bridgeInfo = initialPage.bridge;
  results.environment.coldStart.navigation = initialPage.nav;
  results.environment.coldStart.href = initialPage.href;
  results.environment.coldStart.ua = initialPage.ua;

  // ---------------- 1. 上游真实 React 移动 UI + 7 方法 + 桥接就绪 ----------------
  await step('ui.render', '真实上游 React 移动书房渲染（.stage-shell[data-mobile=true] / 页内品牌行 + 移动顶栏去重 / 底部导航 书房·运行·设置 / PK Mobile 子集字体）、window.aiNovelAPI 7 个方法齐全、桥接 ready（328 通道）', async () => {
    const ui = await cdp.evalJson(`(async () => {
      try { await document.fonts.ready; } catch (_) {}
      const shell = document.querySelector('.stage-shell');
      const topbar = document.querySelector('.stage-shell > .pk-m-topbar');
      const faces = {};
      for (const fam of ['PK Mobile Serif', 'PK Mobile Sans', 'Noto Serif SC', 'Noto Sans SC']) {
        try { faces[fam] = document.fonts.check('16px "' + fam + '"'); } catch (_) { faces[fam] = null; }
      }
      return {
        title: document.title,
        lang: document.documentElement.lang,
        viewport: { w: innerWidth, h: innerHeight },
        shellAttrs: shell ? Array.from(shell.attributes).map((a) => a.name + '=' + a.value).join(' ') : null,
        mobile: shell && shell.getAttribute('data-mobile'),
        library: shell && shell.getAttribute('data-library'),
        libHome: shell && shell.getAttribute('data-pk-lib-home'),
        topbarDisplay: topbar ? getComputedStyle(topbar).display : null,
        brandText: (document.querySelector('.pk-ml-top')?.innerText || document.querySelector('.pk-ml-brand')?.innerText || '').replace(/\\s+/g, ' ').trim(),
        bottomNav: (document.querySelector('.pk-m-bottomnav')?.innerText || '').replace(/\\s+/g, ' ').trim(),
        bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 700),
        mobileClassCount: document.querySelectorAll('[class*="pk-m-"]').length,
        fontStatus: document.fonts ? document.fonts.status : null,
        fontCount: document.fonts ? document.fonts.size : null,
        fontFaces: faces,
        hasPrototypePK: typeof window.PK !== 'undefined',
        apiType: typeof window.aiNovelAPI,
        apiMethods: window.aiNovelAPI ? ['invoke','on','once','send','setZoomLevel','setZoomFactor','getZoomLevel'].filter(k => typeof window.aiNovelAPI[k] === 'function') : [],
        bridgeVersion: window.__pkBridge && window.__pkBridge.version,
        bridgeProtocol: window.__pkBridge && window.__pkBridge.protocol,
        bridgeReady: window.__pkBridge && window.__pkBridge.isReady(),
        nodeHost: window.__pkBridge && window.__pkBridge.getNodeInfo() ? window.__pkBridge.getNodeInfo().host : null,
        nodeChannels: window.__pkBridge && window.__pkBridge.getNodeInfo() ? window.__pkBridge.getNodeInfo().channels : null,
        scripts: Array.from(document.scripts).map(s => s.getAttribute('src')).filter(Boolean),
      };
    })()`);
    assert(ui.title === '书童 Pagekin' && ui.lang === 'zh-CN', '页面标题/语言不符', ui);
    assert(ui.viewport.w === 480 && ui.viewport.h === 830, '视口应为 480×830', ui.viewport);
    assert(ui.mobile === 'true' && ui.library === 'true' && /data-mobile=true/.test(ui.shellAttrs || ''), '上游移动壳未生效', ui.shellAttrs);
    assert(ui.hasPrototypePK === false, '不应再加载原型 UI（window.PK 仍存在）', ui.hasPrototypePK);
    assert(ui.topbarDisplay === 'none' && ui.libHome === 'true', '书房根页应隐藏重复移动顶栏（data-library-home / compat 兜底）', { topbarDisplay: ui.topbarDisplay, libHome: ui.libHome });
    assert(/书童/.test(ui.brandText) && /Pagekin/.test(ui.brandText), '书房页内品牌行未渲染', ui.brandText);
    assert(ui.bottomNav.replace(/\s+/g, '') === '书房运行设置', '底部导航应为 书房/运行/设置', ui.bottomNav);
    assert(ui.bodyText.includes('写哪一部') || ui.bodyText.includes('书架还是空的'), '书房内容未渲染', ui.bodyText);
    assert(ui.mobileClassCount >= 12, '移动组件类数量不足: ' + ui.mobileClassCount, ui.mobileClassCount);
    assert(ui.fontStatus === 'loaded' && ui.fontCount >= 10 && ui.fontFaces['PK Mobile Serif'] === true && ui.fontFaces['PK Mobile Sans'] === true, 'PK Mobile 子集字体未加载', ui.fontFaces);
    assert(ui.fontFaces['Noto Serif SC'] === false && ui.fontFaces['Noto Sans SC'] === false, '预期全量 TTF 未部署（回退系统字体）', ui.fontFaces);
    assert(ui.apiType === 'object' && deepEqual(ui.apiMethods, ['invoke', 'on', 'once', 'send', 'setZoomLevel', 'setZoomFactor', 'getZoomLevel']), 'aiNovelAPI 方法不齐', ui);
    assert(ui.scripts[0] === './compat/upstream-back.js' && ui.scripts[1] === './bridge-shim.js', '脚本顺序应为 upstream-back → bridge-shim → module', ui.scripts);
    assert(ui.bridgeReady === true && ui.bridgeVersion === '0.1.0' && ui.bridgeProtocol === 1, '__pkBridge 未就绪', ui);
    assert(ui.nodeHost === 'pagekin-host-entry' && ui.nodeChannels === 328, '桥接 ready 应来自真实 pagekin-host（328 通道），实际 host=' + ui.nodeHost + ' channels=' + ui.nodeChannels, ui);
    return ui;
  });

  // ---------------- 2. 真实宿主运行时启动信息 ----------------
  await step('host.boot', '真实 pagekin-host 运行时启动：Node 24.5 / SQLite 3.50.3 / 328 通道（305 上游 + 23 host:*）/ 真实 Keystore / polyfilled 代理兼容', async () => {
    const r = await cdp.evalJson(`(async () => {
      const ping = await window.aiNovelAPI.invoke('host:ping');
      const info = await window.aiNovelAPI.invoke('host:runtime-info');
      const diag = await window.aiNovelAPI.invoke('host:diagnostics');
      const warnings = await window.aiNovelAPI.invoke('host:shim-warnings');
      const pb = window.__pkBridge.info();
      return { ping, info, diag, warnings, pb };
    })()`, { timeoutMs: 20000 });
    results.state.globalGeneration = r.info && typeof r.info.globalGeneration === 'string' ? r.info.globalGeneration : null;
    assert(r.ping && r.ping.ok === true, 'host:ping 失败', r.ping);
    assert(/^v24\.5\./.test(r.ping.node), '设备 Node 版本应为 v24.5.x，实际 ' + r.ping.node, r.ping);
    assert(r.ping.platform === 'android' && r.info.arch === 'x64', '平台/架构异常', { pingPlatform: r.ping.platform, infoArch: r.info && r.info.arch });
    assert(r.ping.dataDir === HOST_DATA_DIR_CANONICAL, '宿主 dataDir 应为规范化真实路径 ' + HOST_DATA_DIR_CANONICAL + '，实际 ' + r.ping.dataDir, r.ping);
    assert(String(r.ping.pid) === String(pid), 'Node pid 与应用 pid 不一致', { pingPid: r.ping.pid, adbPid: pid });
    assert(String(r.ping.sqlite) === '3.50.3', 'node:sqlite 版本异常: ' + r.ping.sqlite, r.ping);
    assert(r.info.ok === true && r.info.protocol === 1 && r.info.version === '0.2.0' && r.info.schemaVersion === 13, 'host:runtime-info 头部异常', r.info);
    assert(r.info.channels.total === 328 && r.info.channels.upstream === 305 && r.info.channels.test === 23, '通道数应为 328=305+23', r.info.channels);
    assert(r.info.channels.upstreamChannels.includes('config:get') && r.info.channels.upstreamChannels.includes('startup:get-state') && r.info.channels.upstreamChannels.includes('llm:list-models'), '缺少真实上游通道', r.info.channels.upstreamChannels);
    for (const ch of ['project:create', 'project:open', 'project:recent-list', 'project:overview-current', 'db:project-core-get', 'db:project-core-update', 'db:blueprint-upsert', 'db:blueprint-get-all', 'db:draft-create', 'db:draft-update-content', 'db:draft-get-full', 'db:character-get-all', 'fs:read-json', 'fs:write-json', 'unsaved-edits:read']) {
      assert(r.info.channels.upstreamChannels.includes(ch), '缺少 P2-5a 上游通道 ' + ch, r.info.channels.upstreamChannels.length);
    }
    for (const ch of ['generation:prepare-draft-context', 'generation:begin', 'generation:execute', 'generation:cancel', 'generation:commit-draft', 'generation:list', 'generation:compose-visible', 'generation:read', 'llm:save-model', 'llm:set-default-model', 'llm:test-connection', 'llm:discover-models', 'character-proposal:stage', 'editor-inline:begin']) {
      assert(r.info.channels.upstreamChannels.includes(ch), '缺少 P2-6b 上游通道 ' + ch, r.info.channels.upstreamChannels.length);
    }
    assert(r.info.channels.testChannels.includes('host:create-project') && r.info.channels.testChannels.includes('host:echo') && r.info.channels.testChannels.includes('host:dialog-queue'), '缺少 host:* 适配通道', r.info.channels.testChannels);
    assert(typeof r.info.globalGeneration === 'string' && /^[a-f0-9-]{36}$/.test(r.info.globalGeneration) && r.info.blockedCode === null, 'globalGeneration/blockedCode 异常', { generation: r.info.globalGeneration, blockedCode: r.info.blockedCode });
    assert(r.info.paths.userData === HOST_DATA_DIR_CANONICAL + '/ai-novel-writer', 'userData 路径异常', r.info.paths);
    assert(r.info.paths.velaHome === HOST_DATA_DIR_CANONICAL + '/ai-novel-writer-data/generations/' + r.info.globalGeneration, 'VELA_HOME 关系异常', r.info.paths);
    assert(r.info.paths.globalConfigPath === r.info.paths.velaHome + '/config.json', 'GLOBAL_CONFIG_PATH 关系异常', r.info.paths);
    assert(r.info.paths.projectsDir === HOST_DATA_DIR_CANONICAL + '/projects', 'projectsDir 异常', r.info.paths);
    assert(r.diag.started === true && r.diag.closed === false && r.diag.windowCount === 1 && r.diag.slowCallLogInstalled === true, '运行时诊断状态异常', { started: r.diag.started, closed: r.diag.closed, windowCount: r.diag.windowCount, slow: r.diag.slowCallLogInstalled });
    assert(r.diag.httpProxyCompat === 'polyfilled', 'Node 24.5 下 httpProxyCompat 应为 polyfilled，实际 ' + r.diag.httpProxyCompat, r.diag.httpProxyCompat);
    assert(r.diag.safeStorage.available === true && r.diag.safeStorage.backend === EXPECTED_KEYSTORE_BACKEND, '真机 Keystore 未接入（backend=' + r.diag.safeStorage.backend + '）', r.diag.safeStorage);
    assert(r.diag.safeStorage.backend !== EXPECTED_TEST_KEYSTORE_BACKEND, '仍在用测试 keystore', r.diag.safeStorage);
    assert(Array.isArray(r.diag.hostErrors) && r.diag.hostErrors.length === 0, 'hostErrors 非空', r.diag.hostErrors);
    assert(Array.isArray(r.diag.transportErrors) && r.diag.transportErrors.length === 0, 'transportErrors 非空', r.diag.transportErrors);
    assert(Array.isArray(r.warnings) && r.warnings.length === 0, 'shim warnings 非空', r.warnings);
    assert(r.pb.node && r.pb.node.host === 'pagekin-host-entry' && r.pb.node.channels === 328 && r.pb.node.schemaVersion === 13, '__pkBridge nodeInfo 异常', r.pb.node);
    assert(r.pb.node.globalGeneration === r.info.globalGeneration, 'bridge:ready globalGeneration 与 runtime-info 不一致', { ok: r.pb.node.globalGeneration, info: r.info.globalGeneration });
    assert(r.pb.secureBoot && r.pb.secureBoot.masterKeyRequested === true && r.pb.secureBoot.masterKeyDelivered === true && r.pb.secureBoot.masterKeyBytes === 32 && !r.pb.secureBoot.masterKeyError, '主密钥未成功注入 Node', r.pb.secureBoot);
    results.state.globalGeneration = r.info.globalGeneration;
    // logcat / host 日志
    const logRaw = appTagLogcat();
    const hostStartup = parseHostStartup(logRaw);
    const errs = logcatErrors(logRaw);
    assert(hostStartup && hostStartup.channels && hostStartup.channels.total === 328, 'logcat 未找到 host runtime 启动完成日志', hostStartup);
    assert(hostStartup.safeStorage && hostStartup.safeStorage.backend === EXPECTED_KEYSTORE_BACKEND, '启动日志 Keystore backend 异常', hostStartup.safeStorage);
    assert(hostStartup.httpProxyCompat === 'polyfilled', '启动日志 httpProxyCompat 非 polyfilled', hostStartup.httpProxyCompat);
    assert(errs.hostErrors.length === 0, 'logcat 出现 host 未捕获错误', errs.hostErrors);
    assert(errs.nodeErrors.length === 0, 'logcat NodejsPlugin 出现非预期 error 行', errs.nodeErrors);
    assert(errs.fatal.length === 0, 'logcat 出现崩溃/FATAL 行', errs.fatal);
    // 设备文件：APK assets 已复制到 nodejs-project（含 node_modules/better-sqlite3 自包含 shim）
    const lsProject = runAsSh('ls -la files/capawesome_nodejs/nodejs-project files/capawesome_nodejs/nodejs-project/node_modules/better-sqlite3');
    assert(/pagekin-host\.mjs/.test(lsProject) && /index\.js/.test(lsProject), '设备 nodejs-project 缺少宿主文件', lsProject);
    assert(/better-sqlite3/.test(lsProject) && /core\.cjs/.test(lsProject) && /index\.cjs/.test(lsProject), '设备 nodejs-project 缺少 better-sqlite3 自包含 shim', lsProject);
    const lsFiles = runAsSh('ls -la files');
    assert(/ai-novel-writer-data/.test(lsFiles) && /projects/.test(lsFiles), '数据目录布局异常', lsFiles);
    const lsVela = runAsSh('ls -la files/ai-novel-writer-data/generations/' + r.info.globalGeneration);
    assert(/config\.json/.test(lsVela), 'VELA_HOME 缺少 config.json', lsVela);
    results.environment.hostBoot = {
      hostStartup,
      bridgeTimings: r.pb.timings,
      secureBoot: r.pb.secureBoot,
      channels: { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test },
      paths: r.info.paths,
      sqliteVersion: r.ping.sqlite,
      node: r.ping.node,
      logcatHostLines: { count: hostLogLines(logRaw).length },
    };
    return {
      ping: r.ping,
      channels: r.info.channels,
      paths: r.info.paths,
      timings: r.info.timings,
      hostStartup,
      bridgeTimings: r.pb.timings,
      secureBoot: r.pb.secureBoot,
      safeStorage: r.diag.safeStorage,
      httpProxyCompat: r.diag.httpProxyCompat,
      memory: hostStartup.memory,
      lsProject: lsProject.split(/\r?\n/),
      lsVela: lsVela.split(/\r?\n/),
    };
  });

  // ---------------- 3. page reload：无 JS 报错 + handshake 重连 ----------------
  await step('ui.reload', '页面 reload 后无 JS 异常/报错、上游移动书房仍渲染、经 ipc:handshake 重连到同一真实宿主进程', async () => {
    const before = await cdp.evalJson('(() => ({ pid: window.__pkBridge.getNodeInfo().pid, generation: window.__pkBridge.getNodeInfo().globalGeneration, ui: document.querySelector("#root").children.length }))()');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');
    const mark = cdp.events.length;
    await cdp.evaluate("setTimeout(function(){ location.reload(); }, 30); 'scheduled'");
    await sleep(300);
    await waitAppReady(cdp, 15000);
    await sleep(500);
    const errs = collectErrors(cdp, mark);
    const after = await cdp.evalJson(`(async () => {
      const state = await window.aiNovelAPI.invoke('startup:get-state');
      const pb = window.__pkBridge.info();
      return {
        ready: window.__pkBridge.isReady(),
        node: window.__pkBridge.getNodeInfo(),
        timings: pb.timings,
        stats: pb.stats,
        secureBoot: pb.secureBoot,
        uiChildren: document.querySelector('#root').children.length,
        shellMobile: document.querySelector('.stage-shell') ? document.querySelector('.stage-shell').getAttribute('data-mobile') : null,
        inLibrary: !!document.querySelector('.stage-panel[data-page="library"]'),
        apiType: typeof window.aiNovelAPI,
        state,
      };
    })()`);
    // P1-10: /fonts/*.ttf 404 is expected (full TTF dir intentionally not deployed; PK Mobile woff2 covers loaded)
    const relevantLogErrors = errs.logErrors.filter((e) => !/favicon/.test(e.url || '') && !/\/fonts\/[^/]+\.(ttf|woff2?)$/.test(e.url || ''));
    const details = { before, after, jsErrors: errs, relevantLogErrors };
    assert(errs.exceptions.length === 0, 'reload 期间出现 JS exception: ' + JSON.stringify(errs.exceptions).slice(0, 500), details);
    assert(errs.consoleErrors.length === 0, 'reload 期间出现 console.error: ' + JSON.stringify(errs.consoleErrors).slice(0, 500), details);
    assert(relevantLogErrors.length === 0, 'reload 期间出现 Log error', relevantLogErrors);
    assert(after.ready === true && after.uiChildren > 0 && after.shellMobile === 'true' && after.inLibrary === true && after.apiType === 'object', 'reload 后未恢复上游移动书房渲染/桥接', details);
    assert(String(after.node.pid) === String(before.pid), 'reload 后 Node 进程应保持不变', details);
    assert(after.node.reason === 'handshake', 'reload 后应通过 handshake 重新就绪，实际 reason=' + after.node.reason, details);
    assert(after.state && after.state.state === 'ready' && after.state.globalGeneration === before.generation, 'reload 后 startup:get-state 异常', after.state);
    assert(after.secureBoot && after.secureBoot.masterKeyDelivered === true && after.secureBoot.masterKeyCreated === false, 'reload 后主密钥应复用（created=false）', after.secureBoot);
    assert(after.stats.listenerReattaches >= 1 || after.timings.handshakeDelayFromShimMs < 300, 'reload 后桥接就绪异常（无监听重挂且握手延迟过长）', { stats: after.stats, timings: after.timings });
    results.environment.reload = { timings: after.timings, stats: after.stats, secureBoot: after.secureBoot, jsErrors: { exceptions: errs.exceptions.length, consoleErrors: errs.consoleErrors.length, nativeBridgeRejections: errs.nativeBridgeRejections.length, logErrors: relevantLogErrors.length } };
    return details;
  });

  // ---------------- 4. 上游通道：startup / config（含 proxy polyfill 路径） ----------------
  await step('upstream.startup_config', '真实上游 startup:get-state / config:get / config:set（含 proxy 启用→禁用，走 polyfilled setGlobalProxyFromEnv）', async () => {
    const r = await cdp.evalJson(`(async () => {
      const state = await window.aiNovelAPI.invoke('startup:get-state');
      const cfgDefault = await window.aiNovelAPI.invoke('config:get');
      const custom = { 中文: '书童', from: 'p2-2b-device', nonce: ${JSON.stringify(nonce)} };
      const set1 = await window.aiNovelAPI.invoke('config:set', { theme: 'light', editorFontSize: 18, custom });
      const cfgAfter1 = await window.aiNovelAPI.invoke('config:get');
      const proxyOn = { enabled: true, type: 'http', host: '127.0.0.1', port: 7890 };
      const setProxyOn = await window.aiNovelAPI.invoke('config:set', { proxy: proxyOn });
      const cfgProxyOn = await window.aiNovelAPI.invoke('config:get');
      const proxyOff = { enabled: false, type: 'http', host: '', port: 7890 };
      const setProxyOff = await window.aiNovelAPI.invoke('config:set', { proxy: proxyOff });
      const cfgAfter = await window.aiNovelAPI.invoke('config:get');
      const diag = await window.aiNovelAPI.invoke('host:diagnostics');
      return { state, cfgDefault, set1, cfgAfter1, proxyOn, setProxyOn, cfgProxyOn, proxyOff, setProxyOff, cfgAfter, httpProxyCompat: diag.httpProxyCompat };
    })()`, { timeoutMs: 20000 });
    assert(r.state && r.state.state === 'ready', 'startup:get-state 非 ready', r.state);
    assert(r.state.globalGeneration === results.state.globalGeneration, 'startup:get-state globalGeneration 不一致', r.state);
    // 上游 config:get 返回 GlobalConfig 本体（不是旧开发壳的 {config, exists, corrupted, size...} 封套）。
    // 首装默认值 theme=dark/editorFontSize=16；脚本可重复运行，因此此处断言上游结构并记录当前初值，不强制默认值。
    assert(r.cfgDefault && typeof r.cfgDefault === 'object' && typeof r.cfgDefault.theme === 'string' && typeof r.cfgDefault.editorFontSize === 'number' && typeof r.cfgDefault.editorFontFamily === 'string' && !('config' in r.cfgDefault) && !('exists' in r.cfgDefault) && !('corrupted' in r.cfgDefault), 'config:get 应返回上游 GlobalConfig 本体', r.cfgDefault);
    assert(deepEqual(r.set1, { success: true }), 'config:set 成功封套异常', r.set1);
    assert(r.cfgAfter1.theme === 'light' && r.cfgAfter1.editorFontSize === 18 && r.cfgAfter1.custom && r.cfgAfter1.custom.中文 === '书童' && r.cfgAfter1.custom.nonce === nonce, 'config:get 未读到刚写入的值', r.cfgAfter1);
    assert(deepEqual(r.setProxyOn, { success: true }), 'config:set proxy enabled 失败（Node 24.5 polyfill 未生效？）', r.setProxyOn);
    assert(r.cfgProxyOn.proxy && r.cfgProxyOn.proxy.enabled === true && r.cfgProxyOn.proxy.host === '127.0.0.1' && r.cfgProxyOn.proxy.port === 7890, 'proxy enabled 未持久化', r.cfgProxyOn.proxy);
    assert(deepEqual(r.setProxyOff, { success: true }), 'config:set proxy disabled 失败', r.setProxyOff);
    assert(r.cfgAfter.proxy && r.cfgAfter.proxy.enabled === false, 'proxy 未恢复为禁用', r.cfgAfter.proxy);
    assert(r.httpProxyCompat === 'polyfilled', 'httpProxyCompat 应为 polyfilled', r.httpProxyCompat);
    results.state.expectedConfig = { theme: 'light', editorFontSize: 18, custom: { 中文: '书童', from: 'p2-2b-device', nonce }, proxyEnabled: false };
    return r;
  });

  // ---------------- 5. 上游只读通道 ----------------
  await step('upstream.readonly', '真实上游只读通道：writing-stats:read / llm:list-models / llm:get-default-model / prompt:load-global / skills:list-user / model-provider-resource:open / window:minimize', async () => {
    const r = await cdp.evalJson(`(async () => {
      const stats = await window.aiNovelAPI.invoke('writing-stats:read');
      const models = await window.aiNovelAPI.invoke('llm:list-models');
      const defaultModel = await window.aiNovelAPI.invoke('llm:get-default-model');
      const stages = await window.aiNovelAPI.invoke('llm:get-stage-models');
      const prompts = await window.aiNovelAPI.invoke('prompt:load-global');
      const skills = await window.aiNovelAPI.invoke('skills:list-user');
      const badResource = await window.aiNovelAPI.invoke('model-provider-resource:open', 'not-a-resource');
      const minimize = await window.aiNovelAPI.invoke('window:minimize');
      return { stats, models, defaultModel, stages, prompts, skills, badResource, minimize };
    })()`, { timeoutMs: 20000 });
    assert(r.stats && /^\d{4}-\d{2}-\d{2}$/.test(r.stats.today) && Array.isArray(r.stats.recent) && r.stats.recent.length === 14, 'writing-stats:read 结构异常', r.stats);
    assert(Array.isArray(r.models), 'llm:list-models 应返回数组', r.models);
    // Fresh install: models=[] and defaultModel=null. After generation-e2e (P2-6b) a mock model is configured and persisted,
    // so accept either an empty store or a non-empty string id matching a stored model.
    assert(r.defaultModel === null || (typeof r.defaultModel === 'string' && r.defaultModel.length > 0 && r.models.some((m) => m && m.id === r.defaultModel)), 'llm:get-default-model 应为 null 或已存模型 id，实际 ' + JSON.stringify(r.defaultModel), { defaultModel: r.defaultModel, models: r.models && r.models.map((m) => m && m.id) });
    assert(r.stages && typeof r.stages === 'object', 'llm:get-stage-models 应返回对象', r.stages);
    assert(r.prompts && Array.isArray(r.prompts.templates) && Array.isArray(r.prompts.diagnostics), 'prompt:load-global 结构异常', r.prompts);
    assert(Array.isArray(r.skills), 'skills:list-user 应返回数组', r.skills);
    assert(deepEqual(r.badResource, { success: false, failure: { code: 'MODEL_PROVIDER_RESOURCE_OPEN_FAILED' } }), '上游业务失败封套应原样 resolve', r.badResource);
    assert(deepEqual(r.minimize, { success: true }), 'window:minimize 应返回 {success:true}', r.minimize);
    return r;
  });

  // ---------------- 6. 桥接契约：echo / 错误码 / 失败封套透传 ----------------
  await step('bridge.contract', '桥接契约：host:echo 0/1/多参语义、失败封套原样透传、未知通道/非法通道/上游脱敏/带 code 错误', async () => {
    const r = await cdp.evalJson(`(async () => {
      const out = {};
      out.echo0 = await window.aiNovelAPI.invoke('host:echo');
      out.echo1 = await window.aiNovelAPI.invoke('host:echo', '书童 Pagekin 桥接测试');
      out.echo3 = await window.aiNovelAPI.invoke('host:echo', '甲', 2, { 乙: true });
      // 上游 handle() 的 publicIpcResult：未登记失败码应被脱敏为 IPC_HANDLER_FAILED，其它字段原样保留
      const envBad = { success: false, failure: { code: 'TEST_FAILURE', note: { key: 'error.unregisteredCode' } }, extra: { a: 1 } };
      out.sanitizedEnvelope = await window.aiNovelAPI.invoke('host:echo', envBad);
      // 已登记失败码（PROJECT_NOT_OPEN）与附加字段原样透传
      const envOk = { success: false, failure: { code: 'PROJECT_NOT_OPEN' }, extra: { a: 1 } };
      const gotOk = await window.aiNovelAPI.invoke('host:echo', envOk);
      out.envelopePassthrough = JSON.stringify(gotOk) === JSON.stringify(envOk);
      const obj = { 中文键: '书童 Pagekin 桥接测试', 嵌套: { 列表: [1, '二', { 三: true, 空值: null }], 浮点: 3.14159, 负数: -42 }, 符号: '引号" \\\\ 换行\\n制表\\t<tag>&amp;', 数组: ['甲', '乙', '丙'] };
      const gotObj = await window.aiNovelAPI.invoke('host:echo', obj);
      out.jsonEcho = JSON.stringify(gotObj) === JSON.stringify(obj);
      out.jsonEchoChars = JSON.stringify(obj).length;
      const cases = {
        unknownChannel: () => window.aiNovelAPI.invoke('no:such:channel', 1, 2),
        ipcPrefix: () => window.aiNovelAPI.invoke('ipc:invoke', 1, 'x', []),
        emptyChannel: () => window.aiNovelAPI.invoke(''),
        throwUnregistered: () => window.aiNovelAPI.invoke('host:throw'),
        throwRegistered: () => window.aiNovelAPI.invoke('host:throw-registered'),
        throwCoded: () => window.aiNovelAPI.invoke('host:throw-coded'),
      };
      out.errors = {};
      for (const [name, fn] of Object.entries(cases)) {
        try { await fn(); out.errors[name] = { rejected: false }; }
        catch (e) { out.errors[name] = { rejected: true, isError: e instanceof Error, name: e.name, code: e.code !== undefined ? e.code : null, message: String(e.message || e).slice(0, 200) }; }
      }
      // 单向 send 未知通道不应抛错；__pkBridge / aiNovelAPI 基础 API 保持存在
      window.aiNovelAPI.send('no:such:send', 'hello');
      out.stats = window.__pkBridge.getStats();
      return out;
    })()`, { timeoutMs: 20000 });
    assert(r.echo0 === null, 'host:echo 0 参应返回 null', r.echo0);
    assert(r.echo1 === '书童 Pagekin 桥接测试', 'host:echo 1 参应原样返回', r.echo1);
    assert(deepEqual(r.echo3, ['甲', 2, { 乙: true }]), 'host:echo 多参应返回数组', r.echo3);
    assert(r.sanitizedEnvelope && deepEqual(r.sanitizedEnvelope, { success: false, failure: { code: 'IPC_HANDLER_FAILED' }, extra: { a: 1 } }), '未登记失败码封套脱敏异常', r.sanitizedEnvelope);
    assert(r.envelopePassthrough === true, '已登记失败封套透传不一致', r.envelopePassthrough);
    assert(r.jsonEcho === true && r.jsonEchoChars > 60, 'JSON 中文嵌套 echo 不一致', r.jsonEcho);
    assert(r.errors.unknownChannel.rejected && r.errors.unknownChannel.code === 'UNKNOWN_CHANNEL' && r.errors.unknownChannel.isError, 'no:such:channel 应 reject UNKNOWN_CHANNEL', r.errors.unknownChannel);
    assert(r.errors.ipcPrefix.rejected && r.errors.ipcPrefix.code === 'UNKNOWN_CHANNEL', 'ipc: 前缀通道应 reject UNKNOWN_CHANNEL', r.errors.ipcPrefix);
    assert(r.errors.emptyChannel.rejected && r.errors.emptyChannel.code === 'INVALID_CHANNEL', '空通道应 reject INVALID_CHANNEL', r.errors.emptyChannel);
    assert(r.errors.throwUnregistered.rejected && r.errors.throwUnregistered.code === 'HANDLER_ERROR' && r.errors.throwUnregistered.message === 'IPC_HANDLER_FAILED', '未登记错误应脱敏为 IPC_HANDLER_FAILED/HANDLER_ERROR', r.errors.throwUnregistered);
    assert(r.errors.throwRegistered.rejected && r.errors.throwRegistered.message === 'PROJECT_NOT_OPEN' && r.errors.throwRegistered.code === 'HANDLER_ERROR', '已登记错误 message 应保留 PROJECT_NOT_OPEN', r.errors.throwRegistered);
    assert(r.errors.throwCoded.rejected && r.errors.throwCoded.code === 'PROJECT_NOT_OPEN', '带 code 的错误应保留 code', r.errors.throwCoded);
    return r;
  });

  // ---------------- 7. 1MB 中文往返 ----------------
  await step('bridge.big1mb', '1MB 中文字符串（1,048,576 字符 / 3,145,728 字节）经真实 Capacitor 桥 + host:echo 往返，SHA-256 一致', async () => {
    const r = await cdp.evalJson(`(async () => {
      const s = '书童'.repeat(524288);
      const enc = new TextEncoder();
      const bytes = enc.encode(s);
      const sha = async (str) => {
        const d = await crypto.subtle.digest('SHA-256', enc.encode(str));
        return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
      };
      const shaIn = await sha(s);
      const t0 = performance.now();
      const out = await window.aiNovelAPI.invoke('host:echo', s);
      const roundTripMs = Math.round((performance.now() - t0) * 10) / 10;
      const shaOut = typeof out === 'string' ? await sha(out) : null;
      return {
        chars: s.length,
        utf8Bytes: bytes.length,
        sha256In: shaIn,
        sha256Out: shaOut,
        equal: out === s,
        replyChars: typeof out === 'string' ? out.length : -1,
        roundTripMs,
        bridgeStats: window.__pkBridge.getStats(),
      };
    })()`, { timeoutMs: 60000 });
    assert(r.chars === 1048576 && r.utf8Bytes === 3145728, '测试字符串长度异常', r);
    assert(r.equal === true && r.sha256In === r.sha256Out && /^[0-9a-f]{64}$/.test(r.sha256In), '1MB 中文往返 SHA-256 不一致', r);
    return r;
  });

  // ---------------- 8. 并发 20 请求 id 关联 ----------------
  await step('bridge.concurrent20', '并发 20 个 ipc:invoke（host:echo 与 host:ping 混合）id 关联无串台，桥接统计准确', async () => {
    const r = await cdp.evalJson(`(async () => {
      const before = window.__pkBridge.getStats();
      const t0 = performance.now();
      const completionOrder = [];
      const jobs = [];
      for (let i = 0; i < 20; i++) {
        const marker = { seq: i, tag: '并发#' + i, text: '书童'.repeat(i + 1), nonce: ${JSON.stringify(nonce)} };
        const ch = i % 2 === 0 ? 'host:echo' : 'host:ping';
        jobs.push(window.aiNovelAPI.invoke(ch, marker).then(
          (v) => { completionOrder.push({ i, ch }); return { i, ch, marker, v }; },
          (e) => ({ i, ch, marker, error: { message: e.message, code: e.code } })
        ));
      }
      const res = await Promise.all(jobs);
      const totalMs = Math.round((performance.now() - t0) * 10) / 10;
      const mismatches = [];
      for (const x of res) {
        if (x.error) { mismatches.push({ i: x.i, error: x.error }); continue; }
        if (x.ch === 'host:echo') {
          if (!x.v || x.v.seq !== x.i || x.v.tag !== '并发#' + x.i || x.v.text !== '书童'.repeat(x.i + 1) || x.v.nonce !== x.marker.nonce) mismatches.push({ i: x.i, ch: x.ch, got: x.v });
        } else {
          if (!x.v || x.v.ok !== true || String(x.v.pid) !== ${JSON.stringify(pid)}) mismatches.push({ i: x.i, ch: x.ch, got: x.v });
        }
      }
      const after = window.__pkBridge.getStats();
      return {
        count: res.length,
        totalMs,
        mismatches,
        completionOrder,
        deltaInvokeCalls: after.invokeCalls - before.invokeCalls,
        deltaResultsOk: after.resultsOk - before.resultsOk,
        deltaResultsError: after.resultsError - before.resultsError,
        pendingCount: window.__pkBridge.info().pendingCount,
        stats: after,
      };
    })()`, { timeoutMs: 30000 });
    assert(r.count === 20 && r.mismatches.length === 0, '并发请求结果错配', r);
    assert(r.deltaInvokeCalls === 20 && r.deltaResultsOk === 20 && r.deltaResultsError === 0 && r.pendingCount === 0, '桥接统计/pending 异常', r);
    return r;
  });

  // ---------------- 10. 真实项目创建 + SQLite 迁移 0→13 ----------------
  await step('sqlite.project_migration', '真实项目创建 + 迁移 0→13：user_version=13、55 表 + 4 视图、WAL、integrity_check=ok、FK 0', async () => {
    const r = await cdp.evalJson(`(async () => {
      const t0 = performance.now();
      const project = await window.aiNovelAPI.invoke('host:create-project', { name: ${JSON.stringify(projectName)}, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' });
      const roundtripMs = Math.round((performance.now() - t0) * 10) / 10;
      const dbInfo = await window.aiNovelAPI.invoke('host:db-info');
      return { project, roundtripMs, dbInfo };
    })()`, { timeoutMs: 60000 });
    assert(r.project && r.project.success === true && typeof r.project.projectId === 'string' && /^[a-f0-9-]{36}$/.test(r.project.projectId), 'host:create-project 失败', r.project);
    assert(r.project.projectPath === HOST_DATA_DIR_CANONICAL + '/projects/' + r.project.projectPath.split('/').pop(), 'projectPath 不在 dataDir/projects 下', r.project.projectPath);
    assert(r.project.databasePath === r.project.projectPath + '/.ai-novel/project.db', 'databasePath 关系异常', r.project.databasePath);
    assert(r.project.timings && r.project.timings.createDatabaseMs > 0 && r.project.timings.initDatabaseMs > 0 && r.project.timings.totalMs >= r.project.timings.createDatabaseMs + r.project.timings.initDatabaseMs - 1, '项目创建耗时字段异常', r.project.timings);
    const db = r.dbInfo;
    assert(db.schemaVersion === 13 && db.userVersion === 13 && db.schemaCurrent === true, 'schema version 应为 13/13', { schemaVersion: db.schemaVersion, userVersion: db.userVersion, schemaCurrent: db.schemaCurrent });
    assert(db.tableCount === 55 && db.viewCount === 4, '应为 55 表 + 4 视图，实际 ' + db.tableCount + ' 表 / ' + db.viewCount + ' 视图', { tables: db.tables, views: db.views });
    assert(db.hasGenerationRuns && db.hasProjectCore && db.hasDrafts && db.hasDraftsView && db.hasContents, '关键表/视图缺失', { hasGenerationRuns: db.hasGenerationRuns, hasProjectCore: db.hasProjectCore, hasDrafts: db.hasDrafts, hasDraftsView: db.hasDraftsView, hasContents: db.hasContents });
    assert(db.views.includes('drafts') && db.views.includes('finalization_outbox') && db.views.includes('summary_snapshots') && db.views.includes('narrative_thread_confirmations'), '4 个视图名单异常', db.views);
    assert(db.tables.includes('project_core') && db.tables.includes('drafts_all') && db.tables.includes('contents') && db.tables.includes('generation_runs'), '关键表清单异常', db.tables);
    assert(db.journalMode.toLowerCase() === 'wal' && db.integrity === 'ok' && db.foreignKeyCheckCount === 0, 'DB 健康检查异常', { journalMode: db.journalMode, integrity: db.integrity, fk: db.foreignKeyCheckCount });
    assert(db.currentProjectPath === r.project.projectPath, 'db-info currentProjectPath 不一致', { got: db.currentProjectPath, expected: r.project.projectPath });
    results.state.project = { projectId: r.project.projectId, projectPath: r.project.projectPath, databasePath: r.project.databasePath, timings: r.project.timings };
    const lsDb = runAsSh('ls -la ' + r.project.projectPath.replace(HOST_DATA_DIR_CANONICAL, 'files') + '/.ai-novel');
    assert(/project\.db/.test(lsDb), '项目数据库文件不存在', lsDb);
    return {
      project: r.project,
      roundtripMs: r.roundtripMs,
      db: { schemaVersion: db.schemaVersion, userVersion: db.userVersion, tableCount: db.tableCount, viewCount: db.viewCount, views: db.views, journalMode: db.journalMode, integrity: db.integrity, foreignKeyCheckCount: db.foreignKeyCheckCount, currentProjectPath: db.currentProjectPath },
      lsDb: lsDb.split(/\r?\n/),
    };
  });

  // ---------------- 11. 真实 repository：ProjectCore / Draft ----------------
  await step('sqlite.repositories', '真实 repository 写读：ProjectCoreRepository update/get，DraftRepository create(v1→v2)/get/list/update-content', async () => {
    const draft1Content = '第一章 雪夜归人\n\n雪落了三日，青石镇的屋檐都压弯了。';
    const draft2Content = '第一章 雪夜归人（重写）\n\n残雪未消，一枚旧铜镜在门缝里泛着冷光。';
    const revisedContent = '第一章 雪夜归人（修订）\n\n雪停时，铜镜里映出一张陌生的脸。';
    const r = await cdp.evalJson(`(async () => {
      const updated = await window.aiNovelAPI.invoke('host:project-core-update', {
        writingStyle: '冷峻紧凑，白描为主',
        coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。',
        synopsis: '雪夜旧案，铜镜引路。',
        genre: '仙侠',
        targetAudience: '青年',
        totalChapters: 120,
        wordsPerChapter: 3000,
      });
      const coreGet = await window.aiNovelAPI.invoke('host:project-core-get');
      const d1 = await window.aiNovelAPI.invoke('host:draft-create', { chapterNumber: 1, source: 'write', content: ${JSON.stringify(draft1Content)}, wordCount: Array.from(${JSON.stringify(draft1Content)}).length });
      const d2 = await window.aiNovelAPI.invoke('host:draft-create', { chapterNumber: 1, source: 'rewrite', content: ${JSON.stringify(draft2Content)}, wordCount: Array.from(${JSON.stringify(draft2Content)}).length });
      const full1 = await window.aiNovelAPI.invoke('host:draft-get', d1.id);
      const list1 = await window.aiNovelAPI.invoke('host:draft-list');
      const revised = ${JSON.stringify(revisedContent)};
      const updatedDraft = await window.aiNovelAPI.invoke('host:draft-update-content', d1.id, revised, Array.from(revised).length);
      const fullAfter = await window.aiNovelAPI.invoke('host:draft-get', d1.id);
      let missing = null;
      try { await window.aiNovelAPI.invoke('host:draft-get', 999999); missing = { rejected: false }; }
      catch (e) { missing = { rejected: true, code: e.code, message: e.message }; }
      return { updated, coreGet, d1, d2, full1, list1, updatedDraft, fullAfter, missing };
    })()`, { timeoutMs: 30000 });
    assert(r.updated && r.updated.projectName === projectName && r.updated.genre === '仙侠' && r.updated.targetAudience === '青年' && r.updated.writingStyle === '冷峻紧凑，白描为主' && r.updated.coreOutline.startsWith('少年在雪夜') && r.updated.totalChapters === 120, 'ProjectCoreRepository.update/get 异常', r.updated);
    assert(r.coreGet.projectName === projectName && r.coreGet.writingStyle === '冷峻紧凑，白描为主' && r.coreGet.totalChapters === 120 && r.coreGet.wordsPerChapter === 3000, 'host:project-core-get 未读到更新值', r.coreGet);
    assert(typeof r.d1.id === 'number' && r.d1.draft.chapterNumber === 1 && r.d1.draft.version === 1 && r.d1.draft.content === draft1Content && r.d1.draft.wordCount === Array.from(draft1Content).length, 'Draft v1 创建异常', r.d1);
    assert(r.d1.draft.sourceDependencies && Array.isArray(r.d1.draft.sourceDependencies) && r.d1.draft.dependenciesStale === false, 'Draft 依赖字段异常', r.d1.draft);
    assert(r.d2.draft.chapterNumber === 1 && r.d2.draft.version === 2 && r.d2.draft.source === 'rewrite' && r.d2.draft.content === draft2Content, 'Draft v2 创建/版本号异常', r.d2.draft);
    assert(r.full1.id === r.d1.id && r.full1.content === draft1Content, 'draft-get 内容不一致', r.full1);
    assert(Array.isArray(r.list1) && r.list1.length >= 2 && r.list1.some((x) => x.id === r.d1.id) && r.list1.some((x) => x.id === r.d2.id), 'draft-list 缺少草稿', r.list1.map((x) => ({ id: x.id, version: x.version, chapterNumber: x.chapterNumber })));
    assert(r.list1.every((x) => typeof x.content === 'undefined'), 'draft-list 应只返回元数据（不含 content）', r.list1.map((x) => Object.keys(x)));
    assert(r.updatedDraft.id === r.d1.id && r.updatedDraft.content === revisedContent && r.updatedDraft.wordCount === Array.from(revisedContent).length, 'draft-update-content 异常', r.updatedDraft);
    assert(r.fullAfter.content === revisedContent, 'draft-get 更新后内容不一致', r.fullAfter);
    assert(r.missing.rejected === true && r.missing.code === 'HANDLER_ERROR' && r.missing.message === 'IPC_HANDLER_FAILED', '不存在的 draft-get 错误异常', r.missing);
    results.state.drafts = { d1Id: r.d1.id, d2Id: r.d2.id, draft1Content, draft2Content, revisedContent };
    return {
      core: { projectName: r.updated.projectName, genre: r.updated.genre, writingStyle: r.updated.writingStyle, totalChapters: r.updated.totalChapters, wordsPerChapter: r.updated.wordsPerChapter },
      drafts: { d1: { id: r.d1.id, version: r.d1.draft.version, chapterNumber: r.d1.draft.chapterNumber, wordCount: r.d1.draft.wordCount }, d2: { id: r.d2.id, version: r.d2.draft.version, source: r.d2.draft.source }, listCount: r.list1.length, listKeys: Object.keys(r.list1[0] || {}), revisedWordCount: r.updatedDraft.wordCount },
      missingError: r.missing,
    };
  });

  // ---------------- 12. 原生协同：设备信息 / Keystore / 主密钥 / FGS ----------------
  await step('native.platform', '原生协同：getDeviceInfo、Android Keystore 加解密（含篡改）、getOrCreateMasterKey 32B 指纹、通知权限、前台服务起停', async () => {
    const r = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const device = await P.getDeviceInfo({});
      const plain = '书童 Pagekin 开发壳 Keystore 往返：中文 + emoji 🖋️📖✨ + 生僻字 𠮷𠀀 + 引号"反斜杠\\\\ 制表\\t 换行\\n' + '长文本'.repeat(120);
      const t0 = performance.now();
      const enc = await P.encrypt({ plain });
      const dec = await P.decrypt({ b64: enc.cipher });
      const cryptoMs = Math.round((performance.now() - t0) * 10) / 10;
      const last = await P.getLastCipher({});
      const idx = 20;
      const tampered = enc.cipher.slice(0, idx) + (enc.cipher.charAt(idx) === 'A' ? 'B' : 'A') + enc.cipher.slice(idx + 1);
      let tamper = null;
      try { await P.decrypt({ b64: tampered }); tamper = { rejected: false }; }
      catch (e) { tamper = { rejected: true, code: e.code, message: String(e.message || '').slice(0, 160) }; }
      // P2-12 T3：主密钥不再经 WebView 返回原始字节；插件只返回元数据与 SHA-256 指纹
      const mk = await P.getOrCreateMasterKey({});
      const rawReturned = Object.prototype.hasOwnProperty.call(mk, 'masterKeyBase64');
      const fingerprint = typeof mk.fingerprint === 'string' ? mk.fingerprint : '';
      // 重启后解密用：把重启前密文放 localStorage（持久化在 WebView 数据目录）
      try { localStorage.setItem('pk_e2e_native_cipher', enc.cipher); localStorage.setItem('pk_e2e_native_plain_len', String(plain.length)); } catch (_) {}
      // 通知权限 + 前台服务启动（保持运行，由宿主脚本在运行窗口内读取 dumpsys 后再调 stop）
      const perm = await window.__pkPlatform.ensureNotificationPermission();
      const fgsStart = await window.__pkPlatform.startForegroundTask({ title: '书童后台任务', text: 'P2-2b 宿主前台服务回归', total: 60 });
      await new Promise((r) => setTimeout(r, 1600));
      const taskRunning = await P.getTaskStatus({});
      const sb = window.__pkBridge.info().secureBoot;
      return {
        device, cryptoMs,
        enc: { alias: enc.alias, keyAlgorithm: enc.keyAlgorithm, ivLength: enc.ivLength, ciphertextLength: enc.ciphertextLength, tagLength: enc.tagLength, plainChars: enc.plainChars, plainUtf8Bytes: enc.plainUtf8Bytes, combinedBytes: enc.combinedBytes, cipherChars: enc.cipher.length },
        dec: { plainChars: dec.plainChars, plainUtf8Bytes: dec.plainUtf8Bytes, equal: dec.plain === plain },
        last: { hasCipher: last.hasCipher, keyPresentInKeystore: last.keyPresentInKeystore, sameCipher: last.cipher === enc.cipher, alias: last.alias },
        tamper,
        masterKey: { bytes: mk.bytes, rawReturned, created: mk.created, alias: mk.alias, fingerprint },
        secureBoot: sb,
        perm, fgsStart, taskRunning,
      };
    })()`, { timeoutMs: 25000 });
    // 运行窗口内抓 dumpsys，然后停止前台服务并等其退出
    const svc = adbOk('shell', 'dumpsys', 'activity', 'services').split(/\r?\n/).filter((l) => /TaskForegroundService|isForeground|foregroundId|foregroundNoti|channel=background_task/.test(l)).map((l) => l.trim().slice(0, 320));
    const fgsStopRes = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const before = await P.getTaskStatus({});
      const stop = await P.stopForegroundTask({});
      await new Promise((r) => setTimeout(r, 900));
      const after = await P.getTaskStatus({});
      return { before, stop, after };
    })()`, { timeoutMs: 10000 });
    await sleep(500);
    const svcAfter = adbOk('shell', 'dumpsys', 'activity', 'services').split(/\r?\n/).filter((l) => /TaskForegroundService/.test(l));
    assert(r.device && r.device.appPackage === PKG && r.device.sdkInt === 28 && r.device.androidRelease === '9', 'getDeviceInfo 异常', { pkg: r.device && r.device.appPackage, sdk: r.device && r.device.sdkInt, rel: r.device && r.device.androidRelease });
    assert(r.device.model === 'NX809J' && Array.isArray(r.device.abis) && r.device.abis.includes('x86_64'), '设备型号/ABI 异常', { model: r.device.model, abis: r.device.abis });
    assert(typeof r.device.webViewVersion === 'string' && /^104\./.test(r.device.webViewVersion), 'WebView 版本异常', r.device.webViewVersion);
    assert(r.device.filesDir === '/data/user/0/com.pagekin.shutong/files', '原生 filesDir 异常', r.device.filesDir);
    assert(r.device.insets && r.device.insets.available === true, 'WindowInsets 不可用', r.device.insets);
    assert(r.dec.equal === true && r.dec.plainChars === r.enc.plainChars && r.enc.ivLength === 12 && r.enc.tagLength === 16 && r.enc.keyAlgorithm === 'AES', 'Keystore 往返失败', { enc: r.enc, dec: r.dec });
    assert(r.last.hasCipher === true && r.last.keyPresentInKeystore === true && r.last.sameCipher === true && r.last.alias === 'pagekin_master_aes256_gcm', 'getLastCipher 异常', r.last);
    assert(r.tamper.rejected === true && r.tamper.code === 'DECRYPT_AUTH_FAILED', '篡改密文未触发 DECRYPT_AUTH_FAILED', r.tamper);
    assert(r.masterKey.bytes === 32 && r.masterKey.rawReturned === false && /^[0-9a-f]{64}$/.test(r.masterKey.fingerprint), '主密钥长度/指纹异常或仍向 WebView 返回原始密钥', { bytes: r.masterKey.bytes, rawReturned: r.masterKey.rawReturned });
    assert(r.secureBoot && r.secureBoot.masterKeyDelivered === true && r.secureBoot.masterKeyBytes === 32 && !r.secureBoot.masterKeyError, 'secureBoot 信息异常', r.secureBoot);
    assert(r.perm && r.perm.granted === true && r.perm.sdkInt === 28, 'Android 9 通知权限应直接 granted', r.perm);
    assert(r.fgsStart && r.fgsStart.started === true && r.fgsStart.channelId === 'background_task' && r.fgsStart.needsPermission === false && typeof r.fgsStart.notificationId === 'number', 'startForegroundTask 失败', r.fgsStart);
    assert(r.taskRunning && r.taskRunning.running === true && r.taskRunning.total === 60 && r.taskRunning.progress >= 1, '前台服务未运行/未推进', r.taskRunning);
    assert(svc.some((l) => /TaskForegroundService/.test(l)) && svc.some((l) => /isForeground=true/.test(l)), 'dumpsys 未显示 TaskForegroundService 前台运行', svc);
    assert(fgsStopRes.before && fgsStopRes.before.running === true, 'stop 前任务应仍在运行', fgsStopRes.before);
    assert(fgsStopRes.stop && fgsStopRes.stop.stopRequested === true && fgsStopRes.stop.wasRunning === true, 'stopForegroundTask 异常', fgsStopRes.stop);
    assert(fgsStopRes.after && fgsStopRes.after.running === false, 'stop 后前台服务仍在运行', fgsStopRes.after);
    assert(svcAfter.length === 0, 'stop 后 dumpsys 仍有 TaskForegroundService', svcAfter);
    results.state.masterKeyFingerprint = r.masterKey.fingerprint;
    results.state.nativePlainLen = r.enc.plainChars;
    results.environment.device = {
      manufacturer: r.device.manufacturer, brand: r.device.brand, model: r.device.model, androidRelease: r.device.androidRelease, sdkInt: r.device.sdkInt,
      abis: r.device.abis, webViewPackage: r.device.webViewPackage, webViewVersion: r.device.webViewVersion, appVersionName: r.device.appVersionName,
      screenWidthPx: r.device.screenWidthPx, screenHeightPx: r.device.screenHeightPx, density: r.device.density, insets: r.device.insets,
      nativeFilesDir: r.device.filesDir,
    };
    return { ...r, fgsStop: fgsStopRes.stop, taskBeforeStop: fgsStopRes.before, taskAfter: fgsStopRes.after, fgsDumpsys: svc.slice(0, 8), fgsDumpsysAfter: svcAfter };
  });

  // ---------------- 13. 返回键分层（上游 UI）：作品资料抽屉 → keyevent 4 只关闭抽屉 ----------------
  await step('native.back_sheet', '返回键分层回归（上游 React 移动壳）：书房 → 继续写作进入工作区 → 顶栏「作品资料」打开移动抽屉 → keyevent 4 只关闭抽屉（window.__pkBack 部署层适配），应用留在前台工作区', async () => {
    // 上游渲染层在页面加载时读取 recent-list；先 reload 让步骤 10 的 host:create-project 出现在书架
    await cdp.evaluate("setTimeout(function(){ location.reload(); }, 30); 'scheduled'");
    await sleep(350);
    await waitAppReady(cdp, 15000);
    runAsSh('mkdir -p files/projects');
    const ui0 = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 20; i++) {
        const txt = document.body.innerText || '';
        if (txt.includes('写哪一部') || txt.includes('书架还是空的')) break;
        await sleep(200);
      }
      const shell = document.querySelector('.stage-shell');
      const topbar = document.querySelector('.stage-shell > .pk-m-topbar');
      return {
        inLibrary: !!document.querySelector('.stage-panel[data-page="library"]'),
        mobile: shell ? shell.getAttribute('data-mobile') : null,
        libHome: shell ? shell.getAttribute('data-pk-lib-home') : null,
        topbarDisplay: topbar ? getComputedStyle(topbar).display : null,
        hasBackHook: typeof window.__pkBack,
        hasContinue: !!document.querySelector('.pk-ml-continue-primary'),
        bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 220),
      };
    })()`);
    assert(ui0.inLibrary === true && ui0.mobile === 'true', '未处于上游移动书房根页', ui0);
    assert(ui0.hasBackHook === 'function', 'window.__pkBack（部署层返回键适配）未加载', ui0);
    const open = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const isWorkspace = () => !!document.querySelector('.pk-m-rail');
      const cont = document.querySelector('.pk-ml-continue-primary');
      let via = 'continue';
      if (cont) { cont.click(); } else {
        via = 'dialog';
        const newBtn = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').trim() === '新建作品');
        if (!newBtn) return { error: 'no 继续写作/新建作品 entry' };
        newBtn.click(); await sleep(700);
        await window.aiNovelAPI.invoke('host:dialog-queue', { kind: 'pickDirectory', value: { canceled: false, filePaths: ['/data/data/com.pagekin.shutong/files/projects'] } });
        const dlg = document.querySelector('[role="dialog"]');
        const choose = Array.from((dlg || document).querySelectorAll('button')).find(b => (b.innerText || '').trim() === '选择');
        if (!choose) return { error: 'no choose button' };
        choose.click(); await sleep(800);
        const nameInput = (dlg || document).querySelector('input:not([readonly])');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(nameInput, 'P22b返回键-' + Date.now().toString(36));
        nameInput.dispatchEvent(new Event('input', { bubbles: true })); await sleep(300);
        const create = Array.from((dlg || document).querySelectorAll('button')).find(b => (b.innerText || '').includes('创建作品'));
        if (create) create.click();
      }
      for (let i = 0; i < 80; i++) { if (isWorkspace()) break; await sleep(250); }
      const topbar = document.querySelector('.pk-m-topbar');
      return { via, workspace: isWorkspace(), topbar: (topbar?.innerText || '').replace(/\\s+/g, ' '), backAria: topbar?.querySelector('button[aria-label]')?.getAttribute('aria-label') || null, bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 200) };
    })()`, { timeoutMs: 45000 });
    assert(!open.error, '进入上游工作区失败: ' + open.error, open);
    assert(open.workspace === true, '未进入上游工作区（.pk-m-rail 缺失）', open);
    const click1 = await cdp.evalJson(`(() => { const el = document.querySelector('button[aria-label="作品资料"]'); if (!el) return { clicked: false }; el.click(); return { clicked: true }; })()`);
    assert(click1.clicked === true, '找不到顶栏「作品资料」按钮', { open, click1 });
    const uiHub = await waitFor(async () => {
      const u = await cdp.evalJson(`(() => ({ sheetOpen: !!document.querySelector('.pk-m-sheet'), sheetTitle: (document.querySelector('.pk-m-sheet-title')?.innerText || '').trim(), topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' ') }))()`);
      return u.sheetOpen && u.sheetTitle === '作品资料' ? u : null;
    }, 3500, 60, '打开移动作品资料抽屉');
    const before = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    assert(isForegroundMain(), '打开抽屉后应用应在前台', { resumed: resumedLine(), focus: parseFocus() });
    const tBack = Date.now();
    adbOk('shell', 'input', 'keyevent', '4');
    const uiClosed = await waitFor(async () => {
      const u = await cdp.evalJson(`(() => ({ sheetOpen: !!document.querySelector('.pk-m-sheet'), workspace: !!document.querySelector('.pk-m-rail'), inLibrary: !!document.querySelector('.stage-panel[data-page="library"]'), topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' '), backStats: window.__pkPlatform.getBackStats() }))()`);
      return !u.sheetOpen && u.backStats && u.backStats.received === before.received + 1 ? u : null;
    }, 3500, 50, '返回键只关闭作品资料抽屉');
    const backMs = Date.now() - tBack;
    assert(uiClosed.workspace === true && uiClosed.inLibrary === false, '关闭抽屉后应停留在工作区（未连带退页）', { uiHub, uiClosed });
    const after = uiClosed.backStats;
    assert(after.received === before.received + 1 && after.handledInApp === before.handledInApp + 1 && after.exitRequested === before.exitRequested, '返回键统计异常（应只关闭抽屉、不退出）', { before, after });
    assert(isForegroundMain(), '返回键后应用应仍在前台', { resumed: resumedLine(), focus: parseFocus() });
    return { ui0, opened: open, sheet: uiHub, backMs, uiClosed, stats: { received: after.received, handledInApp: after.handledInApp, exitRequested: after.exitRequested } };
  });

  // ---------------- 13b. 真实上游事件推送 + 关闭守卫（放在返回键回归之后：上游关闭守卫会自动 proceed 销毁虚拟窗口，之后不再 reload 该页面） ----------------
  await step('bridge.event_push', '真实上游事件推送 + 关闭守卫：aiNovelAPI.on("window:close-requested") 收到 window:close 触发事件；渲染层 useWindowCloseGuard 无未保存修改时自动 resolve-close(proceed) 关闭窗口；错误 requestId 返回 success:false', async () => {
    const r = await cdp.evalJson(`(async () => {
      const t0 = performance.now();
      const events = [];
      const beforeCount = window.__pkBridge.info().listeners['window:close-requested'] || 0;
      const off = window.aiNovelAPI.on('window:close-requested', (p) => events.push({ payload: p, at: Math.round(performance.now() * 10) / 10 }));
      const withOurs = window.__pkBridge.info().listeners['window:close-requested'] || 0;
      const closeRet = await window.aiNovelAPI.invoke('window:close');
      const deadline = Date.now() + 4000;
      while (events.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      const latencyMs = events.length ? Math.round((performance.now() - t0) * 10) / 10 : null;
      const requestId = events.length ? events[0].payload && events[0].payload.requestId : null;
      const bogusRet = await window.aiNovelAPI.invoke('window:resolve-close', 'bogus-id', 'cancel');
      // 上游渲染层 useWindowCloseGuard 在无未保存编辑时自动 resolve-close(proceed) → host 关闭虚拟窗口（windowCount → 0）
      let diag = null;
      const waitDiag = Date.now() + 4000;
      while (Date.now() < waitDiag) {
        diag = await window.aiNovelAPI.invoke('host:diagnostics');
        if (diag && diag.windowCount === 0) break;
        await new Promise((r) => setTimeout(r, 60));
      }
      const lateRet = requestId ? await window.aiNovelAPI.invoke('window:resolve-close', requestId, 'cancel') : null;
      off();
      const diagAfter = await window.aiNovelAPI.invoke('host:diagnostics');
      return {
        closeRet, eventCount: events.length, events, requestId, latencyMs, bogusRet, lateRet,
        listenersBefore: beforeCount, listenersWithOurs: withOurs,
        listenersAfterOff: window.__pkBridge.info().listeners,
        diag: { quitCalls: diagAfter.quitCalls, windowCount: diagAfter.windowCount, hostErrors: diagAfter.hostErrors, transportErrors: diagAfter.transportErrors },
      };
    })()`, { timeoutMs: 20000 });
    assert(deepEqual(r.closeRet, { success: true }), 'window:close 返回异常', r.closeRet);
    assert(r.eventCount === 1 && typeof r.requestId === 'string' && /^\d+:\d+$/.test(r.requestId), '未收到 window:close-requested 事件或 requestId 异常', r);
    assert(deepEqual(r.bogusRet, { success: false }), '错误 requestId 应返回 success:false', r.bogusRet);
    assert(r.diag.windowCount === 0, '上游关闭守卫未自动 proceed 关闭窗口（host windowCount 应归 0）', r);
    assert(deepEqual(r.lateRet, { success: false }), '已被渲染层消费的 requestId 再次 resolve-close 应返回 success:false', r.lateRet);
    assert(Array.isArray(r.diag.quitCalls) && r.diag.quitCalls.length === 0, '普通窗口关闭不应触发 app.quit', r.diag);
    // upstream renderer registers its own window:close-requested listener (useWindowCloseGuard);
    // off() must remove only ours: listener count returns to the pre-test count.
    assert(r.listenersWithOurs === r.listenersBefore + 1, '注册后监听数应 +1', { before: r.listenersBefore, withOurs: r.listenersWithOurs });
    assert((r.listenersAfterOff['window:close-requested'] || 0) === r.listenersBefore, 'off() 后应仅移除本测试注册的监听（恢复原计数）', { before: r.listenersBefore, after: r.listenersAfterOff });
    assert(r.diag.hostErrors.length === 0 && r.diag.transportErrors.length === 0, '宿主/传输错误非空', r.diag);
    return r;
  });

  // ---------------- 14. force-stop 重启后（新 Node 进程）持久化 ----------------
  await step('persist.restart', 'force-stop 重启（新 Node 进程）：config/globalGeneration/项目/ProjectCore/草稿仍在，同一主密钥指纹/重启前密文可解，logcat 无异常', async () => {
    const before = { pid, globalGeneration: results.state.globalGeneration, masterKeyFingerprint: results.state.masterKeyFingerprint };
    const relaunchInfo = await restartApp();
    const r = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const state = await window.aiNovelAPI.invoke('startup:get-state');
      const cfg = await window.aiNovelAPI.invoke('config:get');
      const info = await window.aiNovelAPI.invoke('host:runtime-info');
      const diag = await window.aiNovelAPI.invoke('host:diagnostics');
      const ping = await window.aiNovelAPI.invoke('host:ping');
      const keystoreRoundtrip = await window.aiNovelAPI.invoke('host:keystore-roundtrip', '重启后 Keystore 往返：书童 🖋️');
      const openProject = await window.aiNovelAPI.invoke('host:open-project', ${JSON.stringify(results.state.project.projectPath)});
      const dbInfo = await window.aiNovelAPI.invoke('host:db-info');
      const core = await window.aiNovelAPI.invoke('host:project-core-get');
      const draft1 = await window.aiNovelAPI.invoke('host:draft-get', ${results.state.drafts.d1Id});
      const draft2 = await window.aiNovelAPI.invoke('host:draft-get', ${results.state.drafts.d2Id});
      const draftList = await window.aiNovelAPI.invoke('host:draft-list');
      const mk = await P.getOrCreateMasterKey({});
      const mkFingerprint = typeof mk.fingerprint === 'string' ? mk.fingerprint : '';
      const mkRawReturned = Object.prototype.hasOwnProperty.call(mk, 'masterKeyBase64');
      const storedCipher = localStorage.getItem('pk_e2e_native_cipher');
      let nativeDecrypt = null;
      if (storedCipher) {
        try { const out = await P.decrypt({ b64: storedCipher }); nativeDecrypt = { ok: true, chars: out.plainChars, utf8Bytes: out.plainUtf8Bytes, expectedChars: ${results.state.nativePlainLen} }; }
        catch (e) { nativeDecrypt = { ok: false, code: e.code, message: String(e.message || '').slice(0, 160) }; }
      }
      const pb = window.__pkBridge.info();
      return {
        state, cfg, info, diag, ping, keystoreRoundtrip, openProject, dbInfo, core, draft1, draft2,
        draftListMeta: draftList.map((x) => ({ id: x.id, chapterNumber: x.chapterNumber, version: x.version })),
        masterKey: { bytes: mk.bytes, created: mk.created, alias: mk.alias, fingerprint: mkFingerprint, rawReturned: mkRawReturned },
        nativeDecrypt, pb, nodeInfo: window.__pkBridge.getNodeInfo(),
        nav: performance.getEntriesByType('navigation')[0] ? { domInteractive: Math.round(performance.getEntriesByType('navigation')[0].domInteractive), domContentLoadedEventEnd: Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd), loadEventEnd: Math.round(performance.getEntriesByType('navigation')[0].loadEventEnd) } : null,
      };
    })()`, { timeoutMs: 30000 });
    assert(String(r.ping.pid) === String(relaunchInfo.newPid) && String(r.pb.node.pid) === String(relaunchInfo.newPid), '重启后新 Node pid 不一致', { newPid: relaunchInfo.newPid, pingPid: r.ping.pid, bridgePid: r.pb.node.pid });
    assert(r.state && r.state.state === 'ready' && r.state.globalGeneration === before.globalGeneration, '重启后 startup:get-state / globalGeneration 异常', r.state);
    assert(r.info.globalGeneration === before.globalGeneration && r.info.channels.total === 328 && r.info.channels.upstream === 305 && r.info.channels.test === 23 && r.info.blockedCode === null, '重启后 runtime-info 异常', { gen: r.info.globalGeneration, channels: r.info.channels, blocked: r.info.blockedCode });
    assert(r.info.paths.userData === HOST_DATA_DIR_CANONICAL + '/ai-novel-writer' && r.info.paths.velaHome === HOST_DATA_DIR_CANONICAL + '/ai-novel-writer-data/generations/' + before.globalGeneration, '重启后路径关系异常', r.info.paths);
    const exp = results.state.expectedConfig;
    assert(r.cfg.theme === 'light' && r.cfg.editorFontSize === 18 && r.cfg.custom && r.cfg.custom.中文 === '书童' && r.cfg.custom.from === 'p2-2b-device' && r.cfg.custom.nonce === nonce, '重启后上游 config 持久化值丢失', { theme: r.cfg.theme, fontSize: r.cfg.editorFontSize, custom: r.cfg.custom });
    assert(r.cfg.proxy && r.cfg.proxy.enabled === false, '重启后 proxy 应为禁用', r.cfg.proxy);
    assert(r.diag.httpProxyCompat === 'polyfilled' && r.diag.safeStorage.available === true && r.diag.safeStorage.backend === EXPECTED_KEYSTORE_BACKEND, '重启后宿主诊断异常', { proxy: r.diag.httpProxyCompat, safe: r.diag.safeStorage });
    assert(r.diag.hostErrors.length === 0 && r.diag.transportErrors.length === 0, '重启后宿主/传输错误非空', { hostErrors: r.diag.hostErrors, transportErrors: r.diag.transportErrors });
    assert(r.keystoreRoundtrip && r.keystoreRoundtrip.available === true && r.keystoreRoundtrip.backend === EXPECTED_KEYSTORE_BACKEND && r.keystoreRoundtrip.roundtripOk === true && r.keystoreRoundtrip.randomizedIv === true && r.keystoreRoundtrip.containsPlaintext === false, '重启后 host:keystore-roundtrip 失败', r.keystoreRoundtrip);
    assert(r.openProject && r.openProject.success === true && r.openProject.projectId === results.state.project.projectId && r.openProject.projectPath === results.state.project.projectPath, '重启后 host:open-project 失败', r.openProject);
    assert(r.dbInfo.schemaVersion === 13 && r.dbInfo.userVersion === 13 && r.dbInfo.tableCount === 55 && r.dbInfo.viewCount === 4 && r.dbInfo.journalMode.toLowerCase() === 'wal' && r.dbInfo.integrity === 'ok' && r.dbInfo.foreignKeyCheckCount === 0, '重启后 DB 信息异常', { schema: r.dbInfo.schemaVersion, tables: r.dbInfo.tableCount, views: r.dbInfo.viewCount, integrity: r.dbInfo.integrity });
    assert(r.core && r.core.projectName === projectName && r.core.writingStyle === '冷峻紧凑，白描为主' && r.core.coreOutline.startsWith('少年在雪夜') && r.core.totalChapters === 120 && r.core.wordsPerChapter === 3000, '重启后 ProjectCore 未持久化', r.core);
    assert(r.draft1 && r.draft1.id === results.state.drafts.d1Id && r.draft1.content === results.state.drafts.revisedContent && r.draft1.chapterNumber === 1, '重启后草稿 v1 修订内容未持久化', { id: r.draft1 && r.draft1.id, content: r.draft1 && String(r.draft1.content).slice(0, 60) });
    assert(r.draft2 && r.draft2.id === results.state.drafts.d2Id && r.draft2.content === results.state.drafts.draft2Content && r.draft2.version === 2, '重启后草稿 v2 未持久化', { id: r.draft2 && r.draft2.id, version: r.draft2 && r.draft2.version });
    assert(r.draftListMeta.length >= 2 && r.draftListMeta.some((x) => x.id === results.state.drafts.d1Id) && r.draftListMeta.some((x) => x.id === results.state.drafts.d2Id), '重启后 draft-list 缺少草稿', r.draftListMeta);
    assert(r.masterKey.bytes === 32 && r.masterKey.alias === 'pagekin_master_aes256_gcm' && r.masterKey.fingerprint === before.masterKeyFingerprint, '重启后主密钥指纹变化（未持久复用）', { before: before.masterKeyFingerprint, after: r.masterKey.fingerprint });
    assert(r.masterKey.created === false && r.masterKey.rawReturned === false, '重启后主密钥应复用（created=false）且不返回原始密钥', r.masterKey);
    assert(r.nativeDecrypt && r.nativeDecrypt.ok === true && r.nativeDecrypt.chars === r.nativeDecrypt.expectedChars, '重启前原生 Keystore 密文重启后无法解密', r.nativeDecrypt);
    assert(r.pb.secureBoot && r.pb.secureBoot.masterKeyDelivered === true && r.pb.secureBoot.masterKeyCreated === false && r.pb.secureBoot.masterKeyBytes === 32, '重启后 secureBoot 异常', r.pb.secureBoot);
    // 磁盘文件与 logcat
    const lsFiles = runAsSh('ls -la files files/ai-novel-writer-data files/ai-novel-writer-data/generations');
    assert(/ai-novel-writer-data/.test(lsFiles) && /generations/.test(lsFiles), '磁盘数据目录异常', lsFiles);
    const projectRel = results.state.project.projectPath.replace(HOST_DATA_DIR_CANONICAL, 'files');
    const lsProject = runAsSh('ls -la ' + projectRel + ' ' + projectRel + '/.ai-novel');
    assert(/\.ai-novel/.test(lsProject) && /project\.db/.test(lsProject), '磁盘项目文件缺失', lsProject);
    const cfgPathRel = ('files/ai-novel-writer-data/generations/' + before.globalGeneration + '/config.json');
    const cfgDisk = runAsSh('cat ' + cfgPathRel);
    assert(/"theme": "light"/.test(cfgDisk) && /"editorFontSize": 18/.test(cfgDisk) && new RegExp('"nonce": "' + nonce + '"').test(cfgDisk), '磁盘 VELA_HOME/config.json 内容未持久化', cfgDisk.slice(0, 500));
    const logRaw = appTagLogcat();
    const hostStartup = parseHostStartup(logRaw);
    const errs = logcatErrors(logRaw);
    assert(hostStartup && hostStartup.channels && hostStartup.channels.total === 328, '重启后 logcat 缺少 host 启动完成日志', hostStartup);
    assert(hostStartup.keystore && hostStartup.keystore.source === 'pk_master_key_file', '重启后登录日志 keystore 来源异常（应为一次性主密钥文件）', hostStartup.keystore);
    assert(errs.hostErrors.length === 0 && errs.nodeErrors.length === 0 && errs.fatal.length === 0, '重启后 logcat 出现错误', errs);
    const navLine = r.nav;
    results.environment.restart = {
      beforePid: before.pid, newPid: relaunchInfo.newPid, pidGone: relaunchInfo.pidGone, amStart: relaunchInfo.launch,
      bridgeTimings: r.pb.timings, navigation: r.nav, hostStartup,
      checks: { configPersisted: true, projectPersisted: true, masterKeyReused: true, nativeDecryptAcrossRestart: true, sameGlobalGeneration: true },
    };
    return {
      beforePid: before.pid, newPid: relaunchInfo.newPid, pidGone: relaunchInfo.pidGone, amStart: relaunchInfo.launch,
      state: r.state, cfg: { theme: r.cfg.theme, editorFontSize: r.cfg.editorFontSize, custom: r.cfg.custom, proxy: r.cfg.proxy },
      info: { channels: r.info.channels.total, globalGeneration: r.info.globalGeneration, paths: r.info.paths, timings: r.info.timings },
      openProject: r.openProject,
      db: { schemaVersion: r.dbInfo.schemaVersion, tableCount: r.dbInfo.tableCount, viewCount: r.dbInfo.viewCount, journalMode: r.dbInfo.journalMode, integrity: r.dbInfo.integrity },
      core: { projectName: r.core.projectName, writingStyle: r.core.writingStyle, totalChapters: r.core.totalChapters, wordsPerChapter: r.core.wordsPerChapter },
      drafts: { d1: { id: r.draft1.id, chapterNumber: r.draft1.chapterNumber, wordCount: r.draft1.wordCount, contentLen: r.draft1.content.length }, d2: { id: r.draft2.id, version: r.draft2.version }, listCount: r.draftListMeta.length },
      masterKey: r.masterKey, nativeDecrypt: r.nativeDecrypt, keystoreRoundtrip: r.keystoreRoundtrip, secureBoot: r.pb.secureBoot,
      bridgeTimings: r.pb.timings, navigation: navLine, hostStartup,
      disk: { lsFiles: lsFiles.split(/\r?\n/), lsProject: lsProject.split(/\r?\n/), cfgDiskSample: cfgDisk.slice(0, 240) },
    };
  });

  // ---------------- 15. APK 产物 + assets 完整性 ----------------
  await step('apk.artifact', 'APK 大小/SHA-256/badging/权限/minSdk/targetSdk，且 APK assets/public/nodejs 含全部 7 个文件（含 node_modules/better-sqlite3）', async () => {
    const buf = fs.readFileSync(APK_FILE);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    let badging = '';
    let xmltree = '';
    try {
      badging = execFileSync(AAPT2, ['dump', 'badging', APK_FILE], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
      xmltree = execFileSync(AAPT2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', APK_FILE], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
    } catch (e) {
      throw new Error('aapt2 执行失败: ' + String(e.message || e).slice(0, 300));
    }
    const permissions = Array.from(new Set((badging.match(/uses-permission: name='([^']+)'/g) || []).map((s) => s.replace(/^uses-permission: name='/, '').replace(/'$/, '')))).sort();
    const nativeCode = (badging.match(/native-code: (.+)/) || [])[1] || null;
    const zipList = execFileSync('tar', ['-tf', APK_FILE], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 }).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const expectedAssets = [
      'assets/public/nodejs/index.js',
      'assets/public/nodejs/package.json',
      'assets/public/nodejs/pagekin-host.mjs',
      'assets/public/nodejs/node_modules/better-sqlite3/core.cjs',
      'assets/public/nodejs/node_modules/better-sqlite3/index.cjs',
      'assets/public/nodejs/node_modules/better-sqlite3/index.mjs',
      'assets/public/nodejs/node_modules/better-sqlite3/package.json',
    ];
    const missingAssets = expectedAssets.filter((a) => !zipList.includes(a));
    const info = {
      apkBytes: buf.length,
      apkSha256: sha.toUpperCase(),
      packageName: (badging.match(/package: name='([^']+)'/) || [])[1] || null,
      versionName: (badging.match(/versionName='([^']+)'/) || [])[1] || null,
      sdkVersion: (badging.match(/minSdkVersion:'([^']+)'/) || [])[1] || null,
      targetSdkVersion: (badging.match(/targetSdkVersion:'([^']+)'/) || [])[1] || null,
      nativeCode,
      permissions,
      assets: { expected: expectedAssets, missing: missingAssets, nodejsEntries: zipList.filter((e) => e.startsWith('assets/public/nodejs/')) },
      manifest: {
        allowBackupFalse: /allowBackup\(0x01010280\)=false/.test(xmltree),
        usesCleartextTrafficFalse: /usesCleartextTraffic\(0x010104ec\)=false/.test(xmltree),
        debuggableTrue: /debuggable\(0x0101000f\)=true/.test(xmltree),
      },
    };
    assert(info.packageName === PKG, 'APK 包名异常: ' + info.packageName, info);
    assert(info.sdkVersion === '26' && info.targetSdkVersion === '37', 'minSdk/targetSdk 异常', { sdk: info.sdkVersion, target: info.targetSdkVersion });
    assert(nativeCode && /x86_64/.test(nativeCode) && /arm64-v8a/.test(nativeCode), 'native-code 缺 x86_64/arm64-v8a', nativeCode);
    assert(['android.permission.INTERNET', 'android.permission.FOREGROUND_SERVICE', 'android.permission.FOREGROUND_SERVICE_DATA_SYNC', 'android.permission.POST_NOTIFICATIONS', 'android.permission.WAKE_LOCK', PKG + '.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION'].every((p) => permissions.includes(p)), 'APK 权限缺少预期项', permissions);
    assert(missingAssets.length === 0, 'APK assets 缺少 nodejs 文件: ' + missingAssets.join(', '), info.assets);
    results.meta.apkBytes = buf.length;
    results.meta.apkSha256 = info.apkSha256;
    return info;
  });

  // ---------------- 16. logcat 健康总结 ----------------
  await step('log.health', 'logcat 健康：无 FATAL / 无 Node 未捕获异常 / 无 hostBootFailed / NodejsPlugin 仅预期 ExperimentalWarning', async () => {
    const full = adb('logcat', '-d').out;
    const errs = logcatErrors(full);
    const hostLines = hostLogLines(full);
    const startupLines = hostLines.filter((l) => l.includes('host runtime 启动完成'));
    const invokeLines = hostLines.filter((l) => l.includes(' invoke '));
    const summary = {
      hostLogLineCount: hostLines.length,
      startupLineCount: startupLines.length,
      invokeLogLineCount: invokeLines.length,
      nodeErrorLines: errs.nodeErrors,
      hostErrorLines: errs.hostErrors,
      fatalLines: errs.fatal,
      experimentalWarningPresent: /ExperimentalWarning: SQLite is an experimental feature/.test(full),
    };
    assert(errs.fatal.length === 0, 'logcat 出现崩溃/FATAL', errs.fatal);
    assert(errs.hostErrors.length === 0, 'logcat 出现 host 未捕获异常', errs.hostErrors);
    assert(errs.nodeErrors.length === 0, 'logcat NodejsPlugin 出现非预期 error 行', errs.nodeErrors);
    assert(startupLines.length >= 2, '应有冷启动与重启两次 host runtime 启动日志', summary);
    results.environment.logcat = summary;
    return { ...summary, recentHostLines: hostLines.slice(-12).map((l) => l.slice(0, 500)) };
  });

  // 收尾：点亮并回到应用前台
  adb('shell', 'input', 'keyevent', '224');
  amStartW();
}

(async () => {
  try {
    await main();
  } catch (e) {
    console.error('\n[FATAL] ' + ((e && e.stack) || e));
    results.fatal = String((e && e.stack) || e).slice(0, 3000);
  } finally {
    if (cdp) cdp.close();
    results.meta.finishedAt = nowIso();
    const passed = results.tests.filter((t) => t.pass).length;
    const failed = results.tests.filter((t) => !t.pass).length;
    results.summary = { total: results.tests.length, passed, failed, allPassed: failed === 0 && !results.fatal, failedIds: results.tests.filter((t) => !t.pass).map((t) => t.id) };
    save();
    console.log('\n===== SUMMARY =====');
    console.log(JSON.stringify(results.summary, null, 1));
    console.log('results written to ' + OUT_FILE);
    process.exit(failed > 0 || results.fatal ? 1 : 0);
  }
})();
