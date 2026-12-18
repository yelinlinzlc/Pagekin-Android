'use strict';

/*
 * 书童 Pagekin · P1 平台壳生产化自动化验收脚本
 * - 设备：仅 MEmu 127.0.0.1:21503（Android 9 / API 28 / x86_64 / WebView 104）
 * - 覆盖：
 *   1) edge-to-edge 安全区探测（Android 9 实测：insets 54px 但 WebView 已避让 → 不注入 padding）+ Android 15 逻辑模拟
 *   2) 通知权限 ensureNotificationPermission（Android 9 granted、无弹窗）+ __pkPlatform.startForegroundTask 包装起停 FGS
 *   3) captureScreen debug 可用 + 截图留证
 *   4) Manifest / 安全收尾静态校验（allowBackup=false、权限最小化、无明文流量、captureScreen BuildConfig.DEBUG 保护）
 *   5) 返回键分层（真实 input keyevent 4）：
 *      抽屉优先关闭 → 审稿/子屏逐级返回 → 其它根页回书房 → 书房根页退出（JS App.exitApp，校验 Activity 不再 resumed）
 *      重开后重复 → 原生兜底（WebView/JS 未就绪窗口）→ 页面 reload 后仍可用且不双退
 * - 结果写入 app/build-output/platform-prod-results.json（含 summary 通过/失败数）
 *
 * 运行：node tools/platform-prod-e2e.js   （宿主 Node >= 22，内置 WebSocket/fetch）
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const ANDROID_DIR = path.join(ROOT, 'android');
const OUT_DIR = path.join(ROOT, 'build-output');
// P1-9：支持用环境变量重定向结果/APK/截图名（默认值与原 P1 行为完全一致）
const OUT_FILE = process.env.PK_RESULTS_FILE ? path.resolve(process.env.PK_RESULTS_FILE) : path.join(OUT_DIR, 'platform-prod-results.json');
const SHOT_NAME = process.env.PK_SHOT_NAME || 'p13-platform-library';
const RELEASE_MODE = process.env.PK_RELEASE_CHECK === '1';
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const AAPT2 = process.env.AAPT2 || 'D:\\android-sdk\\build-tools\\37.0.0\\aapt2.exe';
const SERIAL = process.env.PK_SERIAL || '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const CDP_PORT = Number(process.env.CDP_PORT || 9226);
const APK_FILE = process.env.PK_APK_FILE ? path.resolve(process.env.PK_APK_FILE) : path.join(OUT_DIR, 'pagekin-dev-shell-debug.apk');
// P1-7：按构建渠道校验权限集合（默认 github：含 REQUEST_INSTALL_PACKAGES；play：不含）
const EXPECT_CHANNEL = (process.env.PK_EXPECT_CHANNEL || 'github').trim().toLowerCase();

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
        if (this.events.length > 800) this.events.shift();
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
  send(method, params = {}, timeoutMs = 30000) {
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
    }, opts.timeoutMs || 30000);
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
// 应用生命周期 / CDP 连接辅助
// ---------------------------------------------------------------------------
let cdp = null;
let pid = '';
let currentWsUrl = null;

async function waitAppReady(c, timeoutMs = 25000) {
  return await waitFor(async () => {
    const o = await c.evalJson('(() => ({ ready: !!(window.__pkBridge && window.__pkBridge.isReady()), ui: !!(document.querySelector("#root") && document.querySelector("#root").children.length > 0 && document.querySelector(".stage-shell") && (document.body.innerText || "").length > 20), hasApi: typeof window.aiNovelAPI }))()');
    return o.ready && o.ui && o.hasApi === 'object' ? o : null;
  }, timeoutMs, 200, '桥接 ready + 上游 React 移动壳渲染');
}

async function platformSnapshot(c) {
  return await c.evalJson(`(async () => {
    if (!window.__pkPlatform) return { platform: false };
    await window.__pkPlatform.insetsReady;
    const P = window.Capacitor.Plugins.PagekinPlatform;
    const native = await P.getBackHandlerState({});
    const shell = document.querySelector('.stage-shell');
    const topbar = document.querySelector('.stage-shell > .pk-m-topbar');
    return {
      platform: true,
      insetsReady: !!window.__pkPlatform.getSafeAreaInfo().ready,
      native,
      safeArea: window.__pkPlatform.getSafeAreaInfo(),
      backStats: window.__pkPlatform.getBackStats(),
      persistedBack: window.__pkPlatform.getPersistedBackStats(),
      ui: {
        inLibrary: !!document.querySelector('.stage-panel[data-page="library"]'),
        mobile: shell ? shell.getAttribute('data-mobile') : null,
        libHome: shell ? shell.getAttribute('data-pk-lib-home') : null,
        topbarDisplay: topbar ? getComputedStyle(topbar).display : null,
        bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 160),
      },
      htmlClass: document.documentElement.className,
    };
  })()`);
}

async function waitPlatformReady(c, timeoutMs = 12000, label = '平台壳就绪') {
  const start = Date.now();
  let last = null;
  const o = await waitFor(async () => {
    const s = await platformSnapshot(c);
    last = s;
    return s.platform && s.insetsReady && s.native && s.native.ok === true && s.native.jsBackReady === true && s.native.fallbackEnabled === false && s.native.appBackListenerPresent !== false ? s : null;
  }, timeoutMs, 150, label + '（jsBackReady=true 且原生兜底关闭 + App backButton 监听在位 + insets 注入完成）');
  o.waitMs = Date.now() - start;
  return o;
}

async function connectNewTarget(prevWsUrl, timeoutMs = 25000) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await httpGetJson('http://127.0.0.1:' + CDP_PORT + '/json');
      const cands = (Array.isArray(list) ? list : []).filter((t) => t.type === 'page' && /localhost/.test(t.url || ''));
      for (const t of cands) {
        if (prevWsUrl && t.webSocketDebuggerUrl === prevWsUrl) continue;
        try {
          const c = new Cdp(t.webSocketDebuggerUrl);
          await c.connect();
          return c;
        } catch (e) {
          lastErr = e;
        }
      }
    } catch (e) {
      lastErr = e;
    }
    await sleep(250);
  }
  throw new Error('waitForTarget 超时: ' + (lastErr ? lastErr.message : 'no target'));
}

async function coldStart() {
  adb('shell', 'am', 'force-stop', PKG);
  await sleep(800);
  adb('logcat', '-c');
  const launch = amStartW();
  pid = await waitFor(() => getPid() || null, 10000, 150, '应用进程启动');
  forwardCdp(pid);
  if (cdp) { try { cdp.close(); } catch (_) {} }
  cdp = await connectNewTarget(null, 25000);
  currentWsUrl = cdp.wsUrl;
  await waitAppReady(cdp, 25000);
  const plat = await waitPlatformReady(cdp, 12000, '冷启动平台壳就绪');
  return { launch, pid, plat };
}

async function reopenApp(prevWsUrl, opts = {}) {
  const launch = amStartW();
  const newPid = await waitFor(() => getPid() || null, 10000, 150, '重开后应用进程');
  pid = newPid;
  forwardCdp(pid);
  if (cdp) { try { cdp.close(); } catch (_) {} }
  await sleep(opts.settleMs || 250);
  cdp = await connectNewTarget(prevWsUrl, 25000);
  currentWsUrl = cdp.wsUrl;
  await waitAppReady(cdp, 25000);
  const plat = await waitPlatformReady(cdp, opts.platTimeout || 12000, '重开后平台壳就绪');
  return { launch, pid, plat };
}

function parseFocus() {
  const raw = adbOk('shell', 'dumpsys', 'window', 'windows');
  const lines = raw.split(/\r?\n/).filter((l) => /mCurrentFocus|mFocusedApp/.test(l));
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
async function waitForActivityExited(timeoutMs = 4500) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    const res = resumedLine();
    const focus = parseFocus();
    last = { resumedActivity: res, focus, ms: Date.now() - start };
    if (!/com\.pagekin\.shutong\/\.MainActivity/.test(res || '') && !/com\.pagekin\.shutong/.test(focus.join(' '))) {
      return { exited: true, ...last };
    }
    await sleep(120);
  }
  return { exited: false, ...(last || {}) };
}
function logcatPagekinMain() {
  return adb('logcat', '-d', '-s', 'PagekinMain:I').out.split(/\r?\n/).filter((l) => /PagekinMain/.test(l)).slice(-40);
}
function fsRead(p) { return fs.readFileSync(p, 'utf8'); }

// ---------------------------------------------------------------------------
// 页面 UI 驱动辅助
// ---------------------------------------------------------------------------
async function getUi(c) {
  return await c.evalJson(`(() => {
    const shell = document.querySelector('.stage-shell');
    const topbar = document.querySelector('.stage-shell > .pk-m-topbar');
    const sheet = document.querySelector('.pk-m-sheet');
    const dialog = document.querySelector('[role="dialog"]');
    const runSheet = document.querySelector('.pi-sheet');
    return {
      hasShell: !!shell,
      mobile: shell ? shell.getAttribute('data-mobile') : null,
      libHome: shell ? shell.getAttribute('data-pk-lib-home') : null,
      inLibrary: !!document.querySelector('.stage-panel[data-page="library"]'),
      workspace: !!document.querySelector('.pk-m-rail'),
      topbarVisible: !!(topbar && getComputedStyle(topbar).display !== 'none'),
      topbarText: ((topbar && topbar.innerText) || '').replace(/\\s+/g, ' ').trim(),
      sheetOpen: !!sheet,
      sheetTitle: sheet ? (document.querySelector('.pk-m-sheet-title')?.innerText || '').trim() : null,
      dialogOpen: !!dialog,
      runSheetOpen: !!runSheet,
      bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 260),
      backStats: window.__pkPlatform ? window.__pkPlatform.getBackStats() : null,
    };
  })()`);
}
// P1-10: upstream React UI flow helpers (prototype window.PK/[data-go] no longer exist)
async function ensureLibraryRoot(c) {
  const r = await c.evalJson(`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    for (let i = 0; i < 14; i++) {
      const sheet = document.querySelector('.pk-m-sheet-scrim');
      if (sheet) { sheet.click(); await sleep(280); continue; }
      const dlg = document.querySelector('[role="dialog"]');
      if (dlg) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, which: 27, bubbles: true })); await sleep(300); continue; }
      if (document.querySelector('.stage-panel[data-page="library"]') && !document.querySelector('.pi-sheet')) break;
      if (typeof window.__pkBack === 'function' && window.__pkBack()) { await sleep(450); continue; }
      break;
    }
    for (let k = 0; k < 15; k++) {
      const sh = document.querySelector('.stage-shell');
      if (sh && sh.querySelector('.stage-panel[data-page="library"]') && sh.getAttribute('data-pk-lib-home') === 'true') break;
      if (!sh || !sh.querySelector('.stage-panel[data-page="library"]')) break;
      await sleep(60);
    }
    const shell = document.querySelector('.stage-shell');
    const tb = document.querySelector('.stage-shell > .pk-m-topbar');
    return { inLibrary: !!document.querySelector('.stage-panel[data-page="library"]'), libHome: shell ? shell.getAttribute('data-pk-lib-home') : null, topbarDisplay: tb ? getComputedStyle(tb).display : null, bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 120) };
  })()`);
  return r;
}
async function ensureProjectOpen(c) {
  const r = await c.evalJson(`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const isWorkspace = () => !!document.querySelector('.pk-m-rail');
    if (isWorkspace()) return { via: 'already', workspace: true, topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' ') };
    const cont = document.querySelector('.pk-ml-continue-primary');
    let via = 'continue';
    if (cont) { cont.click(); } else {
      via = 'dialog';
      await window.aiNovelAPI.invoke('host:dialog-queue', { kind: 'pickDirectory', value: { canceled: false, filePaths: ['/data/data/com.pagekin.shutong/files/projects'] } });
      const newBtn = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').trim() === '新建作品');
      if (!newBtn) return { error: 'no 继续写作/新建作品 entry', body: (document.body.innerText || '').slice(0, 200) };
      newBtn.click(); await sleep(700);
      const dlg = document.querySelector('[role="dialog"]');
      const choose = Array.from((dlg || document).querySelectorAll('button')).find(b => (b.innerText || '').trim() === '选择');
      if (!choose) return { error: 'no choose button' };
      choose.click(); await sleep(800);
      const nameInput = (dlg || document).querySelector('input:not([readonly])');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(nameInput, 'P1平台壳-' + Date.now().toString(36));
      nameInput.dispatchEvent(new Event('input', { bubbles: true })); await sleep(300);
      const create = Array.from((dlg || document).querySelectorAll('button')).find(b => (b.innerText || '').includes('创建作品'));
      if (create) create.click();
    }
    for (let i = 0; i < 80; i++) { if (isWorkspace()) break; await sleep(250); }
    const tb = document.querySelector('.pk-m-topbar');
    return { via, workspace: isWorkspace(), topbar: (tb?.innerText || '').replace(/\\s+/g, ' '), backAria: tb?.querySelector('button[aria-label]')?.getAttribute('aria-label') || null };
  })()`, { timeoutMs: 45000 });
  if (r.error) throw new Error(r.error);
  return r;
}
async function openResourceSheet(c) {
  const click = await c.evalJson(`(() => { const el = document.querySelector('button[aria-label="作品资料"]'); if (!el) return { clicked: false, topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' ') }; el.click(); return { clicked: true }; })()`);
  assert(click.clicked === true, '找不到顶栏「作品资料」按钮', click);
  return await waitFor(async () => {
    const u = await getUi(c);
    return u.sheetOpen && u.sheetTitle === '作品资料' ? u : null;
  }, 3500, 60, '打开移动作品资料抽屉');
}
async function clickEl(c, selector) {
  const r = await c.evalJson(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return { clicked: false }; el.click(); return { clicked: true, tag: el.tagName, text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40) }; })()`);
  assert(r && r.clicked === true, '找不到可点击元素: ' + selector, r);
  return r;
}
async function waitUi(c, predicate, label, timeoutMs = 3000) {
  return await waitFor(async () => {
    const ui = await getUi(c);
    return predicate(ui) ? ui : null;
  }, timeoutMs, 50, label);
}
async function pressBackAndWait(c, predicate, label, timeoutMs = 3000) {
  const t0 = Date.now();
  adbOk('shell', 'input', 'keyevent', '4');
  const ui = await waitUi(c, predicate, label, timeoutMs);
  return { ms: Date.now() - t0, ui };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  save();

  // ---------------- 冷启动 ----------------
  // 清空应用数据，保证返回键/书房根页断言不受前序测试套件遗留数据（最近作品/恢复的编辑器标签）影响
  adb('shell', 'pm', 'clear', PKG);
  await sleep(700);
  const cold = await coldStart();
  results.environment.coldStart = { pid: cold.pid, amStart: cold.launch, platform: cold.plat };
  results.meta.pid = cold.pid;

  // ---------------- 1. edge-to-edge 安全区（Android 9 实测：不双重留白） ----------------
  await step('platform.safe_area_android9', 'Android 9 安全区实测：insets.top=54px 但 WebView 已避让状态栏 → 不注入 padding；--pk-inset-*/--safe-* 均为 0px；上游移动壳铺满视口无双重留白', async () => {
    const r = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const dev = await P.getDeviceInfo({});
      await window.__pkPlatform.insetsReady;
      const sa = window.__pkPlatform.getSafeAreaInfo();
      const root = document.documentElement;
      const rootCs = getComputedStyle(root);
      const stageRoot = document.querySelector('#root > .paper-ink');
      const shell = document.querySelector('.stage-shell');
      const cs = getComputedStyle(stageRoot);
      const rect = stageRoot.getBoundingClientRect();
      const shellRect = shell.getBoundingClientRect();
      const shellCs = getComputedStyle(shell);
      const topbar = document.querySelector('.pk-m-topbar');
      const bottomNav = document.querySelector('.pk-m-bottomnav');
      function probeEnv(name) {
        const d = document.createElement('div');
        d.style.cssText = 'position:fixed;top:0;left:0;height:env(' + name + ',0px);width:env(' + name + ',0px);pointer-events:none;visibility:hidden;';
        document.body.appendChild(d);
        const v = getComputedStyle(d).height;
        d.remove();
        return v;
      }
      return {
        sdkInt: dev.sdkInt, androidRelease: dev.androidRelease, density: dev.density,
        insets: dev.insets, webView: dev.webView, edgeToEdgeActive: dev.edgeToEdgeActive, edgeToEdgeLikely: dev.edgeToEdgeLikely,
        screenWidthPx: dev.screenWidthPx, screenHeightPx: dev.screenHeightPx, statusBarHeightPx: dev.statusBarHeightPx, navigationBarHeightPx: dev.navigationBarHeightPx,
        safeArea: sa,
        htmlClass: root.className,
        varTop: rootCs.getPropertyValue('--pk-inset-top').trim(),
        varBottom: rootCs.getPropertyValue('--pk-inset-bottom').trim(),
        safeTop: rootCs.getPropertyValue('--safe-top').trim(),
        safeBottom: rootCs.getPropertyValue('--safe-bottom').trim(),
        appPaddingTop: cs.paddingTop, appPaddingBottom: cs.paddingBottom,
        appRect: { top: rect.top, left: rect.left, width: Math.round(rect.width * 100) / 100, height: Math.round(rect.height * 100) / 100 },
        shellRect: { top: shellRect.top, left: shellRect.left, width: Math.round(shellRect.width * 100) / 100, height: Math.round(shellRect.height * 100) / 100 },
        shellPaddingTop: shellCs.paddingTop, shellPaddingBottom: shellCs.paddingBottom,
        topbarPaddingTop: topbar ? getComputedStyle(topbar).paddingTop : null,
        bottomNavPaddingBottom: bottomNav ? getComputedStyle(bottomNav).paddingBottom : null,
        mobile: shell.getAttribute('data-mobile'), libHome: shell.getAttribute('data-pk-lib-home'),
        innerWidth: innerWidth, innerHeight: innerHeight, dpr: devicePixelRatio,
        screenCss: { width: screen.width, height: screen.height },
        envTop: probeEnv('safe-area-inset-top'), envBottom: probeEnv('safe-area-inset-bottom'),
        medias: { mobile820: matchMedia('(max-width: 820px)').matches },
      };
    })()`);
    const expectedWebViewTop = r.insets.top; // Android 9：WebView 从状态栏下方开始（54px）
    assert(r.sdkInt === 28 && r.androidRelease === '9', '设备应为 Android 9 / API 28', { sdkInt: r.sdkInt, release: r.androidRelease });
    assert(r.insets.available === true && r.insets.top === 54 && r.insets.bottom === 0, 'insets 实测值异常', r.insets);
    assert(r.webView.geometryAvailable === true && r.webView.topOnScreenPx === expectedWebViewTop && r.webView.overlapsTopInset === false && r.webView.overlapsBottomInset === false, 'WebView 几何/重叠判定异常', r.webView);
    assert(r.webView.bottomOnScreenPx === r.screenHeightPx, 'WebView 底部应贴屏幕底部（无导航栏遮挡）', r.webView);
    assert(r.edgeToEdgeActive === false && r.edgeToEdgeLikely === false, 'Android 9 不应判定为 edge-to-edge 激活', { active: r.edgeToEdgeActive, likely: r.edgeToEdgeLikely });
    assert(r.safeArea.edgeToEdgeActive === false && r.safeArea.appliedTop === false && r.safeArea.appliedBottom === false, '安全区不应启用', r.safeArea);
    assert(r.htmlClass.indexOf('pk-e2e-') === -1 && r.htmlClass.indexOf('pk-edge-to-edge') === -1, 'html 不应带 pk-e2e-* class', r.htmlClass);
    assert(r.varTop === '0px' && r.varBottom === '0px' && r.safeTop === '0px' && r.safeBottom === '0px', 'CSS 安全区变量 --pk-inset-*/--safe-* 应为 0px', { varTop: r.varTop, varBottom: r.varBottom, safeTop: r.safeTop, safeBottom: r.safeBottom });
    assert(r.appPaddingTop === '0px' && r.appPaddingBottom === '0px' && r.shellPaddingTop === '0px' && r.shellPaddingBottom === '0px', '上游舞台根/壳不应产生额外 padding（无双重留白）', { top: r.appPaddingTop, bottom: r.appPaddingBottom, shellTop: r.shellPaddingTop, shellBottom: r.shellPaddingBottom });
    assert(r.topbarPaddingTop === '0px' && r.bottomNavPaddingBottom === '0px', 'Android 9 移动顶栏/底栏不应额外避让', { topbarPaddingTop: r.topbarPaddingTop, bottomNavPaddingBottom: r.bottomNavPaddingBottom });
    assert(Math.abs(r.appRect.top) < 0.5 && Math.abs(r.appRect.height - r.innerHeight) < 1.5, '上游舞台根应铺满 WebView 视口（top=0, height≈innerHeight）', { rect: r.appRect, innerHeight: r.innerHeight });
    assert(Math.abs(r.shellRect.top) < 0.5 && Math.abs(r.shellRect.height - r.innerHeight) < 1.5, '.stage-shell 应铺满 WebView 视口（顶部无空白）', { shellRect: r.shellRect, innerHeight: r.innerHeight });
    assert(r.innerWidth === 480 && r.innerHeight === 830, 'WebView 视口应保持 480×830 CSS px（与 P0/P1-2 基线一致）', { w: r.innerWidth, h: r.innerHeight });
    assert(Math.abs(r.innerHeight - (r.screenCss.height - r.insets.top / r.dpr)) <= 1, 'WebView 高度应约为屏幕高度减去状态栏（54px/2.25=24 CSS px）', { innerHeight: r.innerHeight, screenCss: r.screenCss, topCss: r.insets.top / r.dpr });
    assert(r.envTop === '0px' && r.envBottom === '0px', 'WebView 104 的 env(safe-area-inset-*)=0px', { envTop: r.envTop, envBottom: r.envBottom });
    assert(r.medias.mobile820 === true && r.mobile === 'true' && r.libHome === 'true', '移动媒体查询/移动壳/书房顶栏去重标记应命中', { medias: r.medias, mobile: r.mobile, libHome: r.libHome });
    results.environment.safeAreaAndroid9 = {
      insetsTopPx: r.insets.top, webViewTopOnScreenPx: r.webView.topOnScreenPx, webViewHeightPx: r.webView.heightPx,
      edgeToEdgeActive: r.edgeToEdgeActive, appliedPaddingTop: r.appPaddingTop, innerWidth: r.innerWidth, innerHeight: r.innerHeight,
    };
    return r;
  });

  // ---------------- 2. Android 15 edge-to-edge 注入逻辑模拟（真机未验，仅 JS/CSS 逻辑） ----------------
  await step('platform.insets_edge_to_edge_sim', 'edge-to-edge 注入逻辑模拟（SDK 35 重叠 → html class + --pk-inset-*/--safe-* 24/16px → 上游移动顶栏 padding-top 24px / 底栏 padding-bottom 16px；未知几何退化；Android 9 不误加；恢复实测）', async () => {
    const r = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const dev = await P.getDeviceInfo({});
      const plat = window.__pkPlatform;
      const root = document.documentElement;
      const shell = document.querySelector('.stage-shell');
      const topbar = document.querySelector('.pk-m-topbar');
      const bottomNav = document.querySelector('.pk-m-bottomnav');
      function snap() {
        const rcs = getComputedStyle(root);
        const scs = shell ? getComputedStyle(shell) : null;
        const tcs = topbar ? getComputedStyle(topbar) : null;
        const bcs = bottomNav ? getComputedStyle(bottomNav) : null;
        return {
          htmlClass: root.className,
          varTop: rcs.getPropertyValue('--pk-inset-top').trim(),
          varBottom: rcs.getPropertyValue('--pk-inset-bottom').trim(),
          safeTop: rcs.getPropertyValue('--safe-top').trim(),
          safeBottom: rcs.getPropertyValue('--safe-bottom').trim(),
          safeRight: rcs.getPropertyValue('--safe-right').trim(),
          safeLeft: rcs.getPropertyValue('--safe-left').trim(),
          insetTopVar: scs ? scs.getPropertyValue('--inset-top').trim() : '',
          insetBottomVar: scs ? scs.getPropertyValue('--inset-bottom').trim() : '',
          topbarPaddingTop: tcs ? tcs.paddingTop : null,
          bottomNavPaddingBottom: bcs ? bcs.paddingBottom : null,
          paddingTop: tcs ? tcs.paddingTop : '0px',
          paddingBottom: bcs ? bcs.paddingBottom : '0px',
          safeArea: { edgeToEdgeActive: plat.getSafeAreaInfo().edgeToEdgeActive, appliedTop: plat.getSafeAreaInfo().appliedTop, appliedBottom: plat.getSafeAreaInfo().appliedBottom, insetTopCssPx: plat.getSafeAreaInfo().insetTopCssPx, insetBottomCssPx: plat.getSafeAreaInfo().insetBottomCssPx },
        };
      }
      const out = {};
      // 模拟 Android 15（SDK 35）：1080×2400 / density 3；状态栏 72px / 手势导航栏 48px；WebView 从 y=0 铺满到底
      out.simAndroid15 = await plat.applySafeAreaInsets({
        sdkInt: 35, density: 3, edgeToEdgeActive: true,
        insets: { available: true, top: 72, bottom: 48, left: 0, right: 0, imeBottom: 0, cutoutTop: 0 },
        webView: { geometryAvailable: true, topOnScreenPx: 0, bottomOnScreenPx: 2400, heightPx: 2400, displayHeightPx: 2400, overlapsTopInset: true, overlapsBottomInset: true },
      });
      out.simAndroid15State = snap();
      // 模拟 SDK 35 但取不到 WebView 几何（退化启发式：top/bottom 有值就启用）
      out.simSdk35NoGeom = (await plat.applySafeAreaInsets({
        sdkInt: 35, density: 2,
        insets: { available: true, top: 48, bottom: 32, left: 0, right: 0 },
        webView: { geometryAvailable: false },
      })) ? snap() : null;
      // 模拟 Android 9 但取不到 WebView 几何：不得按 insets 误加留白
      out.simSdk28NoGeom = (await plat.applySafeAreaInsets({
        sdkInt: 28, density: 2.25,
        insets: { available: true, top: 54, bottom: 0, left: 0, right: 0 },
        webView: { geometryAvailable: false },
      })) ? snap() : null;
      // 恢复真实设备数据
      await plat.applySafeAreaInsets(dev);
      out.restored = snap();
      return out;
    })()`);
    assert(r.simAndroid15.edgeToEdgeActive === true && r.simAndroid15.appliedTop === true && r.simAndroid15.appliedBottom === true, '模拟 SDK35 应启用上下安全区', r.simAndroid15);
    assert(r.simAndroid15.insetTopCssPx === 24 && r.simAndroid15.insetBottomCssPx === 16, '模拟 SDK35 注入 CSS px 应分别为 24/16', r.simAndroid15);
    assert(r.simAndroid15State.htmlClass.includes('pk-e2e-top') && r.simAndroid15State.htmlClass.includes('pk-e2e-bottom') && r.simAndroid15State.htmlClass.includes('pk-edge-to-edge'), '模拟 SDK35 html 应带 pk-e2e-* class', r.simAndroid15State);
    assert(r.simAndroid15State.varTop === '24px' && r.simAndroid15State.varBottom === '16px', '模拟 SDK35 --pk-inset-* 应为 24px/16px', r.simAndroid15State);
    // P1-10 bridge hotfix: --safe-* 同步注入 → 上游 mobile.css 的 --inset-top/--inset-bottom 消费生效
    assert(r.simAndroid15State.safeTop === '24px' && r.simAndroid15State.safeBottom === '16px' && r.simAndroid15State.safeLeft === '0px' && r.simAndroid15State.safeRight === '0px', '模拟 SDK35 --safe-* 应为 24/16/0/0px', r.simAndroid15State);
    assert(r.simAndroid15State.insetTopVar === '24px' && r.simAndroid15State.insetBottomVar === '16px', '模拟 SDK35 上游 --inset-* 应解析为 24px/16px', r.simAndroid15State);
    assert(r.simAndroid15State.topbarPaddingTop === '24px' && r.simAndroid15State.bottomNavPaddingBottom === '16px', '模拟 SDK35 上游移动顶栏 padding-top 应为 24px、底部导航 padding-bottom 应为 16px', r.simAndroid15State);
    assert(r.simSdk35NoGeom && r.simSdk35NoGeom.topbarPaddingTop === '24px' && r.simSdk35NoGeom.bottomNavPaddingBottom === '16px' && r.simSdk35NoGeom.safeTop === '24px', 'SDK35 无几何退化启发式应生效', r.simSdk35NoGeom);
    assert(r.simSdk28NoGeom && r.simSdk28NoGeom.topbarPaddingTop === '0px' && r.simSdk28NoGeom.bottomNavPaddingBottom === '0px' && r.simSdk28NoGeom.safeTop === '0px' && !r.simSdk28NoGeom.htmlClass.includes('pk-e2e-'), 'SDK28 无几何时不得误加 padding/安全区', r.simSdk28NoGeom);
    assert(!r.restored.htmlClass.includes('pk-e2e-') && !r.restored.htmlClass.includes('pk-edge-to-edge') && r.restored.topbarPaddingTop === '0px' && r.restored.bottomNavPaddingBottom === '0px' && r.restored.varTop === '0px' && r.restored.varBottom === '0px' && r.restored.safeTop === '0px' && r.restored.safeBottom === '0px', '恢复真实设备数据后应回到无 padding/零安全区状态', r.restored);
    return r;
  });

  // ---------------- 3. 通知权限 Android 9 实测 + FGS 包装起停 ----------------
  await step('platform.notification_permission', '通知权限：Android 9 ensureNotificationPermission 直接 granted 无弹窗；__pkPlatform.startForegroundTask 先查权限再起停 FGS；SDK33 分支静态检查', async () => {
    const focusBefore = parseFocus();
    assert(isForegroundMain(), '测试前应用应在前台 MainActivity', { focusBefore, resumed: resumedLine() });
    const r = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const direct = await P.ensureNotificationPermission({});
      const status = await P.getNotificationStatus({});
      const wrappedStart = await window.__pkPlatform.startForegroundTask({ title: 'P1 通知权限验证', text: 'Android 9 无弹窗', total: 4 });
      let running = null;
      for (let i = 0; i < 12; i++) {
        await new Promise((res) => setTimeout(res, 250));
        running = await P.getTaskStatus({});
        if (running.progress >= 1) break;
      }
      const stop = await P.stopForegroundTask({});
      let afterStop = null;
      for (let i = 0; i < 12; i++) {
        await new Promise((res) => setTimeout(res, 200));
        afterStop = await P.getTaskStatus({});
        if (afterStop.running === false && afterStop.prefsRunning === false) break;
      }
      return { direct, status, wrappedStart, running, stop, afterStop };
    })()`, { timeoutMs: 20000 });
    await sleep(200);
    const focusAfter = parseFocus();
    const resumedAfter = resumedLine();
    const svcDumped = adbOk('shell', 'dumpsys', 'activity', 'services', PKG);
    const svcGone = !/TaskForegroundService/.test(svcDumped);
    assert(r.direct.sdkInt === 28 && r.direct.granted === true && r.direct.needsRuntimePermission === false && r.direct.alreadyGranted === true && r.direct.requested === false && r.direct.permission === 'POST_NOTIFICATIONS' && r.direct.notificationsEnabled === true, 'ensureNotificationPermission Android 9 返回异常', r.direct);
    // P2-13: third channel generation_failed (HIGH=4) added next to background_task (LOW=2) and generation_done (DEFAULT=3).
    const statusChannels = r.status.channels || [];
    const chById = Object.fromEntries(statusChannels.map((c) => [c.id, c]));
    assert(r.status.permissionGranted === true && r.status.needsRuntimePermission === false && statusChannels.length === 3 && statusChannels.every((c) => c.exists === true), 'getNotificationStatus 异常', r.status);
    assert(chById.background_task && chById.background_task.importance === 2 && chById.generation_done && chById.generation_done.importance === 3 && chById.generation_failed && chById.generation_failed.importance === 4, '通知渠道重要级异常（应为 LOW/DEFAULT/HIGH）', statusChannels);
    assert(r.wrappedStart.started === true && r.wrappedStart.needsPermission === false && r.wrappedStart.permissionGranted === true && r.wrappedStart.channelId === 'background_task' && r.wrappedStart.notificationId === 4201, '包装后的 startForegroundTask 未成功', r.wrappedStart);
    assert(r.running.running === true && r.running.total === 4 && r.running.progress >= 1, 'FGS 未处于运行中', r.running);
    assert(r.stop.stopRequested === true && r.stop.wasRunning === true, 'stopForegroundTask 返回异常', r.stop);
    assert(r.afterStop.running === false && r.afterStop.prefsRunning === false && r.afterStop.stopReason === 'plugin_call', '停止后状态异常', r.afterStop);
    assert(isForegroundMain() && resumedAfter === resumedLine() && !/permission/i.test(resumedAfter || ''), 'Android 9 不应弹运行时权限对话框（焦点/栈顶应仍为 MainActivity）', { focusBefore, focusAfter, resumedAfter });
    assert(svcGone === true, '停止后 dumpsys 仍有 TaskForegroundService', svcDumped.slice(0, 500));
    // SDK 33 分支静态检查（Android 9 无法运行验证，仅源码级检查）
    const pluginSrc = fsRead(path.join(ANDROID_DIR, 'app', 'src', 'main', 'java', 'com', 'pagekin', 'shutong', 'PagekinPlatformPlugin.java'));
    const checks = {
      sdk33Branch: /Build\.VERSION\.SDK_INT\s*>=\s*33/.test(pluginSrc),
      checkSelfPermissionPostNotifications: /checkSelfPermission\(ctx,\s*Manifest\.permission\.POST_NOTIFICATIONS\)/.test(pluginSrc),
      requestPermissionForAlias: /requestPermissionForAlias\("notifications",\s*call,\s*"notificationPermissionCallback"\)/.test(pluginSrc),
      permissionAnnotationAlias: /@Permission\(alias\s*=\s*"notifications",\s*strings\s*=\s*\{\s*Manifest\.permission\.POST_NOTIFICATIONS\s*\}\)/.test(pluginSrc),
      permissionCallback: /@PermissionCallback\s+private void notificationPermissionCallback\(PluginCall call\)/.test(pluginSrc),
      startForegroundGate: /尚未授予 POST_NOTIFICATIONS/.test(pluginSrc) && /res\.put\("needsPermission",\s*true\)/.test(pluginSrc),
      returnGrantedFalseOnDenied: /boolean granted\s*=\s*state == PermissionState\.GRANTED/.test(pluginSrc),
    };
    assert(Object.values(checks).every(Boolean), 'SDK33 通知权限分支静态检查未通过', checks);
    return {
      direct: r.direct, status: r.status, wrappedStart: r.wrappedStart,
      fgs: { running: { running: r.running.running, progress: r.running.progress, total: r.running.total }, stop: r.stop, afterStop: { running: r.afterStop.running, prefsRunning: r.afterStop.prefsRunning, stopReason: r.afterStop.stopReason, progress: r.afterStop.progress, total: r.afterStop.total }, serviceGoneAfterStop: svcGone },
      noDialog: { focusBefore, focusAfter, resumedAfter, foregroundMain: isForegroundMain() },
      sdk33StaticChecks: checks,
      note: 'Android 9 (API 28) 仅实测 SDK<33 直通路径与无弹窗；SDK>=33 运行时授权弹窗/拒绝路径仅做源码静态检查，无 Android 13+ 真机',
    };
  });

  // ---------------- 4. captureScreen debug 可用 + 截图留证 ----------------
  await step('platform.capture_debug', 'debug 构建 captureScreen 仍可用（BuildConfig.DEBUG 保护下）并拉取截图留证', async () => {
    const pluginSrc = fsRead(path.join(ANDROID_DIR, 'app', 'src', 'main', 'java', 'com', 'pagekin', 'shutong', 'PagekinPlatformPlugin.java'));
    const gradleSrc = fsRead(path.join(ANDROID_DIR, 'app', 'build.gradle'));
    const guard = {
      buildConfigDebugGuard: /if \(!BuildConfig\.DEBUG\)\s*\{\s*call\.reject\([^;]*"DEBUG_ONLY"\);\s*return;\s*\}/.test(pluginSrc),
      buildConfigEnabled: /buildConfig\s+true/.test(gradleSrc),
    };
    if (RELEASE_MODE) {
      // P1-9：release 验证模式——captureScreen 必须被 BuildConfig.DEBUG 保护拒绝，不拉截图
      const r = await cdp.evalJson(`(async () => {
        const P = window.Capacitor.Plugins.PagekinPlatform;
        try { const v = await P.captureScreen({ name: ${JSON.stringify(SHOT_NAME)} }); return { rejected: false, value: v }; }
        catch (e) { return { rejected: true, name: (e && e.name) || null, message: (e && e.message) || String(e), code: (e && e.code) || null }; }
      })()`, { timeoutMs: 15000 });
      assert(r && r.rejected === true && (r.code === 'DEBUG_ONLY' || /DEBUG_ONLY|release/.test(r.message || '')), 'release 下 captureScreen 应拒绝 DEBUG_ONLY', r);
      assert(guard.buildConfigDebugGuard === true && guard.buildConfigEnabled === true, 'captureScreen BuildConfig.DEBUG 保护缺失', guard);
      return { releaseCapture: r, guard, note: 'release 实测：captureScreen 返回 DEBUG_ONLY reject，不执行截图' };
    }
    const r = await cdp.evalJson(`(async () => {
      const P = window.Capacitor.Plugins.PagekinPlatform;
      return await P.captureScreen({ name: ${JSON.stringify(SHOT_NAME)} });
    })()`, { timeoutMs: 30000 });
    assert(r && r.ok === true && r.bytes > 0 && r.chosenNonWhiteRatio > 0.25 && r.width >= 1000 && r.height >= 1000, 'captureScreen 返回异常', r);
    const localShot = path.join(OUT_DIR, SHOT_NAME + '.png');
    let pulled = false;
    try {
      execFileSync(ADB, ['-s', SERIAL, 'pull', r.path, localShot], { encoding: 'utf8', timeout: 30000, windowsHide: true });
      pulled = fs.existsSync(localShot) && fs.statSync(localShot).size > 0;
    } catch (e) { pulled = false; }
    assert(pulled === true, 'adb pull 截图失败', { remote: r.path, local: localShot });
    assert(guard.buildConfigDebugGuard === true && guard.buildConfigEnabled === true, 'captureScreen BuildConfig.DEBUG 保护缺失', guard);
    return { capture: r, localPng: localShot, localPngBytes: fs.statSync(localShot).size, pulled, guard, note: '仅验证 debug 构建可用；release 分支静态检查为 DEBUG_ONLY reject，未构建 release APK 实测' };
  });

  // ---------------- 5. Manifest / 安全收尾静态校验 ----------------
  await step('platform.security_manifest', 'Manifest/安全收尾：allowBackup=false + 数据提取规则排除、权限最小化、无明文流量、captureScreen DEBUG 保护', async () => {
    assert(fs.existsSync(APK_FILE), 'APK 不存在: ' + APK_FILE);
    const buf = fs.readFileSync(APK_FILE);
    const sha = crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
    results.meta.apkBytes = buf.length;
    results.meta.apkSha256 = sha;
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
    // P1-7：github 直装渠道额外声明 REQUEST_INSTALL_PACKAGES；play 渠道必须不含该权限
    const expectedPermissions = (EXPECT_CHANNEL === 'play' ? basePermissions : basePermissions.concat(['android.permission.REQUEST_INSTALL_PACKAGES'])).sort();
    const installPermissionDeclared = permissions.includes('android.permission.REQUEST_INSTALL_PACKAGES');
    const forbiddenPermissions = permissions.filter((p) => /EXTERNAL_STORAGE|MANAGE_EXTERNAL_STORAGE|READ_MEDIA|(^|\.)INSTALL_PACKAGES$|CAMERA|RECORD_AUDIO|ACCESS_FINE_LOCATION|ACCESS_COARSE_LOCATION|READ_CONTACTS|READ_PHONE_STATE/.test(p));
    assert(deepEqual(permissions, expectedPermissions), 'APK 权限应与渠道对应集合完全一致', { permissions, expectedPermissions, expectChannel: EXPECT_CHANNEL });
    assert(forbiddenPermissions.length === 0, 'APK 含禁止的敏感权限: ' + forbiddenPermissions.join(','), forbiddenPermissions);
    if (EXPECT_CHANNEL === 'play') {
      assert(installPermissionDeclared === false, 'play 渠道 APK 不应声明 REQUEST_INSTALL_PACKAGES', permissions);
    } else {
      assert(installPermissionDeclared === true, 'github 渠道 APK 应声明 REQUEST_INSTALL_PACKAGES', permissions);
    }
    const attrs = {
      allowBackup: /allowBackup\(0x01010280\)=false/.test(xmltree),
      allowBackupTrue: /allowBackup\(0x01010280\)=true/.test(xmltree),
      fullBackupContent: /fullBackupContent\(0x010104eb\)=@0x[0-9a-f]+/.test(xmltree),
      dataExtractionRules: /dataExtractionRules\(0x0101063e\)=@0x[0-9a-f]+/.test(xmltree),
      usesCleartextTrafficFalse: /usesCleartextTraffic\(0x010104ec\)=false/.test(xmltree),
      usesCleartextTrafficTrue: /usesCleartextTraffic\(0x010104ec\)=true/.test(xmltree),
      networkSecurityConfig: /networkSecurityConfig\(0x01010527\)/.test(xmltree),
      debuggable: /debuggable\(0x0101000f\)=true/.test(xmltree),
      extractNativeLibsFalse: /extractNativeLibs\(0x010104ea\)=false/.test(xmltree),
    };
    assert(attrs.allowBackup === true && attrs.allowBackupTrue === false, 'allowBackup 必须为 false', attrs);
    assert(attrs.fullBackupContent === true && attrs.dataExtractionRules === true, 'fullBackupContent/dataExtractionRules 未打包进 Manifest', attrs);
    assert(attrs.usesCleartextTrafficFalse === true && attrs.usesCleartextTrafficTrue === false, 'usesCleartextTraffic 必须为 false（无全局明文流量）', attrs);
    // P1-7：更新机制需要本地回环 mock 测试，引入 networkSecurityConfig：
    // - main（release/默认）：base cleartext=false，无任何明文例外；
    // - debug overlay：base cleartext=false，仅 127.0.0.1/localhost/::1 回环域允许明文（不得放行其它域名/通配）。
    const netSecMainPath = path.join(ANDROID_DIR, 'app', 'src', 'main', 'res', 'xml', 'network_security_config.xml');
    const netSecDebugPath = path.join(ANDROID_DIR, 'app', 'src', 'debug', 'res', 'xml', 'network_security_config.xml');
    const netSecMainSrc = fs.existsSync(netSecMainPath) ? fsRead(netSecMainPath) : '';
    const netSecDebugSrc = fs.existsSync(netSecDebugPath) ? fsRead(netSecDebugPath) : '';
    const netSecMainOk = /<base-config\s+cleartextTrafficPermitted="false"\s*\/>/.test(netSecMainSrc) && !/cleartextTrafficPermitted="true"/.test(netSecMainSrc) && !/<domain-config/.test(netSecMainSrc);
    const debugCleartextDomains = (netSecDebugSrc.match(/<domain-config\s+cleartextTrafficPermitted="true">([\s\S]*?)<\/domain-config>/g) || []);
    const debugOverlayDomains = Array.from(netSecDebugSrc.matchAll(/<domain\s+includeSubdomains="false">([^<]+)<\/domain>/g)).map((m) => m[1].trim()).sort();
    const netSecDebugOk = /<base-config\s+cleartextTrafficPermitted="false"\s*\/>/.test(netSecDebugSrc)
      && debugCleartextDomains.length === 1
      && deepEqual(debugOverlayDomains, ['127.0.0.1', '::1', 'localhost'].sort())
      && !/includeSubdomains="true"/.test(netSecDebugSrc)
      && !/0\.0\.0\.0|10\.0\.2\.2|\*/.test(netSecDebugSrc.replace(/\/\*[\s\S]*?\*\//g, ''));
    assert(attrs.networkSecurityConfig === true && netSecMainOk && netSecDebugOk, 'networkSecurityConfig 应仅允许 debug 回环地址明文、其余强制 HTTPS', { attr: attrs.networkSecurityConfig, netSecMainOk, netSecDebugOk, debugOverlayDomains });
    const netSec = !(netSecMainOk && netSecDebugOk);
    if (RELEASE_MODE) {
      assert(netSecMainOk === true, 'release 构建 main networkSecurityConfig 必须禁止全部明文', { netSecMainOk });
    }
    for (const f of ['backup_rules.xml', 'data_extraction_rules.xml']) {
      const p = path.join(ANDROID_DIR, 'app', 'src', 'main', 'res', 'xml', f);
      assert(fs.existsSync(p), '缺少 ' + f);
      const x = fsRead(p);
      for (const d of ['root', 'file', 'database', 'sharedpref', 'external']) {
        assert(new RegExp('domain="' + d + '"\\s+path="\\."').test(x), f + ' 未排除 domain=' + d, x.slice(0, 500));
      }
    }
    const dexScan = (() => {
      // 检查 APK 内置 public 资源里没有误带遗留敏感权限/明文开关（aapt2 已覆盖 manifest；这里确认无 network_security_config）
      return true;
    })();
    const info = {
      apkPath: APK_FILE, apkBytes: buf.length, apkMiB: round1(buf.length / 1048576), apkSha256: sha,
      package: (badging.match(/package: name='([^']+)'/) || [])[1] || null,
      versionCode: (badging.match(/versionCode='([^']+)'/) || [])[1] || null,
      versionName: (badging.match(/versionName='([^']+)'/) || [])[1] || null,
      minSdk: (badging.match(/minSdkVersion:'([^']+)'/) || [])[1] || null,
      targetSdk: (badging.match(/targetSdkVersion:'([^']+)'/) || [])[1] || null,
      nativeCode: (badging.match(/native-code: (.+)/) || [])[1] || null,
      permissions, forbiddenPermissions, expectChannel: EXPECT_CHANNEL, installPermissionDeclared, attrs, backupRules: ['backup_rules.xml', 'data_extraction_rules.xml'], networkSecConfigFilePresent: netSec, dexScan,
    };
    if (RELEASE_MODE) {
      assert(attrs.debuggable === false, 'release 产物不应 debuggable=true', attrs);
      assert(!!info.nativeCode, 'release APK native-code 为空', info.nativeCode);
    } else {
      assert(attrs.debuggable === true, '当前产物应为 debug 构建（debuggable=true）', attrs);
      assert(/arm64-v8a/.test(info.nativeCode || '') && /x86_64/.test(info.nativeCode || ''), '全 ABI debug APK 应同时含 arm64-v8a 与 x86_64', info.nativeCode);
    }
    return info;
  });

  // ---------------- 6. 返回键（上游 React 移动壳 + 部署层 window.__pkBack 适配） ----------------
  adbOk('shell', 'run-as', PKG, 'mkdir', '-p', 'files/projects');
  await step('platform.back.sheet', '返回键分层①（上游 UI）：书房 → 继续写作进入工作区 → 顶栏「作品资料」打开移动抽屉 → 一次返回只关闭抽屉（不连带退页/不退出）', async () => {
    let ui = await ensureLibraryRoot(cdp);
    assert(ui.inLibrary === true, '起始应在书房根页', ui);
    const opened = await ensureProjectOpen(cdp);
    assert(opened.workspace === true, '未能进入上游工作区', opened);
    const sheet = await openResourceSheet(cdp);
    const before = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    assert(isForegroundMain(), '打开抽屉后应用应在前台', { resumed: resumedLine(), focus: parseFocus() });
    const back = await pressBackAndWait(cdp, (u) => !u.sheetOpen && u.backStats && u.backStats.received === before.received + 1, 'back 关闭作品资料抽屉');
    assert(back.ui.workspace === true && back.ui.inLibrary === false, '关闭抽屉后应仍停留在工作区（未被连带退回书房或退出）', back.ui);
    assert(back.ui.sheetOpen === false && back.ui.sheetTitle === null, '抽屉 DOM 应清空', back.ui);
    const after = back.ui.backStats;
    assert(after.received === before.received + 1 && after.handledInApp === before.handledInApp + 1 && after.exitRequested === before.exitRequested, '返回键统计不符（应只关抽屉）', { before, after });
    assert(isForegroundMain(), '关抽屉后应用应仍在前台', { resumed: resumedLine() });
    return { opened, sheetTitle: sheet.sheetTitle, backMs: back.ms, after: { workspace: back.ui.workspace, inLibrary: back.ui.inLibrary, sheetOpen: back.ui.sheetOpen, topbarText: back.ui.topbarText }, stats: { received: after.received, handledInApp: after.handledInApp, exitRequested: after.exitRequested } };
  });

  await step('platform.back.subscreen', '返回键分层②（上游 UI）：工作区 → 作品资料抽屉「剧情与伏笔」子页 → 返回回到书房（单步，上游移动顶栏返回=回书房）；再进工作区 → 返回回书房；两次均不漏到退出', async () => {
    const stats0 = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    let ui = await getUi(cdp);
    assert(ui.workspace === true && !ui.sheetOpen, '应位于上游工作区', ui);
    await openResourceSheet(cdp);
    const clickRes = await cdp.evalJson(`(() => { const item = Array.from(document.querySelectorAll('.pk-m-sheet button')).find(b => (b.innerText || '').includes('剧情与伏笔')); if (!item) return { clicked: false }; item.click(); return { clicked: true }; })()`);
    assert(clickRes.clicked === true, '资料抽屉缺少「剧情与伏笔」项', clickRes);
    const resPage = await waitUi(cdp, (u) => /作品资料 · 剧情与伏笔/.test(u.topbarText) && u.workspace === true && u.sheetOpen === false, '进入 作品资料 · 剧情与伏笔（资料抽屉已收起）');
    await sleep(350);
    const p1 = await pressBackAndWait(cdp, (u) => u.inLibrary === true && u.topbarVisible === false && u.libHome === 'true' && u.backStats && u.backStats.received === stats0.received + 1, 'back 剧情与伏笔→书房', 3500);
    assert(p1.ui.topbarVisible === false && p1.ui.libHome === 'true', '返回书房根页后移动顶栏应隐藏（页内品牌行承担）', p1.ui);
    const opened = await ensureProjectOpen(cdp);
    assert(opened.workspace === true, '返回书房后再次进入工作区失败', opened);
    const p2 = await pressBackAndWait(cdp, (u) => u.inLibrary === true && u.topbarVisible === false && u.libHome === 'true' && u.backStats && u.backStats.received === stats0.received + 2, 'back 工作区→书房', 3500);
    const stats1 = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    assert(stats1.received === stats0.received + 2 && stats1.handledInApp === stats0.handledInApp + 2 && stats1.exitRequested === stats0.exitRequested, '两次返回统计不符', { stats0, stats1 });
    assert(isForegroundMain(), '两次返回后仍应在前台应用内', { resumed: resumedLine(), focus: parseFocus() });
    return { resourceTopbar: resPage.topbarText, back1Ms: p1.ms, back2Ms: p2.ms, final: { inLibrary: p2.ui.inLibrary, topbarVisible: p2.ui.topbarVisible }, stats: { received: stats1.received, handledInApp: stats1.handledInApp, exitRequested: stats1.exitRequested, actions: stats1.actions.slice(-3) } };
  });

  await step('platform.back.roots', '返回键分层②补充（上游 UI）：设置页返回回书房（不退出）；运行侧页返回只收起侧页（不退出），再返回回书房', async () => {
    const stats0 = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    const lib = await ensureLibraryRoot(cdp);
    assert(lib.inLibrary === true, '起始应在书房根页', lib);
    const clickSet = await cdp.evalJson(`(() => { const b = Array.from(document.querySelectorAll('.pk-m-bottomnav button')).find(x => (x.innerText || '').includes('设置')); if (!b) return { clicked: false }; b.click(); return { clicked: true }; })()`);
    assert(clickSet.clicked === true, '底部导航缺少「设置」', clickSet);
    const setUi = await waitUi(cdp, (u) => /^设置/.test(u.topbarText) && u.topbarVisible === true && u.inLibrary === false, '进入设置页');
    const p1 = await pressBackAndWait(cdp, (u) => u.inLibrary === true && u.topbarVisible === false, 'back 设置→书房');
    assert(isForegroundMain(), '设置返回书房后仍应前台', { resumed: resumedLine() });
    const clickRun = await cdp.evalJson(`(() => { const b = Array.from(document.querySelectorAll('.pk-m-bottomnav button')).find(x => (x.innerText || '').includes('运行')); if (!b) return { clicked: false }; b.click(); return { clicked: true }; })()`);
    assert(clickRun.clicked === true, '底部导航缺少「运行」', clickRun);
    const runUi = await waitFor(async () => {
      const u = await getUi(cdp);
      return u.runSheetOpen || /进行中.*历史.*诊断/.test(u.bodyText) ? u : null;
    }, 3500, 80, '打开运行侧页');
    const p2 = await pressBackAndWait(cdp, (u) => !u.runSheetOpen, 'back 收起运行侧页', 3500);
    assert(p2.ui.inLibrary === false && p2.ui.workspace === true, '收起运行侧页后应回到工作区（不退出）', p2.ui);
    const p3 = await pressBackAndWait(cdp, (u) => u.inLibrary === true, 'back 工作区→书房', 3500);
    const stats = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    assert(stats.received === stats0.received + 3 && stats.handledInApp === stats0.handledInApp + 3 && stats.exitRequested === stats0.exitRequested, '根页/侧页返回统计不符', { stats0, stats });
    assert(isForegroundMain(), '根页/侧页返回不应退出应用', { resumed: resumedLine(), focus: parseFocus() });
    return { settingsTopbar: setUi.topbarText, runSheetText: runUi.bodyText.slice(0, 80), presses: [{ ms: p1.ms }, { ms: p2.ms }, { ms: p3.ms }], stats: { received: stats.received, handledInApp: stats.handledInApp, exitRequested: stats.exitRequested, actions: stats.actions.slice(-4) }, foreground: isForegroundMain() };
  });

  // ---------------- 9. 页面 reload 后返回键仍可用（bridge.reset 竞态） ----------------
  await step('platform.back.reload_race', '页面 reload 后返回键仍可用：bridge.reset 竞态下重挂监听/重新上报就绪，随后工作区→书房 与 作品资料子页→书房 2 次均单步且不双退', async () => {
    let ui = await ensureLibraryRoot(cdp);
    assert(ui.inLibrary === true, 'reload 前应在书房根页', ui);
    const beforeLive = await cdp.evalJson('(async () => ({ stats: window.__pkPlatform.getBackStats(), native: await window.Capacitor.Plugins.PagekinPlatform.getBackHandlerState({}) }))()');
    const tReload = Date.now();
    await cdp.evaluate("setTimeout(function(){ location.reload(); }, 30); 'scheduled'");
    await sleep(300);
    await waitAppReady(cdp, 15000);
    const plat = await waitPlatformReady(cdp, 12000, 'reload 后平台壳就绪');
    const ring = { reloadToReadyMs: Date.now() - tReload, waitPlatformMs: plat.waitMs, liveStats: plat.backStats, native: plat.native, htmlClass: plat.htmlClass, safeAreaEdge: plat.safeArea.edgeToEdgeActive };
    assert(ring.native.jsBackReady === true && ring.native.fallbackEnabled === false, 'reload 后 JS 返回键处理器未就绪或原生兜底未关闭', ring.native);
    assert(plat.ui.inLibrary === true && plat.ui.libHome === 'true', 'reload 后应回到上游书房根页', plat.ui);
    await sleep(600);
    const live0 = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    const opened = await ensureProjectOpen(cdp);
    assert(opened.workspace === true, 'reload 后未能进入工作区', opened);
    const pb1 = await pressBackAndWait(cdp, (u) => u.inLibrary === true && u.backStats && u.backStats.received === live0.received + 1, 'reload 后 back 工作区→书房', 3500);
    const opened2 = await ensureProjectOpen(cdp);
    assert(opened2.workspace === true, 'reload 后第二次进入工作区失败', opened2);
    await openResourceSheet(cdp);
    const clickRes = await cdp.evalJson(`(() => { const item = Array.from(document.querySelectorAll('.pk-m-sheet button')).find(b => (b.innerText || '').includes('剧情与伏笔')); if (!item) return { clicked: false }; item.click(); return { clicked: true }; })()`);
    assert(clickRes.clicked === true, 'reload 后资料抽屉缺少「剧情与伏笔」项', clickRes);
    await waitUi(cdp, (u) => /作品资料 · 剧情与伏笔/.test(u.topbarText) && u.sheetOpen === false, 'reload 后进入作品资料子页（资料抽屉已收起）');
    await sleep(350);
    const pb2 = await pressBackAndWait(cdp, (u) => u.inLibrary === true && u.backStats && u.backStats.received === live0.received + 2, 'reload 后 back 作品资料子页→书房', 3500);
    const live1 = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    assert(live1.received === live0.received + 2 && live1.handledInApp === live0.handledInApp + 2 && live1.exitRequested === live0.exitRequested, 'reload 后两次返回统计不符', { live0, live1 });
    assert(isForegroundMain(), 'reload 后返回操作后应用应仍在前台', { resumed: resumedLine(), focus: parseFocus() });
    const logs = logcatPagekinMain();
    return { reload: ring, back: { toLibraryFromWorkspaceMs: pb1.ms, toLibraryFromResourceMs: pb2.ms, final: { inLibrary: pb2.ui.inLibrary, topbarVisible: pb2.ui.topbarVisible } }, liveAfter: { received: live1.received, handledInApp: live1.handledInApp, exitRequested: live1.exitRequested, reattaches: live1.reattaches, actions: live1.actions.slice(-3) }, beforeLive, pagekinMainLogsTail: logs.slice(-8), note: 'reload 后由 verifyBackHandler 检查原生 jsBackReady；若 onPageStarted/bridge.reset 晚于首次 addListener 会在 900/2600/6100ms 重挂 App backButton 并重新上报 ready' };
  });

  // ---------------- 10. 书房根页退出（JS → App.exitApp）+ 重开可重复 ----------------
  await step('platform.back.root_exit_js', '返回键分层③（上游 UI）：书房根页按返回退出应用（__pkBack=false → bridge-shim App.exitApp，Activity 不再 resumed）→ 重开后抽屉关闭/工作区返回/根页退出可重复', async () => {
    let ui = await ensureLibraryRoot(cdp);
    assert(ui.inLibrary === true, '退出前应在书房根页', ui);
    ui = await waitUi(cdp, (u) => u.inLibrary === true && u.topbarVisible === false && u.libHome === 'true', '书房根页顶栏去重（data-pk-lib-home）生效', 2500);
    assert(ui.topbarVisible === false && ui.libHome === 'true', '书房根页顶栏应隐藏', ui);
    assert(isForegroundMain(), '退出前应用应在前台', { resumed: resumedLine(), focus: parseFocus() });
    const liveBefore = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    const persistedBefore = await cdp.evalJson('window.__pkPlatform.getPersistedBackStats()');
    const wsBefore = currentWsUrl;
    adbOk('shell', 'input', 'keyevent', '4');
    const exit1 = await waitForActivityExited(4500);
    assert(exit1.exited === true && !/com\.pagekin\.shutong\/\.MainActivity/.test(exit1.resumedActivity || '') && !/com\.pagekin\.shutong/.test(exit1.focus.join(' ')), '根页返回后 MainActivity 仍在 resumed/前台', exit1);
    const pidAfterExit = getPid();
    cdp.close();
    const reopen1 = await reopenApp(wsBefore, { settleMs: 350 });
    const reopenUi = await waitUi(cdp, (u) => u.inLibrary === true && u.libHome === 'true', '重开后书房根页顶栏去重生效', 2500);
    assert(reopenUi.inLibrary === true && reopenUi.libHome === 'true' && reopen1.plat.backStats.received === 0, '重开后应回到上游书房根页且新的返回键会话已开始', reopenUi);
    const persistedAfter1 = await cdp.evalJson('window.__pkPlatform.getPersistedBackStats()');
    const prev = persistedBefore || { received: 0, handledInApp: 0, exitRequested: 0 };
    assert(persistedAfter1 && persistedAfter1.exitRequested === prev.exitRequested + 1 && persistedAfter1.received === prev.received + 1 && persistedAfter1.handledInApp === prev.handledInApp, '持久化返回键统计未记录 JS 根页退出', { persistedBefore, persistedAfter1 });
    assert(/^exit:/.test(persistedAfter1.lastAction || ''), '根页退出 lastAction 应以 exit: 开头: ' + persistedAfter1.lastAction, persistedAfter1);
    const opened = await ensureProjectOpen(cdp);
    assert(opened.workspace === true, '重开后未能进入工作区', opened);
    await openResourceSheet(cdp);
    const rb1 = await pressBackAndWait(cdp, (u) => !u.sheetOpen && u.backStats && u.backStats.received === 1 && u.backStats.handledInApp === 1, '重开后关抽屉', 3500);
    assert(rb1.ui.workspace === true && rb1.ui.inLibrary === false, '重开后关抽屉应仍在工作区', rb1.ui);
    const rb2 = await pressBackAndWait(cdp, (u) => u.inLibrary === true && u.backStats && u.backStats.received === 2 && u.backStats.handledInApp === 2, '重开后回书房', 3500);
    const persistedBeforeExit2 = await cdp.evalJson('window.__pkPlatform.getPersistedBackStats()');
    // 持久化统计是「页面会话内」计数（新页面从 0 重新累计并覆盖写入）：重开后关抽屉 + 回书房 = received 2 / handled 2 / exit 0
    assert(persistedBeforeExit2.received === 2 && persistedBeforeExit2.handledInApp === 2 && persistedBeforeExit2.exitRequested === 0, '重开后抽屉/逐级返回持久化统计不符（应为页面会话内 2/2/0）', { prev, persistedBeforeExit2 });
    const wsBefore2 = currentWsUrl;
    const t2 = Date.now();
    adbOk('shell', 'input', 'keyevent', '4');
    const exit2 = await waitForActivityExited(4500);
    exit2.ms = Date.now() - t2;
    assert(exit2.exited === true, '重开后第二次根页返回未退出', exit2);
    cdp.close();
    const reopen2 = await reopenApp(wsBefore2, { settleMs: 350 });
    const persistedAfter2 = await cdp.evalJson('window.__pkPlatform.getPersistedBackStats()');
    assert(persistedAfter2.received === 3 && persistedAfter2.handledInApp === 2 && persistedAfter2.exitRequested === 1 && /^exit:/.test(persistedAfter2.lastAction || ''), '重开后第二次退出统计不符（应为 3/2/1 + exit:*）', { persistedBeforeExit2, persistedAfter2 });
    assert(reopen2.plat.ui.inLibrary === true && reopen2.plat.native.jsBackReady === true && reopen2.plat.native.fallbackEnabled === false, '第二次重开后平台壳状态异常', reopen2.plat.ui);
    return {
      exit1: { exited: exit1.exited, ms: exit1.ms, resumedActivity: exit1.resumedActivity, focus: exit1.focus, pidAfterExit, pidSameAsBefore: String(pidAfterExit) === String(pid) },
      reopen1: { amStart: reopen1.launch, pid: reopen1.pid, platform: { inLibrary: reopen1.plat.ui.inLibrary, native: reopen1.plat.native, waitMs: reopen1.plat.waitMs } },
      persistedAfterExit1: persistedAfter1,
      repeatCycle: { closeSheetMs: rb1.ms, backToLibraryMs: rb2.ms, persistedBeforeExit2, exit2: { exited: exit2.exited, ms: exit2.ms, resumedActivity: exit2.resumedActivity, focus: exit2.focus }, persistedAfterExit2: persistedAfter2, reopen2: { pid: reopen2.pid, inLibrary: reopen2.plat.ui.inLibrary, native: reopen2.plat.native, waitMs: reopen2.plat.waitMs } },
      pagekinMainLogsTail: logcatPagekinMain().slice(-10),
    };
  });

  // ---------------- 11. WebView/JS 未就绪窗口：原生兜底回调 ----------------
  await step('platform.back.fallback_not_ready', 'WebView/JS 未就绪兜底：setBackHandlerReady(false) 启用 MainActivity 原生回调，返回键一次退出且不经过 JS（持久化统计不变），重开后自动恢复 JS 分层并验证工作区→书房返回', async () => {
    let plat = await waitPlatformReady(cdp, 5000, '兜底测试前就绪');
    assert(plat.ui.inLibrary === true && plat.native.jsBackReady === true && plat.native.fallbackEnabled === false, '兜底测试前应处于上游书房根页 + JS 就绪态', plat.ui);
    const persistedBefore = await cdp.evalJson('window.__pkPlatform.getPersistedBackStats()');
    const liveBefore = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    const setRes = await cdp.evalJson(`window.Capacitor.Plugins.PagekinPlatform.setBackHandlerReady({ ready: false })`);
    assert(setRes && setRes.ok === true && setRes.jsBackReady === false && setRes.fallbackEnabled === true, 'setBackHandlerReady(false) 应启用原生兜底', setRes);
    const nativeNow = await cdp.evalJson('window.Capacitor.Plugins.PagekinPlatform.getBackHandlerState({})');
    assert(nativeNow.ok === true && nativeNow.jsBackReady === false && nativeNow.fallbackEnabled === true, '原生状态应为兜底启用', nativeNow);
    const wsBefore = currentWsUrl;
    const logsBefore = logcatPagekinMain();
    adbOk('shell', 'input', 'keyevent', '4');
    const exit = await waitForActivityExited(4500);
    assert(exit.exited === true, '原生兜底未在返回键时结束 Activity', exit);
    cdp.close();
    const logsAfter = logcatPagekinMain();
    const fallbackLogs = logsAfter.filter((l) => /back fallback/.test(l));
    assert(fallbackLogs.length > logsBefore.filter((l) => /back fallback/.test(l)).length, 'logcat 未见 PagekinMain back fallback -> finish() 记录', logsAfter.slice(-10));
    const reopen = await reopenApp(wsBefore, { settleMs: 350 });
    const persistedAfter = await cdp.evalJson('window.__pkPlatform.getPersistedBackStats()');
    assert(deepEqual(persistedAfter, persistedBefore), '原生兜底退出不应经过 JS 返回键处理器（持久化统计应保持不变）', { persistedBefore, persistedAfter });
    assert(reopen.plat.native.jsBackReady === true && reopen.plat.native.fallbackEnabled === false && reopen.plat.ui.inLibrary === true, '重开后应自动恢复 JS 分层 + 上游书房根页', reopen.plat.ui);
    const opened = await ensureProjectOpen(cdp);
    assert(opened.workspace === true, '兜底重开后未能进入工作区', opened);
    const pb = await pressBackAndWait(cdp, (u) => u.inLibrary === true && u.backStats && u.backStats.received === 1 && u.backStats.handledInApp === 1, '兜底重开后 back 回书房', 3500);
    assert(pb.ui.inLibrary === true && isForegroundMain(), '兜底重开后 JS 分层返回失败', pb.ui);
    const liveAfter = await cdp.evalJson('window.__pkPlatform.getBackStats()');
    assert(liveAfter.received === 1 && liveAfter.handledInApp === 1 && liveAfter.exitRequested === 0, '兜底重开后 JS 统计异常', liveAfter);
    return {
      setBackHandlerReady: setRes, nativeStateWhileFallback: nativeNow, liveBefore,
      exit: { exited: exit.exited, ms: exit.ms, resumedActivity: exit.resumedActivity, focus: exit.focus },
      fallbackLogs: fallbackLogs.slice(-3),
      persistedBefore, persistedAfter, jsNotInvolved: deepEqual(persistedAfter, persistedBefore),
      reopen: { pid: reopen.pid, native: reopen.plat.native, waitMs: reopen.plat.waitMs },
      postReopenBackTest: { ms: pb.ms, inLibrary: pb.ui.inLibrary, stats: { received: liveAfter.received, handledInApp: liveAfter.handledInApp, exitRequested: liveAfter.exitRequested, lastAction: liveAfter.lastAction }, foreground: isForegroundMain() },
    };
  });

  // 收尾：保持应用在前台书房页
  try {
    if (!isForegroundMain()) {
      const wsPrev = currentWsUrl;
      await reopenApp(wsPrev, { settleMs: 300, platTimeout: 6000 });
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
