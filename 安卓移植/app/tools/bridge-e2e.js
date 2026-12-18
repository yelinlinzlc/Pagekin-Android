'use strict';

/*
 * 书童 Pagekin 开发壳 P1-2 桥接层自动化验收脚本
 * - 通过 adb 操作模拟器（默认 127.0.0.1:21503），通过 WebView DevTools CDP Runtime.evaluate 驱动页面
 * - 覆盖：原型 UI、app:ping、1MB 中文往返、20 并发 id 关联、错误封套、send/zoom、超时、
 *        config/state 持久化与损坏 JSON、run 任务事件/取消/多任务、Keystore/设备信息、
 *        force-stop 重启持久化、前台服务 + HOME/灭屏 30-60s 后台连续性、APK 信息
 * - 结果写入 app/build-output/bridge-test-results.json
 *
 * 运行：node tools/bridge-e2e.js   （宿主 Node >= 22，内置 WebSocket/fetch）
 * P1-9 release/R8 验证用环境变量（默认不传 → 原 P1-2 行为完全不变）：
 *   PK_RESULTS_FILE=...  结果 JSON 路径（默认 build-output/bridge-test-results.json）
 *   PK_APK_FILE=...      校验的 APK 路径（默认 build-output/pagekin-dev-shell-debug.apk）
 *   PK_RELEASE_CHECK=1   追加 release 专用断言：captureScreen 返回 DEBUG_ONLY、Manifest 非 debuggable/allowBackup=false 等
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build-output');
// P1-9：默认仍写 bridge-test-results.json 并校验 pagekin-dev-shell-debug.apk（P1-2 行为不变）；
// release R8 验证时用 PK_RESULTS_FILE / PK_APK_FILE 指向独立产物，避免覆盖已有 debug 结果。
const OUT_FILE = process.env.PK_RESULTS_FILE ? path.resolve(process.env.PK_RESULTS_FILE) : path.join(OUT_DIR, 'bridge-test-results.json');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const AAPT2 = process.env.AAPT2 || 'D:\\android-sdk\\build-tools\\37.0.0\\aapt2.exe';
const SERIAL = process.env.PK_SERIAL || '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const CDP_PORT = Number(process.env.CDP_PORT || 9225);
const APK_FILE = process.env.PK_APK_FILE ? path.resolve(process.env.PK_APK_FILE) : path.join(OUT_DIR, 'pagekin-dev-shell-debug.apk');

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
// P1-9：debug 包用 run-as 读应用私有目录；release（non-debuggable）run-as 会被拒绝，
// 若设备 adb shell 为 root（本机 MEmu 模拟器）则直接访问 /data/data/<pkg>/files 做等价校验。
let fsMode = 'none';
function detectFsMode() {
  const p = adb('shell', 'run-as', PKG, 'id');
  if (p.ok && !/not debuggable/i.test(p.out)) return 'run-as';
  const r = adb('shell', 'id');
  if (/^uid=0\(root\)/.test(r.out)) return 'root';
  return 'none';
}
const PKG_FILES_PATH = '/data/data/' + PKG + '/files';
function fsList() {
  if (fsMode === 'run-as') return adbOk('shell', 'run-as', PKG, 'ls', '-la', 'files');
  if (fsMode === 'root') return adbOk('shell', 'ls', '-la', PKG_FILES_PATH);
  throw new Error('无法读取应用私有目录（既不可 run-as 也无 root）: fsMode=' + fsMode);
}
function fsListDbAndConfig() {
  if (fsMode === 'run-as') return adbOk('shell', "run-as " + PKG + " sh -c 'ls -la files/state.db* files/config.json'");
  if (fsMode === 'root') return adbOk('shell', 'ls', '-la', PKG_FILES_PATH + '/state.db*', PKG_FILES_PATH + '/config.json');
  throw new Error('无法读取应用私有目录: fsMode=' + fsMode);
}
function fsWriteCorruptConfig() {
  if (fsMode === 'run-as') return adbOk('shell', "run-as " + PKG + " sh -c 'printf %s \"{bad json\" > files/config.json'");
  if (fsMode === 'root') return adbOk('shell', "sh -c 'printf %s \"{bad json\" > " + PKG_FILES_PATH + "/config.json'");
  throw new Error('无法写入应用私有目录: fsMode=' + fsMode);
}
function fsCatConfig() {
  if (fsMode === 'run-as') return adbOk('shell', 'run-as', PKG, 'cat', 'files/config.json');
  if (fsMode === 'root') return adbOk('shell', 'cat', PKG_FILES_PATH + '/config.json');
  throw new Error('无法读取应用私有目录: fsMode=' + fsMode);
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
async function waitAppReady(cdp, timeoutMs = 25000) {
  return await waitFor(async () => {
    const s = await cdp.evaluate("JSON.stringify({ ready: !!(window.__pkBridge && window.__pkBridge.isReady()), ui: !!(document.querySelector('#app') && document.querySelector('#app').children.length > 0), hasApi: typeof window.aiNovelAPI, hasBridge: !!window.__pkBridge })");
    const o = JSON.parse(s);
    return o.ready && o.ui && o.hasApi === 'object' && o.hasBridge ? o : null;
  }, timeoutMs, 200, '桥接 ready + 原型 UI 渲染');
}
function collectErrors(cdp, fromIndex) {
  const exceptions = [];
  const consoleErrors = [];
  const nativeBridgeRejections = [];
  const logErrors = [];
  for (let i = fromIndex; i < cdp.events.length; i++) {
    const e = cdp.events[i];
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
      // Capacitor debug 桥接在任意 native 插件调用返回 success:false 时会用 console.error(plainObject) 记录（logFromNative），
      // 例如页面 reload 时 Nodejs.start 预期返回 NODE_ALREADY_RUNNING。归类为 nativeBridgeRejections，不算应用 JS 报错。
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
function filterDumpsysServices(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  return lines.filter((l) => /TaskForegroundService|isForeground|foregroundId|foregroundNoti|channel=background_task/.test(l)).map((l) => l.trim().slice(0, 400)).slice(0, 30);
}
function parsePower(raw) {
  const m = String(raw || '').match(/mWakefulness=(\w+)/);
  const d = String(raw || '').match(/Display Power: state=(\w+)/);
  return { wakefulness: m ? m[1] : null, displayPower: d ? d[1] : null };
}
function parseFocus(raw) {
  const lines = String(raw || '').split(/\r?\n/).filter((l) => /mCurrentFocus|mFocusedApp/.test(l));
  return lines.map((l) => l.trim().slice(0, 240));
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
let cdp = null;
let pid = '';
let nonce = '';
let expectedKvValue = null;

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fsMode = detectFsMode();
  results.meta.fsAccess = fsMode;
  save();

  // ---------------- 冷启动（force-stop 后） ----------------
  adb('shell', 'am', 'force-stop', PKG);
  await sleep(800);
  adb('logcat', '-c');
  const coldLaunch = amStartW();
  pid = await waitFor(() => { const p = getPid(); return p || null; }, 10000, 150, '应用进程启动');
  forwardCdp(pid);
  const target = await waitForTarget(pid);
  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.connect();
  await waitAppReady(cdp, 25000);
  const coldInfo = await cdp.evalJson('(() => ({ bridge: window.__pkBridge.info(), nav: performance.getEntriesByType("navigation")[0] ? { domInteractive: Math.round(performance.getEntriesByType("navigation")[0].domInteractive), domContentLoadedEventEnd: Math.round(performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd), loadEventEnd: Math.round(performance.getEntriesByType("navigation")[0].loadEventEnd) } : null, href: location.href, ua: navigator.userAgent, viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio } }))()');
  results.environment.coldStart = { pid, amStart: coldLaunch, ...coldInfo };

  // ---------------- 1. 原型 UI 渲染 / aiNovelAPI 存在 ----------------
  await step('ui.render', '原型 UI 正常渲染且 window.aiNovelAPI 存在（契约方法齐全）', async () => {
    const ui = await cdp.evalJson(`(async () => {
      try { await document.fonts.ready; } catch (_) {}
      const appEl = document.querySelector('#app');
      return {
        title: document.title,
        lang: document.documentElement.lang,
        theme: document.documentElement.dataset.theme,
        screen: window.PK && PK.state && PK.state.screen,
        appChildren: appEl ? appEl.children.length : 0,
        appHtmlLen: appEl ? appEl.innerHTML.length : 0,
        appTextSample: appEl ? appEl.innerText.replace(/\\s+/g, ' ').slice(0, 160) : '',
        hasDevShell: !!document.querySelector('.dev-shell'),
        hasPhoneFrame: !!document.querySelector('.phone-frame'),
        fontStatus: document.fonts ? document.fonts.status : null,
        fontCount: document.fonts ? document.fonts.size : null,
        fontSerifLoaded: document.fonts ? document.fonts.check('16px "Noto Serif SC"') : null,
        icons: window.PK_ICONS ? Object.keys(window.PK_ICONS).length : 0,
        screens: window.PK_SCREENS && PK_SCREENS.SCREENS ? Object.keys(PK_SCREENS.SCREENS).length : 0,
        sheets: window.PK_SCREENS && PK_SCREENS.SHEETS ? Object.keys(PK_SCREENS.SHEETS).length : 0,
        apiType: typeof window.aiNovelAPI,
        apiMethods: window.aiNovelAPI ? ['invoke','on','once','send','setZoomLevel','setZoomFactor','getZoomLevel'].filter(k => typeof window.aiNovelAPI[k] === 'function') : [],
        bridgeVersion: window.__pkBridge && window.__pkBridge.version,
        bridgeProtocol: window.__pkBridge && window.__pkBridge.protocol,
        bridgeReady: window.__pkBridge && window.__pkBridge.isReady(),
        href: location.href,
        scripts: Array.from(document.scripts).map(s => s.getAttribute('src')).filter(Boolean),
      };
    })()`);
    assert(ui.appChildren > 0 && ui.appHtmlLen > 2000, '原型 UI 未渲染', ui);
    assert(ui.screen === 'library', '原型默认页应为 library，实际 ' + ui.screen, ui);
    assert(ui.apiType === 'object' && deepEqual(ui.apiMethods, ['invoke', 'on', 'once', 'send', 'setZoomLevel', 'setZoomFactor', 'getZoomLevel']), 'aiNovelAPI 方法不齐', ui);
    assert(ui.scripts[0] === 'bridge-shim.js', 'bridge-shim.js 应为第一个脚本', ui.scripts);
    assert(ui.bridgeReady === true && ui.bridgeVersion === '0.1.0', '__pkBridge 未就绪', ui);
    assert(ui.screens >= 20 && ui.icons >= 100, '原型 screens/icons 未完整加载', ui);
    return ui;
  });

  // ---------------- 2. app:ping / app:info ----------------
  await step('bridge.ping', 'invoke("app:ping") 返回 Node 运行时信息，app:info/sqlite 可用', async () => {
    const r = await cdp.evalJson(`(async () => {
      const t0 = performance.now();
      const ping = await window.aiNovelAPI.invoke('app:ping');
      const pingMs = Math.round((performance.now() - t0) * 10) / 10;
      const info = await window.aiNovelAPI.invoke('app:info');
      const bridge = window.__pkBridge.info();
      return { ping, pingMs, info, bridge };
    })()`);
    assert(r.ping && r.ping.ok === true, 'app:ping.ok 不为 true', r.ping);
    assert(typeof r.ping.version === 'string' && /^v24\./.test(r.ping.node), 'Node 版本异常: ' + r.ping.node, r.ping);
    assert(r.ping.platform === 'android' && r.ping.arch === 'x64', '平台/架构异常', r.ping);
    assert(r.ping.datadir === '/data/user/0/com.pagekin.shutong/files', 'datadir 异常: ' + r.ping.datadir, r.ping);
    assert(String(r.ping.pid) === pid, 'Node pid 与应用 pid 不一致', { pingPid: r.ping.pid, adbPid: pid });
    assert(r.info && r.info.sqlite && r.info.sqlite.available === true, 'node:sqlite 不可用', r.info && r.info.sqlite);
    assert(r.info.sqlite.journalMode === 'wal', 'state.db 不是 WAL: ' + r.info.sqlite.journalMode, r.info.sqlite);
    assert(r.bridge.ready === true && r.bridge.node && String(r.bridge.node.pid) === pid, '__pkBridge 信息异常', r.bridge);
    results.environment.coldStart.pingLatencyMs = r.pingMs;
    results.environment.coldStart.bridgeAtPing = r.bridge.timings;
    return {
      ping: r.ping,
      pingMs: r.pingMs,
      info: {
        version: r.info.version, node: r.info.node, platform: r.info.platform, arch: r.info.arch, datadir: r.info.datadir, pid: r.info.pid,
        sqlite: r.info.sqlite, config: r.info.config, versions: r.info.versions, os: r.info.os, dataFiles: r.info.dataFiles,
        warnings: r.info.warnings, memory: r.info.memory,
      },
      bridgeTimings: r.bridge.timings,
      navigation: r.bridge.navigation,
      amStart: coldLaunch,
    };
  });

  // ---------------- 3. 页面 reload 无 JS 报错 + 重新握手 ----------------
  await step('ui.reload', '页面 reload 后无 JS 异常/报错，原型仍渲染，桥接经 ipc:handshake 重新就绪', async () => {
    const before = JSON.parse(await cdp.evaluate("JSON.stringify({ pid: window.__pkBridge.getNodeInfo().pid, ui: document.querySelector('#app').children.length })"));
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');
    const mark = cdp.events.length;
    await cdp.evaluate("setTimeout(function(){ location.reload(); }, 30); 'scheduled'");
    await sleep(300);
    await waitAppReady(cdp, 15000);
    await sleep(400);
    const errs = collectErrors(cdp, mark);
    const after = await cdp.evalJson(`(() => ({
      ready: window.__pkBridge.isReady(),
      node: window.__pkBridge.getNodeInfo(),
      timings: window.__pkBridge.info().timings,
      stats: window.__pkBridge.getStats(),
      uiChildren: document.querySelector('#app').children.length,
      screen: window.PK && PK.state && PK.state.screen,
      apiType: typeof window.aiNovelAPI,
      pingOk: null,
    }))()`);
    const ping = await cdp.evalJson(`(async () => await window.aiNovelAPI.invoke('app:ping'))()`);
    // favicon 等资源 404 不算 JS 报错，但一并记录
    const relevantLogErrors = errs.logErrors.filter((e) => !/favicon/.test(e.url || '') && !/favicon/.test(e.text || ''));
    const details = { before, after, ping, jsErrors: errs, relevantLogErrors };
    assert(errs.exceptions.length === 0, 'reload 期间出现 JS exception: ' + JSON.stringify(errs.exceptions).slice(0, 500), details);
    assert(errs.consoleErrors.length === 0, 'reload 期间出现 console.error: ' + JSON.stringify(errs.consoleErrors).slice(0, 500), details);
    assert(after.ready === true && after.uiChildren > 0 && after.screen === 'library' && after.apiType === 'object', 'reload 后未恢复渲染/桥接', details);
    assert(String(after.node.pid) === String(before.pid), 'reload 后 Node 进程应保持不变', details);
    assert(after.node.reason === 'handshake', 'reload 后应通过 handshake 重新就绪，实际 reason=' + after.node.reason, details);
    assert(after.stats.listenerReattaches >= 1 || after.timings.handshakeDelayFromShimMs < 300, 'reload 后桥接就绪异常（无监听重挂且握手延迟过长）', { stats: after.stats, timings: after.timings });
    assert(ping && ping.ok === true && String(ping.pid) === String(before.pid), 'reload 后 app:ping 失败', ping);
    return details;
  });

  // ---------------- 4. 契约：失败封套原样返回 / JSON echo / 错误码 ----------------
  await step('bridge.contract', '上游失败封套原样 resolve、JSON echo、未知通道/非法参数 reject 且带 code', async () => {
    const r = await cdp.evalJson(`(async () => {
      const out = {};
      const env = { success: false, failure: { code: 'TEST_FAILURE', note: { key: 'error.unregisteredCode' } }, extra: { a: 1 } };
      const gotEnv = await window.aiNovelAPI.invoke('echo:echo', env);
      out.envelopePassthrough = JSON.stringify(gotEnv) === JSON.stringify(env);
      out.envelopeRaw = gotEnv;
      const obj = { 中文键: '书童 Pagekin 桥接测试', 嵌套: { 列表: [1, '二', { 三: true, 空值: null }], 浮点: 3.14159, 负数: -42 }, 符号: '引号" \\\\ 换行\\n制表\\t<tag>&amp;', 数组: ['甲', '乙', '丙'] };
      const gotObj = await window.aiNovelAPI.invoke('echo:echo', obj);
      out.jsonEcho = JSON.stringify(gotObj) === JSON.stringify(obj);
      out.jsonEchoChars = JSON.stringify(obj).length;
      const cases = {
        unknownChannel: () => window.aiNovelAPI.invoke('no:such:channel', 1, 2),
        unknownEcho: () => window.aiNovelAPI.invoke('echo:nope'),
        invalidArgStateSet: () => window.aiNovelAPI.invoke('state:set', 'only-key'),
        invalidArgRunStart: () => window.aiNovelAPI.invoke('run:start', { durationMs: -1 }),
        ipcInternalChannel: () => window.aiNovelAPI.invoke('ipc:invoke', 1, 'x', []),
        emptyChannel: () => window.aiNovelAPI.invoke(''),
        configBadArg: () => window.aiNovelAPI.invoke('config:set', [1, 2, 3]),
      };
      out.errors = {};
      for (const name of Object.keys(cases)) {
        try {
          const v = await cases[name]();
          out.errors[name] = { rejected: false, value: v };
        } catch (e) {
          out.errors[name] = { rejected: true, name: e.name, message: e.message, code: e.code, isError: e instanceof Error };
        }
      }
      return out;
    })()`);
    assert(r.envelopePassthrough === true, '上游 {success:false,failure} 未原样返回', r);
    assert(r.jsonEcho === true, 'JSON echo 不一致', r);
    assert(r.errors.unknownChannel.rejected && r.errors.unknownChannel.code === 'UNKNOWN_CHANNEL' && r.errors.unknownChannel.isError, '未知通道错误不符', r.errors.unknownChannel);
    assert(r.errors.unknownEcho.rejected && r.errors.unknownEcho.code === 'UNKNOWN_CHANNEL', '未知通道（echo）错误不符', r.errors.unknownEcho);
    assert(r.errors.invalidArgStateSet.rejected && r.errors.invalidArgStateSet.code === 'INVALID_ARGUMENT', 'state:set 参数校验不符', r.errors.invalidArgStateSet);
    assert(r.errors.invalidArgRunStart.rejected && r.errors.invalidArgRunStart.code === 'INVALID_ARGUMENT', 'run:start 参数校验不符', r.errors.invalidArgRunStart);
    assert(r.errors.ipcInternalChannel.rejected && r.errors.ipcInternalChannel.code === 'UNKNOWN_CHANNEL', 'ipc:* 保留通道应 UNKNOWN_CHANNEL', r.errors.ipcInternalChannel);
    assert(r.errors.emptyChannel.rejected && r.errors.emptyChannel.code === 'INVALID_CHANNEL', '空通道应为 INVALID_CHANNEL', r.errors.emptyChannel);
    assert(r.errors.configBadArg.rejected && r.errors.configBadArg.code === 'INVALID_ARGUMENT', 'config:set 参数校验不符', r.errors.configBadArg);
    return r;
  });

  // ---------------- 5. send（单向）与 zoom 内存 API ----------------
  await step('bridge.send_zoom', 'send 单向消息到达 Node；setZoomLevel/setZoomFactor/getZoomLevel 内存保存', async () => {
    const r = await cdp.evalJson(`(async () => {
      const before = (await window.aiNovelAPI.invoke('app:info')).sentFromWeb;
      window.aiNovelAPI.send('client:log', 'hello-send', { n: 1, 中文: '单向消息' });
      window.aiNovelAPI.send('not:registered', 'ignored');
      await new Promise((resolve) => setTimeout(resolve, 350));
      const after = (await window.aiNovelAPI.invoke('app:info')).sentFromWeb;
      const l0 = window.aiNovelAPI.getZoomLevel();
      window.aiNovelAPI.setZoomLevel(2);
      const l2 = window.aiNovelAPI.getZoomLevel();
      window.aiNovelAPI.setZoomFactor(1.44);
      const lf = window.aiNovelAPI.getZoomLevel();
      window.aiNovelAPI.setZoomLevel(0);
      const lr = window.aiNovelAPI.getZoomLevel();
      return { before, after, l0, l2, lf, expectedFactorLevel: Math.log(1.44) / Math.log(1.2), lr };
    })()`);
    assert(r.after.sendCount === r.before.sendCount + 1, 'client:log 未计数（send 未到达 Node）', r);
    assert(r.after.last && deepEqual(r.after.last.args, ['hello-send', { n: 1, 中文: '单向消息' }]), 'send 参数不一致', r.after.last);
    assert(r.l2 === 2 && Math.abs(r.lf - r.expectedFactorLevel) < 1e-9 && r.lr === 0, 'zoom API 返回值异常', r);
    return r;
  });

  // ---------------- 6. 1MB 中文字符串往返 + SHA-256 + 耗时 ----------------
  await step('bridge.big1mb', '1MB 中文字符串（1,048,576 字符 / 3,145,728 字节）invoke 往返，SHA-256 一致', async () => {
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
      const out = await window.aiNovelAPI.invoke('echo:echo', s);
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

  // ---------------- 7. 并发 20 请求（id 关联 + 乱序完成） ----------------
  await step('bridge.concurrent20', '并发 20 个请求各自正确对应（乱序完成，id 关联无串台）', async () => {
    const r = await cdp.evalJson(`(async () => {
      const t0 = performance.now();
      const completionOrder = [];
      const jobs = [];
      for (let i = 0; i < 20; i++) {
        const delay = (20 - i) * 8;
        jobs.push(window.aiNovelAPI.invoke('debug:delay', { ms: delay, value: { i, tag: '并发#' + i, text: '书童'.repeat(i + 1) } }).then(
          (v) => { completionOrder.push(i); return { i, delay, v }; },
          (e) => ({ i, delay, error: { message: e.message, code: e.code } })
        ));
      }
      const res = await Promise.all(jobs);
      const totalMs = Math.round((performance.now() - t0) * 10) / 10;
      const mismatches = [];
      for (const x of res) {
        if (x.error) { mismatches.push({ i: x.i, error: x.error }); continue; }
        if (!x.v || x.v.delayedMs !== x.delay || !x.v.value || x.v.value.i !== x.i || x.v.value.tag !== '并发#' + x.i || x.v.value.text !== '书童'.repeat(x.i + 1)) mismatches.push({ i: x.i, got: x.v });
      }
      const echoJobs = await Promise.all(Array.from({ length: 20 }, (_, i) => window.aiNovelAPI.invoke('echo:echo', { seq: i, s: 'echo-' + i }).then((v) => ({ i, v }))));
      const echoMismatch = echoJobs.filter((x) => !x.v || x.v.seq !== x.i || x.v.s !== 'echo-' + x.i).map((x) => x.i);
      return { count: res.length, totalMs, mismatches, completionOrder, outOfOrder: completionOrder.some((v, idx) => idx > 0 && v < completionOrder[idx - 1]), echoCount: echoJobs.length, echoMismatch, stats: window.__pkBridge.getStats() };
    })()`, { timeoutMs: 30000 });
    assert(r.count === 20 && r.mismatches.length === 0, '并发请求结果错配', r);
    assert(r.outOfOrder === true, '并发请求未出现乱序完成（测试未覆盖乱序）', r.completionOrder);
    assert(r.echoCount === 20 && r.echoMismatch.length === 0, 'echo 并发结果错配', r);
    return r;
  });

  // ---------------- 8. 超时策略（自定义超时 / 通道超时 / 0 不超时） ----------------
  await step('bridge.timeout', '超时：默认 30s，invokeWithTimeout / setChannelTimeout 生效，0 不超时', async () => {
    const r = await cdp.evalJson(`(async () => {
      const t0 = performance.now();
      let timeout1 = null;
      try { await window.__pkBridge.invokeWithTimeout(80, 'debug:delay', { ms: 400 }); timeout1 = { rejected: false }; }
      catch (e) { timeout1 = { rejected: true, name: e.name, code: e.code, message: e.message, elapsedMs: Math.round((performance.now() - t0) * 10) / 10, isError: e instanceof Error }; }
      window.__pkBridge.setChannelTimeout('debug:delay', 60);
      const t1 = performance.now();
      let channelTimeout = null;
      try { await window.aiNovelAPI.invoke('debug:delay', { ms: 300 }); channelTimeout = { rejected: false }; }
      catch (e) { channelTimeout = { rejected: true, code: e.code, message: e.message, elapsedMs: Math.round((performance.now() - t1) * 10) / 10 }; }
      window.__pkBridge.setChannelTimeout('debug:delay', 0);
      const t2 = performance.now();
      const okVal = await window.aiNovelAPI.invoke('debug:delay', { ms: 250, value: 'no-timeout' });
      const noTimeoutMs = Math.round((performance.now() - t2) * 10) / 10;
      window.__pkBridge.setChannelTimeout('debug:delay', null);
      window.__pkBridge.setChannelTimeout('debug:*', 50);
      const resolvedPrefixTimeout = window.__pkBridge.getChannelTimeout('debug:delay');
      let prefixTimeout = null;
      try { await window.aiNovelAPI.invoke('debug:delay', { ms: 200 }); prefixTimeout = { rejected: false }; }
      catch (e) { prefixTimeout = { rejected: true, code: e.code, message: e.message }; }
      window.__pkBridge.setChannelTimeout('debug:*', null);
      window.__pkBridge.setChannelTimeout('debug:delay', 30000);
      return { timeout1, channelTimeout, noTimeout: { value: okVal, ms: noTimeoutMs }, prefixTimeout, resolvedPrefixTimeout, defaultTimeoutMs: window.__pkBridge.info().defaultTimeoutMs, stats: window.__pkBridge.getStats() };
    })()`, { timeoutMs: 15000 });
    assert(r.timeout1.rejected && r.timeout1.code === 'IPC_TIMEOUT' && r.timeout1.isError && r.timeout1.elapsedMs >= 60 && r.timeout1.elapsedMs < 400, 'invokeWithTimeout 超时行为不符', r.timeout1);
    assert(r.channelTimeout.rejected && r.channelTimeout.code === 'IPC_TIMEOUT' && r.channelTimeout.elapsedMs < 350, 'setChannelTimeout 超时行为不符', r.channelTimeout);
    assert(r.noTimeout.value && r.noTimeout.value.value === 'no-timeout' && r.noTimeout.value.delayedMs === 250, 'timeout=0 未生效', r.noTimeout);
    assert(r.resolvedPrefixTimeout === 50 && r.prefixTimeout.rejected && r.prefixTimeout.code === 'IPC_TIMEOUT', '前缀通道超时未生效', r);
    assert(r.defaultTimeoutMs === 30000, '默认超时应为 30000', r.defaultTimeoutMs);
    return r;
  });

  // ---------------- 9. config / state 读写 + 损坏 JSON 保留原文件 ----------------
  await step('persist.config_state', 'config:set/get 原子写、state:set/get/del（node:sqlite WAL）；损坏 config.json 返回默认且保留原文件', async () => {
    nonce = 'p12-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');
    expectedKvValue = { nonce, text: '书童 Pagekin 状态持久化', nested: { emoji: '🖋️📖', rare: '𠮷', list: [1, 2, 3] } };
    const r = await cdp.evalJson(`(async () => {
      const nonce = ${JSON.stringify(nonce)};
      const kvValue = ${JSON.stringify(expectedKvValue)};
      const cfgOut = await window.aiNovelAPI.invoke('config:set', { persist: { nonce, text: '书童 Pagekin 配置持久化', n: 42, arr: ['甲', '乙'], nested: { ok: true } } });
      const cfgGet = await window.aiNovelAPI.invoke('config:get');
      const cfgKey = await window.aiNovelAPI.invoke('config:get', 'persist');
      const kvSet = await window.aiNovelAPI.invoke('state:set', 'persist:kv', kvValue);
      const tmpSet = await window.aiNovelAPI.invoke('state:set', 'tmp:del', 'to-delete');
      const tmpGet1 = await window.aiNovelAPI.invoke('state:get', 'tmp:del');
      const tmpDel = await window.aiNovelAPI.invoke('state:del', 'tmp:del');
      const tmpGet2 = await window.aiNovelAPI.invoke('state:get', 'tmp:del');
      const kvGet = await window.aiNovelAPI.invoke('state:get', 'persist:kv');
      const info = await window.aiNovelAPI.invoke('app:info');
      return { cfgOut, cfgGet, cfgKey, kvSet, tmpSet, tmpGet1, tmpDel, tmpGet2, kvGet, info: { sqlite: info.sqlite, config: info.config, dataFiles: info.dataFiles, pid: info.pid } };
    })()`);
    assert(r.cfgOut.saved === true && r.cfgOut.config.persist.nonce === nonce, 'config:set 失败', r.cfgOut);
    assert(r.cfgGet.corrupted === false && r.cfgGet.exists === true && r.cfgGet.config.persist.nonce === nonce && r.cfgGet.config.persist.text === '书童 Pagekin 配置持久化', 'config:get 回读不一致', r.cfgGet);
    assert(r.cfgKey.found === true && r.cfgKey.value.nonce === nonce, 'config:get(key) 不一致', r.cfgKey);
    assert(r.kvSet.ok === true && r.kvSet.key === 'persist:kv', 'state:set 失败', r.kvSet);
    assert(r.tmpGet1.found === true && r.tmpGet1.value === 'to-delete', 'state:get(tmp) 失败', r.tmpGet1);
    assert(r.tmpDel.deleted === true && r.tmpDel.changes === 1 && r.tmpGet2.found === false && r.tmpGet2.value === null, 'state:del 行为不符', { tmpDel: r.tmpDel, tmpGet2: r.tmpGet2 });
    assert(r.kvGet.found === true && deepEqual(r.kvGet.value, expectedKvValue), 'state:get 回读不一致', r.kvGet);
    assert(r.info.sqlite.available === true && r.info.sqlite.journalMode === 'wal' && r.info.sqlite.kvCount === 1 && r.info.sqlite.version === '3.50.3', 'sqlite 状态异常', r.info.sqlite);

    const lsFiles = fsList();
    const lsDb = fsListDbAndConfig();
    assert(/state\.db/.test(lsFiles) && /config\.json/.test(lsFiles), 'files 目录缺少 state.db/config.json', { lsFiles, lsDb });
    assert(/\.config\.json\.tmp-/.test(lsFiles) === false, '存在未清理的原子写临时文件', lsFiles);

    // 损坏 JSON：直接写入非法内容，config:get 应返回默认 {} 且保留原文件
    fsWriteCorruptConfig();
    const rawBad = fsCatConfig();
    const corrupt = await cdp.evalJson(`(async () => {
      const cfg = await window.aiNovelAPI.invoke('config:get');
      const key = await window.aiNovelAPI.invoke('config:get', 'persist');
      return { cfg, key };
    })()`);
    const rawAfterGet = fsCatConfig();
    assert(rawBad === '{bad json' && rawAfterGet === '{bad json', '损坏 config.json 原文件未被保留', { rawBad, rawAfterGet });
    assert(corrupt.cfg.exists === true && corrupt.cfg.corrupted === true && corrupt.cfg.defaulted === true && deepEqual(corrupt.cfg.config, {}) && /JSON/.test(corrupt.cfg.error || ''), '损坏 JSON 未返回默认配置', corrupt.cfg);
    assert(corrupt.key.found === false && corrupt.key.value === null && deepEqual(corrupt.key.config, {}), '损坏 JSON 按 key 读取不符', corrupt.key);

    // 恢复：config:set 原子替换损坏文件
    const recover = await cdp.evalJson(`(async () => {
      const nonce = ${JSON.stringify(nonce)};
      const set = await window.aiNovelAPI.invoke('config:set', { recovered: true, persist: { nonce, text: '书童 Pagekin 配置持久化', n: 42, arr: ['甲', '乙'], nested: { ok: true } } });
      const get = await window.aiNovelAPI.invoke('config:get');
      return { set, get };
    })()`);
    assert(recover.set.saved === true && recover.set.replacedCorrupt === true, '损坏文件恢复写入失败', recover.set);
    assert(recover.get.corrupted === false && recover.get.config.recovered === true && recover.get.config.persist.nonce === nonce, '恢复后 config:get 不一致', recover.get);
    const lsFilesAfter = fsList();
    assert(/\.config\.json\.tmp-/.test(lsFilesAfter) === false, '恢复后仍存在临时文件', lsFilesAfter);

    return {
      fsMode,
      config: { set: r.cfgOut, get: r.cfgGet, key: r.cfgKey },
      state: { set: r.kvSet, get: r.kvGet, tmpSet: r.tmpSet, tmpGet1: r.tmpGet1, tmpDel: r.tmpDel, tmpGet2: r.tmpGet2 },
      sqlite: r.info.sqlite,
      dataFiles: r.info.dataFiles,
      corruptTest: { rawBad, rawAfterGet, cfg: corrupt.cfg, key: corrupt.key, recoverSet: recover.set, recoverGet: recover.get },
      lsFiles: lsFiles.split(/\r?\n/),
      lsDb: lsDb.split(/\r?\n/),
    };
  });

  // ---------------- 10. run 任务：增量事件 / 取消 / 多任务 / on-once-off ----------------
  await step('run.events_cancel', 'run:start 增量事件、run:cancel 立即停止且不再发事件、多任务互不影响、on/once/off 生效', async () => {
    await cdp.evaluate(`(() => {
      window.__e2e = { events: [], onCalls: 0, onceCalls: 0, offCalls: 0, offCallsAtOff: null, offAt: null };
      window.__e2e.off1 = window.aiNovelAPI.on('run:event', (e) => {
        window.__e2e.onCalls++;
        window.__e2e.events.push(Object.assign({}, e, { recvAt: Math.round(performance.now() * 10) / 10 }));
      });
      window.aiNovelAPI.once('run:event', () => { window.__e2e.onceCalls++; });
      window.__e2e.off2 = window.aiNovelAPI.on('run:event', () => { window.__e2e.offCalls++; });
      return true;
    })()`);
    const start = await cdp.evalJson(`(async () => {
      const t0 = performance.now();
      const a = await window.aiNovelAPI.invoke('run:start', { durationMs: 3200, intervalMs: 150, tag: 'A' });
      const msA = Math.round((performance.now() - t0) * 10) / 10;
      const t1 = performance.now();
      const b = await window.aiNovelAPI.invoke('run:start', { durationMs: 1800, intervalMs: 150, tag: 'B' });
      const msB = Math.round((performance.now() - t1) * 10) / 10;
      return { a, msA, b, msB };
    })()`);
    assert(start.a && typeof start.a.taskId === 'string' && start.msA < 500, 'run:start A 未立即返回', start.a);
    assert(start.b && typeof start.b.taskId === 'string' && start.msB < 500 && start.b.taskId !== start.a.taskId, 'run:start B 未立即返回', start.b);
    const taskA = start.a.taskId;
    const taskB = start.b.taskId;

    let offDone = false;
    await waitFor(async () => {
      const s = await cdp.evalJson(`(() => { const ev = window.__e2e.events; return { a: ev.filter(e => e.taskId === ${JSON.stringify(taskA)}).length, b: ev.filter(e => e.taskId === ${JSON.stringify(taskB)}).length, offCalls: window.__e2e.offCalls }; })()`);
      if (!offDone && s.offCalls >= 1) {
        await cdp.evaluate("window.__e2e.off2(); window.__e2e.offAt = Math.round(performance.now()*10)/10; window.__e2e.offCallsAtOff = window.__e2e.offCalls;");
        offDone = true;
      }
      return s.a >= 3 && s.b >= 1;
    }, 6000, 40, '任务 A 至少 3 个事件且 B 至少 1 个事件');

    const cancel = await cdp.evalJson(`(async () => {
      const A = ${JSON.stringify(taskA)};
      const t0 = performance.now();
      const ack = await window.aiNovelAPI.invoke('run:cancel', { taskId: A });
      const ackAt = Math.round(performance.now() * 10) / 10;
      const eventsAAtAck = window.__e2e.events.filter((e) => e.taskId === A).length;
      return { ack, ackAt, latencyMs: Math.round((ackAt - t0) * 10) / 10, eventsAAtAck };
    })()`);
    assert(cancel.ack && cancel.ack.cancelled === true && cancel.ack.taskId === taskA, 'run:cancel 回执异常', cancel);

    await waitFor(async () => {
      const d = await cdp.evalJson(`(() => ({ done: window.__e2e.events.some((e) => e.taskId === ${JSON.stringify(taskB)} && e.done === true), count: window.__e2e.events.length }))()`);
      return d.done;
    }, 8000, 100, '任务 B 收到 done 事件');
    await sleep(900); // 取消后继续观察窗口

    const out = await cdp.evalJson(`(async () => {
      const A = ${JSON.stringify(taskA)}, B = ${JSON.stringify(taskB)};
      const ev = window.__e2e.events;
      const evA = ev.filter((e) => e.taskId === A);
      const evB = ev.filter((e) => e.taskId === B);
      const stA = await window.aiNovelAPI.invoke('run:status', A);
      const stB = await window.aiNovelAPI.invoke('run:status', B);
      const stAll = await window.aiNovelAPI.invoke('run:status');
      const cancelUnknown = await window.aiNovelAPI.invoke('run:cancel', { taskId: 'no-such-task' });
      return {
        e2e: { onCalls: window.__e2e.onCalls, onceCalls: window.__e2e.onceCalls, offCalls: window.__e2e.offCalls, offCallsAtOff: window.__e2e.offCallsAtOff, offAt: window.__e2e.offAt },
        evA, evB, stA, stB, stAllActive: stAll.activeCount, stAllFinished: stAll.finishedCount, cancelUnknown, stats: window.__pkBridge.getStats(),
      };
    })()`);

    const evA = out.evA;
    const evB = out.evB;
    // A：取消前事件连续递增，取消回执后不再收到该任务事件
    assert(evA.length >= 3 && evA.length === cancel.eventsAAtAck, '取消回执后仍收到 task A 事件', { evALen: evA.length, eventsAAtAck: cancel.eventsAAtAck, ack: cancel.ack });
    assert(evA.every((e) => e.taskId === taskA && e.tag === 'A' && e.done === false), 'task A 取消前事件字段异常', evA.slice(0, 3));
    for (let i = 0; i < evA.length; i++) assert(evA[i].tick === i + 1, 'task A tick 不连续', evA.map((e) => e.tick));
    assert(cancel.ack.ticks === evA.length, 'run:cancel 回执 ticks 与已收事件数不一致', { ack: cancel.ack, evALen: evA.length });
    assert(out.stA.found === true && out.stA.running === false && out.stA.task.cancelled === true && out.stA.task.done === false && out.stA.task.tickCount === cancel.ack.ticks, 'task A 取消后状态异常', out.stA);
    // B：完整跑完，最后一条 done=true progress=100
    assert(evB.length >= 10, 'task B 事件数量过少', evB.length);
    for (let i = 0; i < evB.length; i++) {
      assert(evB[i].tick === i + 1, 'task B tick 不连续', evB.map((e) => e.tick));
      assert(evB[i].tag === 'B' && typeof evB[i].text === 'string' && evB[i].text.length > 0, 'task B 事件字段异常', evB[i]);
      if (i < evB.length - 1) assert(evB[i].done === false && evB[i].progress <= 99, 'task B 非末尾事件 done/progress 异常', evB[i]);
    }
    const lastB = evB[evB.length - 1];
    assert(lastB.done === true && lastB.progress === 100, 'task B 最后一条事件不是 done:true/progress:100', lastB);
    const progressB = evB.map((e) => e.progress);
    assert(progressB.every((p, i) => i === 0 || p >= progressB[i - 1]), 'task B progress 非单调递增', progressB);
    assert(out.stB.found === true && out.stB.running === false && out.stB.task.done === true && out.stB.task.cancelled === false && out.stB.task.tickCount === evB.length, 'task B 完成后状态异常', out.stB);
    // on / once / off
    assert(out.e2e.onceCalls === 1, 'once 监听器应只触发 1 次，实际 ' + out.e2e.onceCalls, out.e2e);
    assert(out.e2e.onCalls === evA.length + evB.length, 'on 监听器计数与事件总数不一致', { onCalls: out.e2e.onCalls, evA: evA.length, evB: evB.length });
    assert(out.e2e.offCallsAtOff >= 1 && out.e2e.offCalls === out.e2e.offCallsAtOff, 'off() 取消订阅后仍收到回调', out.e2e);
    assert(out.cancelUnknown.cancelled === false && out.cancelUnknown.reason === 'not_found', '取消未知任务回执异常', out.cancelUnknown);
    assert(out.stAllActive === 0, '所有任务应已结束，activeCount=' + out.stAllActive);

    const recvGapsB = [];
    for (let i = 1; i < evB.length; i++) recvGapsB.push(round1(evB[i].recvAt - evB[i - 1].recvAt));
    return {
      start, cancel,
      summary: {
        taskA: { taskId: taskA, events: evA.length, ticksBeforeCancel: cancel.ack.ticks, eventsAfterCancelAck: evA.length - cancel.eventsAAtAck, ticks: evA.map((e) => e.tick), progress: evA.map((e) => e.progress), textSample: evA[0] && evA[0].text, nodeTicks: out.stA.task.tickTimestamps, maxTickGapMs: out.stA.task.maxTickGapMs },
        taskB: { taskId: taskB, events: evB.length, firstProgress: evB[0].progress, lastProgress: lastB.progress, done: lastB.done, finalTick: lastB.tick, progressSeq: evB.map((e) => e.progress), recvGapsMs: recvGapsB, maxRecvGapMs: Math.max.apply(null, recvGapsB), nodeMaxTickGapMs: out.stB.task.maxTickGapMs, nodeTicks: out.stB.task.tickTimestamps, textSample: evB[0].text },
        listeners: out.e2e, cancelUnknown: out.cancelUnknown, stats: out.stats,
      },
      eventsA: evA, eventsB: evB,
    };
  });

  // ---------------- 11. 原生插件：设备信息 + Keystore 加解密往返 ----------------
  await step('native.device_keystore', 'PagekinPlatform.getDeviceInfo 与 Android Keystore AES-256-GCM 加解密往返（含篡改负向）', async () => {
    const r = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const device = await P.getDeviceInfo({});
      const plain = '书童 Pagekin 开发壳 Keystore 往返：中文 + emoji 🖋️📖✨ + 生僻字 𠮷𠀀 + 引号"反斜杠\\\\ 制表\\t 换行\\n' + '长文本'.repeat(200);
      const t0 = performance.now();
      const enc = await P.encrypt({ plain });
      const dec = await P.decrypt({ b64: enc.cipher });
      const cryptoMs = Math.round((performance.now() - t0) * 10) / 10;
      const last = await P.getLastCipher({});
      const idx = 20;
      const tampered = enc.cipher.slice(0, idx) + (enc.cipher.charAt(idx) === 'A' ? 'B' : 'A') + enc.cipher.slice(idx + 1);
      let tamper = null;
      try { await P.decrypt({ b64: tampered }); tamper = { rejected: false }; }
      catch (e) { tamper = { rejected: true, code: e.code, message: e.message }; }
      const notif = await P.getNotificationStatus({});
      return {
        device, cryptoMs,
        enc: { alias: enc.alias, keyAlgorithm: enc.keyAlgorithm, ivLength: enc.ivLength, ciphertextLength: enc.ciphertextLength, tagLength: enc.tagLength, plainChars: enc.plainChars, plainUtf8Bytes: enc.plainUtf8Bytes, combinedBytes: enc.combinedBytes, cipherChars: enc.cipher.length },
        dec: { plainChars: dec.plainChars, plainUtf8Bytes: dec.plainUtf8Bytes, equal: dec.plain === plain },
        last: { hasCipher: last.hasCipher, keyPresentInKeystore: last.keyPresentInKeystore, sameCipher: last.cipher === enc.cipher, alias: last.alias },
        tamper, notif,
      };
    })()`, { timeoutMs: 20000 });
    assert(r.device && r.device.appPackage === PKG, 'getDeviceInfo.appPackage 异常', r.device);
    assert(r.device.sdkInt === 28 && r.device.androidRelease === '9', '设备系统信息异常', r.device);
    assert(typeof r.device.webViewVersion === 'string' && /^104\./.test(r.device.webViewVersion), 'WebView 版本异常', r.device.webViewVersion);
    assert(r.device.filesDir === '/data/user/0/com.pagekin.shutong/files', 'filesDir 异常', r.device.filesDir);
    assert(r.device.insets && r.device.insets.available === true, 'WindowInsets 不可用', r.device.insets);
    assert(r.dec.equal === true && r.dec.plainChars === r.enc.plainChars && r.enc.ivLength === 12 && r.enc.tagLength === 16 && r.enc.keyAlgorithm === 'AES', 'Keystore 加解密往返失败', { enc: r.enc, dec: r.dec });
    assert(r.last.hasCipher === true && r.last.keyPresentInKeystore === true && r.last.sameCipher === true, 'getLastCipher 信息异常', r.last);
    assert(r.tamper.rejected === true && r.tamper.code === 'DECRYPT_AUTH_FAILED', '篡改密文未触发 DECRYPT_AUTH_FAILED', r.tamper);
    results.environment.device = {
      manufacturer: r.device.manufacturer, brand: r.device.brand, model: r.device.model, androidRelease: r.device.androidRelease, sdkInt: r.device.sdkInt,
      abis: r.device.abis, webViewPackage: r.device.webViewPackage, webViewVersion: r.device.webViewVersion, appVersionName: r.device.appVersionName,
      insets: r.device.insets, screenWidthPx: r.device.screenWidthPx, screenHeightPx: r.device.screenHeightPx, density: r.device.density,
    };
    return r;
  });

  // ---------------- 12. force-stop 重启后持久化 ----------------
  await step('persist.restart', 'force-stop 后重启：config.json 与 state.db 值仍在，Node 进程/PID 更新，启动耗时记录', async () => {
    const before = { pid, ts: Date.now() };
    const lsBefore = fsList();
    adbOk('shell', 'am', 'force-stop', PKG);
    await sleep(900);
    const pidGone = getPid();
    assert(pidGone === '', 'force-stop 后进程仍存在: ' + pidGone, { before, pidGone });
    cdp.close();
    const relaunch = amStartW();
    const newPid = await waitFor(() => { const p = getPid(); return p || null; }, 10000, 150, 'force-stop 后重启进程');
    assert(newPid !== before.pid, '重启后 PID 未变化', { oldPid: before.pid, newPid });
    pid = newPid;
    forwardCdp(pid);
    const t2 = await waitForTarget(pid);
    cdp = new Cdp(t2.webSocketDebuggerUrl);
    await cdp.connect();
    await waitAppReady(cdp, 25000);
    const r = await cdp.evalJson(`(async () => {
      const ping = await window.aiNovelAPI.invoke('app:ping');
      const info = await window.aiNovelAPI.invoke('app:info');
      const cfg = await window.aiNovelAPI.invoke('config:get');
      const kv = await window.aiNovelAPI.invoke('state:get', 'persist:kv');
      const tmp = await window.aiNovelAPI.invoke('state:get', 'tmp:del');
      return {
        ping, cfg, kv, tmp,
        info: { pid: info.pid, uptimeMs: info.uptimeMs, sqlite: info.sqlite, config: info.config, dataFiles: info.dataFiles, sentFromWeb: info.sentFromWeb },
        bridge: window.__pkBridge.info(),
        nav: performance.getEntriesByType('navigation')[0] ? { domInteractive: Math.round(performance.getEntriesByType('navigation')[0].domInteractive), domContentLoadedEventEnd: Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd), loadEventEnd: Math.round(performance.getEntriesByType('navigation')[0].loadEventEnd) } : null,
      };
    })()`);
    const lsAfter = fsList();
    const details = { fsMode, beforePid: before.pid, newPid, pidGone, relaunch, page: r, lsBefore: lsBefore.split(/\r?\n/), lsAfter: lsAfter.split(/\r?\n/) };
    assert(String(r.ping.pid) === String(newPid) && String(r.bridge.node.pid) === String(newPid), '重启后 Node pid 不一致', details);
    assert(r.info.sqlite.available === true && r.info.sqlite.journalMode === 'wal' && r.info.sqlite.kvCount >= 1, '重启后 sqlite 状态异常', r.info.sqlite);
    assert(r.cfg.exists === true && r.cfg.corrupted === false && r.cfg.config.recovered === true && r.cfg.config.persist && r.cfg.config.persist.nonce === nonce, '重启后 config 持久化值丢失', r.cfg);
    assert(r.kv.found === true && deepEqual(r.kv.value, expectedKvValue), '重启后 state KV 持久化值丢失', r.kv);
    assert(r.tmp.found === false, '已删除的 tmp:del 在重启后复活', r.tmp);
    assert(r.info.sentFromWeb.sendCount === 0, '重启后 Node 进程应为全新（sendCount 应归零）', r.info.sentFromWeb);
    results.environment.restart = { beforePid: before.pid, newPid, amStart: relaunch, bridgeTimings: r.bridge.timings, navigation: r.nav, checks: { configPersisted: true, statePersisted: true } };
    return details;
  });

  // ---------------- 13. 前台服务 + HOME/灭屏后台连续性 ----------------
  await step('native.background_fgs', 'run 任务 + PagekinPlatform 前台服务：HOME/灭屏 ~38s 期间 Node 任务持续推进，stopForegroundTask 可停', async () => {
    // 先确保点亮屏幕并回到应用前台
    adb('shell', 'input', 'keyevent', '224');
    await sleep(500);
    const focusBefore = parseFocus(adbOk('shell', 'dumpsys', 'window', 'windows'));
    amStartW();
    await sleep(800);

    await cdp.evaluate(`(() => {
      window.__bg = { events: [] };
      window.__bg.off = window.aiNovelAPI.on('run:event', (e) => {
        window.__bg.events.push(Object.assign({}, e, { recvAt: Math.round(performance.now() * 10) / 10 }));
      });
      return true;
    })()`);

    const bgStart = await cdp.evalJson(`(async () => {
      const task = await window.aiNovelAPI.invoke('run:start', { durationMs: 45000, intervalMs: 500, tag: 'BG' });
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const fgs = await P.startForegroundTask({ title: '书童后台任务', text: 'Node 桥接后台连续性', total: 35 });
      return { task, fgs };
    })()`, { timeoutMs: 15000 });
    const taskId = bgStart.task.taskId;
    assert(bgStart.fgs && bgStart.fgs.started === true, 'startForegroundTask 未成功', bgStart.fgs);

    await sleep(1600);
    const pre = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const status = await P.getTaskStatus({});
      const rs = await window.aiNovelAPI.invoke('run:status', ${JSON.stringify(taskId)});
      const info = await window.aiNovelAPI.invoke('app:info');
      return { status, rs: { running: rs.running, tickCount: rs.task && rs.task.tickCount, tickTimestamps: rs.task && rs.task.tickTimestamps }, events: window.__bg.events.length, lifecycle: info.lifecycle, uptimeMs: info.uptimeMs, t: Math.round(performance.now() * 10) / 10 };
    })()`);
    assert(pre.status.running === true, '前台服务未处于 running', pre.status);
    assert(pre.rs.running === true && pre.rs.tickCount >= 1, 'Node 任务未在运行', pre.rs);
    const svcPre = filterDumpsysServices(adbOk('shell', 'dumpsys', 'activity', 'services', PKG));
    assert(svcPre.some((l) => /isForeground=true/.test(l)) && svcPre.some((l) => /TaskForegroundService/.test(l)), '启动后 dumpsys 未见前台服务', svcPre);

    // HOME → 灭屏
    const tHome = Date.now();
    adbOk('shell', 'input', 'keyevent', '3');
    await sleep(1300);
    const focusHome = parseFocus(adbOk('shell', 'dumpsys', 'window', 'windows'));
    const powerBeforeOff = parsePower(adbOk('shell', 'dumpsys', 'power'));
    adbOk('shell', 'input', 'keyevent', '26');
    await sleep(1000);
    const powerOff = parsePower(adbOk('shell', 'dumpsys', 'power'));

    // 后台等待 ~38s，中途采样 dumpsys
    const BG_TARGET_MS = 38000;
    await sleep(14000);
    const mid1Services = filterDumpsysServices(adbOk('shell', 'dumpsys', 'activity', 'services', PKG));
    const mid1Power = parsePower(adbOk('shell', 'dumpsys', 'power'));
    await sleep(12000);
    const mid2Services = filterDumpsysServices(adbOk('shell', 'dumpsys', 'activity', 'services', PKG));
    const mid2Power = parsePower(adbOk('shell', 'dumpsys', 'power'));
    const elapsed = Date.now() - tHome;
    if (elapsed < BG_TARGET_MS) await sleep(BG_TARGET_MS - elapsed);
    const bgElapsedMs = Date.now() - tHome;

    // 唤醒并回到应用
    adb('shell', 'input', 'keyevent', '224');
    await sleep(900);
    const tWake = Date.now();
    const returnLaunch = amStartW();
    await sleep(1500);
    const focusBack = parseFocus(adbOk('shell', 'dumpsys', 'window', 'windows'));

    // 等待 Node 任务完成（45000ms，回前台时已过 ~40s）
    await waitFor(async () => {
      const s = await cdp.evalJson(`(async () => {
        const rs = await window.aiNovelAPI.invoke('run:status', ${JSON.stringify(taskId)});
        return { found: rs.found, running: rs.running, done: !!(rs.task && rs.task.done), tickCount: rs.task ? rs.task.tickCount : 0 };
      })()`);
      return s.found && s.running === false && s.done === true;
    }, 20000, 500, 'BG Node 任务完成');
    await sleep(1500);

    const final = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const rs = await window.aiNovelAPI.invoke('run:status', ${JSON.stringify(taskId)});
      const info = await window.aiNovelAPI.invoke('app:info');
      const status = await P.getTaskStatus({});
      return { rs, lifecycle: info.lifecycle, tasks: info.tasks, nodePid: info.pid, uptimeMs: info.uptimeMs, status, events: window.__bg.events, stats: window.__pkBridge.getStats() };
    })()`, { timeoutMs: 20000 });
    const stopFgs = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const t0 = performance.now();
      const res = await P.stopForegroundTask({});
      const ms = Math.round((performance.now() - t0) * 10) / 10;
      await new Promise((resolve) => setTimeout(resolve, 600));
      const status = await P.getTaskStatus({});
      return { res, ms, status };
    })()`);
    await sleep(400);
    const svcAfter = filterDumpsysServices(adbOk('shell', 'dumpsys', 'activity', 'services', PKG));
    const powerAfter = parsePower(adbOk('shell', 'dumpsys', 'power'));

    // 分析
    const task = final.rs.task;
    const ticks = task.tickTimestamps || [];
    const gaps = task.tickGapsMs || [];
    const gapsOver1200 = gaps.filter((g) => g > 1200);
    const gapsOver2000 = gaps.filter((g) => g > 2000);
    const expectedTicks = Math.floor(45000 / 500);
    const bgEvents = final.events || [];
    const bgEventsDone = bgEvents.some((e) => e.taskId === taskId && e.done === true && e.progress === 100);
    const lifeDelta = { pauses: final.lifecycle.pauses - pre.lifecycle.pauses, resumes: final.lifecycle.resumes - pre.lifecycle.resumes };
    const mid1Fg = mid1Services.some((l) => /isForeground=true/.test(l));
    const mid2Fg = mid2Services.some((l) => /isForeground=true/.test(l));
    const svcGoneAfter = !svcAfter.some((l) => /TaskForegroundService/.test(l));

    const details = {
      taskId,
      bgStart,
      pre,
      background: {
        tHomeEpoch: tHome, tWakeEpoch: tWake, bgElapsedMs, focusBefore, focusHome, focusBack, powerBeforeOff, powerOff, mid1Power, mid2Power, powerAfter,
        mid1Services, mid2Services, svcPre, svcAfter, returnLaunch,
      },
      nodeTask: {
        taskId: task.taskId, tag: task.tag, done: task.done, cancelled: task.cancelled, tickCount: task.tickCount, expectedTicks,
        startedAt: task.startedAt, endedAt: task.endedAt, elapsedMs: task.endedAt - task.startedAt,
        maxTickGapMs: task.maxTickGapMs, gapsOver1200, gapsOver2000, tickTimestamps: ticks,
        maxGapInBackgroundWindow: gaps.length ? Math.max.apply(null, gaps) : null,
      },
      webEvents: {
        received: bgEvents.length, doneReceived: bgEventsDone, firstTick: bgEvents[0] ? bgEvents[0].tick : null,
        lastEvent: bgEvents[bgEvents.length - 1] || null, stats: final.stats,
      },
      lifecycle: { before: pre.lifecycle, after: final.lifecycle, delta: lifeDelta },
      fgs: {
        statusBefore: pre.status, statusAfterReturn: final.status, stop: stopFgs,
        mid1Foreground: mid1Fg, mid2Foreground: mid2Fg, serviceGoneAfterStop: svcGoneAfter,
      },
    };

    assert(/Launcher|launcher/.test(focusHome.join(' ')) || !/shutong/.test(focusHome.join(' ')), 'HOME 后焦点未离开应用', focusHome);
    assert(powerOff.wakefulness === 'Asleep', '灭屏后应 Asleep，实际 ' + powerOff.wakefulness, powerOff);
    assert(mid1Fg && mid2Fg, '后台期间前台服务 isForeground=true 未保持', { mid1Services, mid2Services });
    assert(mid1Power.wakefulness === 'Asleep' && mid2Power.wakefulness === 'Asleep', '后台期间屏幕未保持熄灭', { mid1Power, mid2Power });
    assert(task.done === true && task.cancelled === false, 'Node BG 任务未正常完成', task);
    assert(task.tickCount >= expectedTicks - 1 && task.tickCount <= expectedTicks + 2, 'Node BG 任务 tick 数异常: ' + task.tickCount + ' (预期约 ' + expectedTicks + ')', details.nodeTask);
    assert(gapsOver2000.length === 0, 'Node BG 任务出现 >2s 的 tick 间隔', gapsOver2000);
    assert(gapsOver1200.length === 0, 'Node BG 任务出现 >1.2s 的 tick 间隔', { gapsOver1200, maxTickGapMs: task.maxTickGapMs });
    assert(lifeDelta.pauses >= 1 && lifeDelta.resumes >= 1, '后台期间未观察到 pause/resume 生命周期事件', lifeDelta);
    assert(bgEventsDone === true, '回前台后 WebView 未补收 BG 任务的 done 事件', details.webEvents);
    assert(final.status.progress === 35 && final.status.total === 35 && final.status.updates === 35, '前台服务应完成 35/35', final.status);
    assert(stopFgs.res.stopRequested === true && stopFgs.res.wasRunning === true && stopFgs.status.running === false && stopFgs.status.prefsRunning === false && stopFgs.status.stopReason === 'plugin_call', 'stopForegroundTask 停止状态异常', { stop: stopFgs, svcAfter });
    assert(svcGoneAfter === true, '停止后 dumpsys 仍有 TaskForegroundService', svcAfter);
    results.environment.background = { taskId, bgElapsedMs, tickCount: task.tickCount, expectedTicks, maxTickGapMs: task.maxTickGapMs, webEventsReceived: bgEvents.length, lifeDelta };
    return details;
  });

  // ---------------- 14. APK 产物信息 ----------------
  await step('apk.artifact', 'APK 产物大小、SHA-256、包信息与权限（aapt2 badging）', async () => {
    assert(fs.existsSync(APK_FILE), 'APK 文件不存在: ' + APK_FILE);
    const buf = fs.readFileSync(APK_FILE);
    const sha = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
    let badging = '';
    try {
      badging = execFileSync(AAPT2, ['dump', 'badging', APK_FILE], { encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
    } catch (e) {
      badging = 'aapt2 failed: ' + String(e.message || e).slice(0, 300);
    }
    const pick = (re) => { const m = badging.match(re); return m ? m[1] : null; };
    const permissions = Array.from(new Set((badging.match(/uses-permission: name='([^']+)'/g) || []).map((s) => s.replace(/^uses-permission: name='/, '').replace(/'$/, '')))).sort();
    const info = {
      path: APK_FILE,
      bytes: buf.length,
      mib: round1(buf.length / 1048576),
      sha256: sha,
      package: pick(/package: name='([^']+)'/),
      versionCode: pick(/versionCode='([^']+)'/),
      versionName: pick(/versionName='([^']+)'/),
      minSdk: pick(/minSdkVersion:'([^']+)'/),
      targetSdk: pick(/targetSdkVersion:'([^']+)'/),
      nativeCode: pick(/native-code: (.+)/),
      permissions,
      badgingHead: badging.split(/\r?\n/).slice(0, 6),
    };
    results.meta.apkBytes = info.bytes;
    results.meta.apkSha256 = sha;
    results.apk = info;
    assert(info.package === PKG, 'APK 包名异常: ' + info.package, info);
    assert(permissions.includes('android.permission.FOREGROUND_SERVICE') && permissions.includes('android.permission.FOREGROUND_SERVICE_DATA_SYNC') && permissions.includes('android.permission.POST_NOTIFICATIONS') && permissions.includes('android.permission.WAKE_LOCK'), 'APK 权限不完整', permissions);
    return info;
  });

  // ---------------- 15/16. Release-only checks (P1-9, PK_RELEASE_CHECK=1) ----------------
  // 默认不启用，debug 回归仍是原来的 14 项；release R8 验证时追加以下两项。
  if (process.env.PK_RELEASE_CHECK === '1') {
    await step('release.capture_guard', 'release 构建 captureScreen 被 BuildConfig.DEBUG 保护拒绝（DEBUG_ONLY）且不产生截图', async () => {
      const r = await cdp.evalJson(`(async () => {
        const P = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.PagekinPlatform;
        if (!P || typeof P.captureScreen !== 'function') return { available: false };
        try {
          const v = await P.captureScreen({ name: 'release-guard' });
          return { available: true, rejected: false, value: v };
        } catch (e) {
          return {
            available: true,
            rejected: true,
            name: (e && e.name) || null,
            message: (e && e.message) || String(e),
            code: (e && e.code) || null,
            keys: e ? Object.keys(e) : [],
          };
        }
      })()`, { timeoutMs: 15000 });
      assert(r && r.available === true && r.rejected === true, 'release 下 captureScreen 应被拒绝 (DEBUG_ONLY)', r);
      assert(r.code === 'DEBUG_ONLY' || /DEBUG_ONLY|仅.*debug|release/.test(String(r.message || '')), 'release 下 captureScreen 拒绝原因应为 DEBUG_ONLY', r);
      const remoteShot = adb('shell', 'ls', '-la', '/sdcard/Android/data/' + PKG + '/files/Pictures');
      const shotAbsent = !/release-guard\.png/.test(remoteShot.out);
      assert(shotAbsent === true, 'release 下 captureScreen 不应产生截图文件', remoteShot.out.slice(0, 400));
      return { call: r, remoteShotCheck: remoteShot.out.slice(0, 600), shotAbsent };
    });

    await step('release.manifest_guard', 'release APK：非 debuggable、allowBackup=false、usesCleartextTraffic=false、权限最小化', async () => {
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
      const expectedPermissions = [
        'android.permission.FOREGROUND_SERVICE',
        'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
        'android.permission.INTERNET',
        'android.permission.POST_NOTIFICATIONS',
        'android.permission.WAKE_LOCK',
        'com.pagekin.shutong.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION',
      ].sort();
      const attrs = {
        allowBackupFalse: /allowBackup\(0x01010280\)=false/.test(xmltree),
        allowBackupTrue: /allowBackup\(0x01010280\)=true/.test(xmltree),
        fullBackupContent: /fullBackupContent\(0x010104eb\)=@0x[0-9a-f]+/.test(xmltree),
        dataExtractionRules: /dataExtractionRules\(0x0101063e\)=@0x[0-9a-f]+/.test(xmltree),
        usesCleartextTrafficFalse: /usesCleartextTraffic\(0x010104ec\)=false/.test(xmltree),
        debuggableTrue: /debuggable\(0x0101000f\)=true/.test(xmltree),
        extractNativeLibsFalse: /extractNativeLibs\(0x010104ea\)=false/.test(xmltree),
        extractNativeLibsTrue: /extractNativeLibs\(0x010104ea\)=true/.test(xmltree),
      };
      const nativeCode = (badging.match(/native-code: (.+)/) || [])[1] || null;
      assert(attrs.allowBackupFalse && !attrs.allowBackupTrue, 'release allowBackup 必须为 false', attrs);
      assert(attrs.fullBackupContent && attrs.dataExtractionRules, 'release 备份规则未打包进 Manifest', attrs);
      assert(attrs.usesCleartextTrafficFalse, 'release usesCleartextTraffic 必须为 false', attrs);
      assert(!attrs.debuggableTrue, 'release 不应 debuggable=true', attrs);
      assert(deepEqual(permissions, expectedPermissions), 'release APK 权限应与最小集合完全一致', { permissions, expectedPermissions });
      return { apkBytes: buf.length, apkSha256: sha, nativeCode, permissions, attrs, manifestDebuggableAttr: /debuggable\(0x0101000f\)=false/.test(xmltree) };
    });
  }

  // 收尾：应用保持在前台
  adb('shell', 'input', 'keyevent', '224');
  adb('shell', 'am', 'start', '-n', ACTIVITY);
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
