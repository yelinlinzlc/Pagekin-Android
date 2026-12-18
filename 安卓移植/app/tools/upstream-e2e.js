'use strict';

/*
 * P1-10 设备端验收：上游真实 React 渲染层（src/ Vite dist）装进 app/www，与真实 Node 宿主（328 通道）在 MEmu 端到端串跑。
 *
 * 设备：仅 `-s 127.0.0.1:21503`（MEmu Android 9 / x86_64 / WebView Chrome 104 / 480×830）。
 * 流程：清 app 测试数据 → 冷启动 → 断言上游移动壳渲染（data-mobile/topbar/bottomnav/字体/桥接 328 通道/零异常）
 *       → 设置 9 个子页全走查（含外观深浅色切换）→ 书房空态 → 新建作品对话框（预置目录选择 → project:create）
 *       → 设定/架构四节页签/蓝图新建并保存第 1 章/正文第 1 章 → 作品资料抽屉 + 回收站 → 运行侧页
 *       → force-stop 重启后书架仍有作品、可重新打开 → 汇总页面异常/控制台/未知通道/404。
 *
 * 运行：node tools/upstream-e2e.js
 * 输出：build-output/upstream-e2e-results.json + build-output/upstream-e2e-*.png
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build-output');
const OUT_FILE = process.env.PK_RESULTS_FILE ? path.resolve(process.env.PK_RESULTS_FILE) : path.join(OUT_DIR, 'upstream-e2e-results.json');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const SERIAL = '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const CDP_PORT = Number(process.env.CDP_PORT || 9229);
const PROJECTS_DIR = '/data/data/com.pagekin.shutong/files/projects';
const EXPECTED = { total: 328, upstream: 305, test: 23 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

function adb(...args) {
  try {
    const out = execFileSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', timeout: 60000, windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, out: String(out || '').trim() };
  } catch (e) {
    return { ok: false, out: String((e.stdout || '') + (e.stderr || '')).trim() };
  }
}
function adbOk(...args) {
  const r = adb(...args);
  if (!r.ok) throw new Error('adb ' + args.join(' ') + ' failed: ' + r.out.slice(0, 400));
  return r.out;
}
function getPid() {
  const m = adb('shell', 'pidof', PKG).out.match(/\d+/);
  return m ? m[0] : '';
}
function httpGetJson(url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('bad json: ' + data.slice(0, 200))); } });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('http timeout')));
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
    } catch (e) { lastErr = e; }
    await sleep(intervalMs || 200);
  }
  throw new Error('waitFor timeout (' + timeoutMs + 'ms): ' + label + (lastErr ? ' / ' + lastErr.message : ''));
}
function amStartW() {
  const r = adb('shell', 'am', 'start', '-W', '-n', ACTIVITY);
  const text = r.out;
  const num = (key) => { const m = text.match(new RegExp(key + ':\\s*(\\d+)')); return m ? Number(m[1]) : null; };
  return { ok: r.ok, statusOk: /Status:\s*ok/.test(text), thisTimeMs: num('ThisTime'), totalTimeMs: num('TotalTime'), waitTimeMs: num('WaitTime'), raw: text.slice(0, 300) };
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 0;
    this.pending = new Map();
    this.events = [];
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('CDP ws connect timeout')), 8000);
      this.ws.onopen = () => { clearTimeout(t); resolve(); };
      this.ws.onerror = () => { clearTimeout(t); reject(new Error('CDP ws connect error')); };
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
        if (this.events.length > 6000) this.events.shift();
      }
    };
  }
  send(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error('CDP not connected'));
      const id = ++this.nextId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression, opts = {}) {
    const r = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: opts.awaitPromise !== false, userGesture: opts.userGesture === true,
    }, opts.timeoutMs || 40000);
    if (r.error) throw new Error('CDP error: ' + JSON.stringify(r.error).slice(0, 300));
    if (r.result && r.result.exceptionDetails) {
      const d = r.result.exceptionDetails;
      const desc = (d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception';
      throw new Error('JS exception: ' + String(desc).slice(0, 1200));
    }
    const res = r.result && r.result.result;
    if (!res || res.type === 'undefined') return undefined;
    return res.value;
  }
  async evalJson(expression, opts = {}) {
    const wrapped = '(async () => { try { const __v = await (async () => { return (' + expression + '); })(); return JSON.stringify({ ok: true, value: __v === undefined ? null : __v }); } catch (e) { return JSON.stringify({ ok: false, error: { message: (e && e.message) || String(e), name: (e && e.name) || "Error", code: (e && e.code !== undefined) ? e.code : null } }); } })()';
    const s = await this.evaluate(wrapped, opts);
    let parsed;
    try { parsed = JSON.parse(s); } catch (e) { throw new Error('evalJson parse failed: ' + String(s).slice(0, 300)); }
    if (!parsed.ok) {
      const err = new Error(parsed.error.message);
      err.remote = parsed.error;
      throw err;
    }
    return parsed.value;
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' }, 15000);
    if (!r || !r.result || !r.result.data) throw new Error('captureScreenshot failed: ' + JSON.stringify(r && r.error || {}).slice(0, 200));
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const local = path.join(OUT_DIR, name + '.png');
    fs.writeFileSync(local, Buffer.from(r.result.data, 'base64'));
    return { file: name + '.png', bytes: fs.statSync(local).size };
  }
  close() { try { if (this.ws) this.ws.close(); } catch (_) {} }
}

// ---------------------------------------------------------------------------
// 结果 & 步骤
// ---------------------------------------------------------------------------
const results = {
  meta: { startedAt: nowIso(), finishedAt: null, device: SERIAL, package: PKG, cdpPort: CDP_PORT, project: null, expectedChannels: EXPECTED },
  environment: { coldStart: null, relaunch: null, fonts: null },
  tests: [],
  summary: null,
};
function save() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(results, null, 2) + '\n', 'utf8');
}
function assert(cond, message, details) {
  if (!cond) {
    const e = new Error(message);
    if (details !== undefined) e.details = details;
    throw e;
  }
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
// 错误归集
// ---------------------------------------------------------------------------
function collectFrom(cdp, fromIndex) {
  const out = { exceptions: [], consoleErrors: [], warnings: [], logErrors: [], netFailures: [], httpErrors: [] };
  const reqUrls = new Map();
  for (let i = fromIndex; i < cdp.events.length; i++) {
    const e = cdp.events[i];
    if (e.method === 'Network.requestWillBeSent') {
      const p = e.params || {};
      reqUrls.set(p.requestId, String((p.request && p.request.url) || '').slice(0, 300));
      continue;
    }
    if (e.method === 'Runtime.exceptionThrown') {
      const d = (e.params && e.params.exceptionDetails) || {};
      out.exceptions.push({ text: d.text || null, url: d.url || null, desc: String((d.exception && (d.exception.description || d.exception.value)) || '').slice(0, 800) });
    } else if (e.method === 'Runtime.consoleAPICalled') {
      const p = e.params || {};
      const txt = (p.args || []).map((a) => (a.value !== undefined ? String(a.value) : (a.description || a.className || a.type))).join(' ').slice(0, 700);
      if (p.type === 'error') out.consoleErrors.push({ text: txt, at: e.at });
      else if (p.type === 'warning') out.warnings.push({ text: txt, at: e.at });
    } else if (e.method === 'Log.entryAdded') {
      const en = (e.params && e.params.entry) || {};
      if (en.level === 'error') out.logErrors.push({ source: en.source, text: String(en.text || '').slice(0, 400), url: en.url || null });
    } else if (e.method === 'Network.loadingFailed') {
      const p = e.params || {};
      if (!p.canceled) out.netFailures.push({ url: reqUrls.get(p.requestId) || null, type: p.type, errorText: p.errorText, blockedReason: p.blockedReason || null });
    } else if (e.method === 'Network.responseReceived') {
      const p = e.params || {};
      const r = p.response || {};
      if (typeof r.status === 'number' && r.status >= 400) out.httpErrors.push({ url: String(r.url || '').slice(0, 300), status: r.status, type: p.type });
    }
  }
  const dedupe = (arr, keyFn) => { const seen = new Set(); return arr.filter((x) => { const k = keyFn(x); if (seen.has(k)) return false; seen.add(k); return true; }); };
  out.exceptions = dedupe(out.exceptions, (x) => (x.text || '') + '|' + (x.desc || '').slice(0, 160));
  out.consoleErrors = dedupe(out.consoleErrors, (x) => x.text);
  out.warnings = dedupe(out.warnings, (x) => x.text);
  out.logErrors = dedupe(out.logErrors, (x) => x.text);
  out.netFailures = dedupe(out.netFailures, (x) => (x.url || '') + '|' + x.errorText);
  out.httpErrors = dedupe(out.httpErrors, (x) => x.url + '|' + x.status);
  return out;
}
function unknownChannelsIn(warnings) {
  const set = new Set();
  for (const w of warnings) {
    for (const m of String(w.text || '').matchAll(/未知通道:\s*([a-z0-9-]+(?::[a-z0-9-]+)+)/gi)) set.add(m[1]);
  }
  return [...set];
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
let cdp = null;
let pid = '';
let activeFrom = 0; // index in cdp.events where "current step" errors begin
function stepErrorsFrom(cdpRef, mark) { return collectFrom(cdpRef, mark); }

async function attachCdp(newPid, timeoutMs = 25000) {
  adbOk('forward', 'tcp:' + CDP_PORT, 'localabstract:webview_devtools_remote_' + newPid);
  const target = await waitFor(async () => {
    const list = await httpGetJson('http://127.0.0.1:' + CDP_PORT + '/json');
    return Array.isArray(list) ? list.find((t) => t.type === 'page' && /localhost/.test(t.url || '')) : null;
  }, timeoutMs, 200, 'WebView CDP target pid=' + newPid);
  const c = new Cdp(target.webSocketDebuggerUrl);
  await c.connect();
  await c.send('Runtime.enable');
  await c.send('Log.enable');
  await c.send('Network.enable');
  await c.send('Page.enable');
  return c;
}

async function waitUpstreamShell(c, timeoutMs = 25000) {
  return await waitFor(async () => {
    const s = await c.evalJson(`(() => {
      const shell = document.querySelector('.stage-shell');
      const root = document.getElementById('root');
      if (!shell || !root || root.children.length === 0) return null;
      const txt = (document.body.innerText || '');
      if (txt.length < 30) return null;
      return {
        href: location.href, title: document.title, lang: document.documentElement.lang,
        viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
        mobile: shell.getAttribute('data-mobile'), library: shell.getAttribute('data-library'),
        topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' '),
        bottomNav: (document.querySelector('.pk-m-bottomnav')?.innerText || '').replace(/\\s+/g, ' '),
        bodyLen: txt.length,
        bridgeReady: !!(window.__pkBridge && window.__pkBridge.isReady()),
        channels: window.__pkBridge && window.__pkBridge.getNodeInfo() ? window.__pkBridge.getNodeInfo().channels : null,
        api: window.aiNovelAPI ? ['invoke','on','once','send','setZoomLevel','setZoomFactor','getZoomLevel'].filter(k => typeof window.aiNovelAPI[k] === 'function') : null,
        hasUpdateShim: typeof window.pkUpdate === 'object',
      };
    })()`);
    return s && s.bridgeReady && s.mobile === 'true' && s.bodyLen > 30 ? s : null;
  }, timeoutMs, 250, 'upstream React mobile shell');
}

async function newLibraryUi(c, timeoutMs = 25000) {
  await waitUpstreamShell(c, timeoutMs);
  await waitFor(async () => await c.evalJson(`document.body.innerText.includes('书架还是空的') || document.body.innerText.includes('写哪一部')`), 15000, 250, 'library view');
}

async function resetButton(tag) {
  // small helper to evaluate an expression file-free (kept simple: all expressions inline below)
  return tag;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const nonce = Date.now().toString(36).slice(-5);
  const projectName = '端到端验收-' + nonce;
  results.meta.project = { name: projectName, nonce };
  save();

  // ---------------- 0. clean app test data + prepare projects dir ----------------
  adb('shell', 'am', 'force-stop', PKG);
  await sleep(600);
  adb('shell', 'pm', 'clear', PKG);
  await sleep(400);
  adbOk('shell', 'run-as', PKG, 'mkdir', '-p', 'files/projects');
  adb('logcat', '-c');

  // ---------------- 1. cold start + upstream UI ----------------
  await step('boot.upstream_ui', '冷启动：真实上游 React 应用渲染移动书房（data-mobile=true / topbar / bottomnav / 字体 / 桥接 328 通道 / 无异常）', async () => {
    const t0 = Date.now();
    const launch = amStartW();
    assert(launch.ok && launch.statusOk, 'am start -W 失败: ' + launch.raw, launch);
    pid = await waitFor(() => getPid() || null, 12000, 100, 'app pid');
    cdp = await attachCdp(pid);
    await newLibraryUi(cdp, 25000);
    const readyMs = Date.now() - t0;
    activeFrom = 0;
    const ui = await cdp.evalJson(`(async () => {
      try { await document.fonts.ready; } catch (_) {}
      const shell = document.querySelector('.stage-shell');
      const faces = {};
      for (const fam of ['PK Mobile Serif', 'PK Mobile Sans', 'Noto Serif SC', 'Noto Sans SC', 'LXGW WenKai', 'Inter']) {
        try { faces[fam] = document.fonts.check('16px "' + fam + '"'); } catch (_) { faces[fam] = null; }
      }
      const loaded = [];
      try { document.fonts.forEach((f) => { if (f.status === 'loaded') loaded.push(f.family); }); } catch (_) {}
      const badPerf = (performance.getEntriesByType('resource') || []).filter((r) => r.initiatorType === 'css' || /fonts/.test(r.name)).map((r) => ({ name: r.name.replace(/^https?:\\/\\/[^/]+/, ''), size: r.decodedBodySize || 0, transfer: r.transferSize || 0 }));
      const runtimeInfo = await window.aiNovelAPI.invoke('host:runtime-info');
      return {
        title: document.title, lang: document.documentElement.lang, href: location.href,
        viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
        shellAttrs: Array.from(shell.attributes).map(a => a.name + '=' + a.value).join(' '),
        mobile: shell.getAttribute('data-mobile'), library: shell.getAttribute('data-library'),
        topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' '),
        bottomNav: (document.querySelector('.pk-m-bottomnav')?.innerText || '').replace(/\\s+/g, ' '),
        mobileClassCount: document.querySelectorAll('[class*="pk-m-"]').length,
        bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 700),
        fontStatus: document.fonts.status, fontCount: document.fonts.size, fontFaces: faces, loadedFamilies: [...new Set(loaded)],
        fontResources: badPerf,
        bridge: window.__pkBridge.info(),
        runtimeChannels: runtimeInfo.channels,
        apiMethods: window.aiNovelAPI ? ['invoke','on','once','send','setZoomLevel','setZoomFactor','getZoomLevel'].filter(k => typeof window.aiNovelAPI[k] === 'function') : null,
        hasPrototypePK: typeof window.PK !== 'undefined',
        scripts: Array.from(document.scripts).map(s => s.getAttribute('src')).filter(Boolean),
      };
    })()`);
    results.environment.coldStart = { pid, launch, readyMs, ui: { title: ui.title, viewport: ui.viewport, shellAttrs: ui.shellAttrs, channels: { total: ui.runtimeChannels.total, upstream: ui.runtimeChannels.upstream, test: ui.runtimeChannels.test }, bridgeNodeChannels: ui.bridge.node.channels } };
    results.environment.fonts = { fontStatus: ui.fontStatus, fontCount: ui.fontCount, fontFaces: ui.fontFaces, loadedFamilies: ui.loadedFamilies, fontResources: ui.fontResources };
    assert(ui.title === '书童 Pagekin' && ui.lang === 'zh-CN', '页面标题/语言不符', { title: ui.title, lang: ui.lang });
    assert(ui.viewport.w === 480 && ui.viewport.h === 830, '视口不是 480×830', ui.viewport);
    assert(/data-mobile=true/.test(ui.shellAttrs) && /data-library=true/.test(ui.shellAttrs), '移动壳/书房标记未生效', ui.shellAttrs);
    assert(ui.topbar.includes('书童') && ui.topbar.includes('书房'), '移动顶栏文案不符', ui.topbar);
    assert(ui.bottomNav.replace(/\s+/g, '') === '书房运行设置', '底部导航不符', ui.bottomNav);
    assert(ui.bodyText.includes('书架还是空的') && ui.bodyText.includes('新建作品'), '空书房内容未渲染', ui.bodyText);
    assert(ui.mobileClassCount >= 15, '移动组件类数量不足: ' + ui.mobileClassCount);
    assert(JSON.stringify(ui.apiMethods) === JSON.stringify(['invoke', 'on', 'once', 'send', 'setZoomLevel', 'setZoomFactor', 'getZoomLevel']), 'window.aiNovelAPI 方法不齐', ui.apiMethods);
    assert(ui.bridge.ready === true && ui.bridge.version === '0.1.0' && ui.bridge.protocol === 1, '桥接未就绪', { ready: ui.bridge.ready, version: ui.bridge.version });
    assert(ui.bridge.node.host === 'pagekin-host-entry' && ui.bridge.node.platform === 'android', '宿主身份不符', ui.bridge.node);
    assert(ui.bridge.node.channels === EXPECTED.total, '__pkBridge.info().node.channels 应为 ' + EXPECTED.total + '，实际 ' + ui.bridge.node.channels, ui.bridge.node.channels);
    assert(ui.runtimeChannels.total === EXPECTED.total && ui.runtimeChannels.upstream === EXPECTED.upstream && ui.runtimeChannels.test === EXPECTED.test, '通道数不符', { total: ui.runtimeChannels.total, upstream: ui.runtimeChannels.upstream, test: ui.runtimeChannels.test });
    assert(ui.runtimeChannels.upstreamChannels.length === EXPECTED.upstream && ui.runtimeChannels.upstreamChannels.includes('chapter:trash-list') && ui.runtimeChannels.upstreamChannels.includes('finalization:commit') && ui.runtimeChannels.upstreamChannels.includes('usage-stats:read') && ui.runtimeChannels.upstreamChannels.includes('user-survey:open'), 'P1-10 新注册通道缺失', ui.runtimeChannels.upstreamChannels.filter((c) => ['chapter:trash-list', 'finalization:commit', 'usage-stats:read', 'user-survey:open'].includes(c)));
    assert(ui.apiMethods.length === 7 && ui.hasPrototypePK === false, '仍是原型 UI（window.PK 存在）');
    assert(ui.fontStatus === 'loaded' && ui.fontFaces['PK Mobile Serif'] === true && ui.fontFaces['PK Mobile Sans'] === true, 'PK Mobile 子集字体未加载', ui.fontFaces);
    assert(ui.fontFaces['Noto Serif SC'] === false && ui.fontFaces['Noto Sans SC'] === false, '预期全量 TTF 未部署（应回退）', ui.fontFaces);
    assert(ui.scripts[0] === './compat/upstream-back.js' && ui.scripts[1] === './bridge-shim.js' && ui.scripts.includes('./update-shim.js') && ui.scripts.includes('./compat/webview104.js'), '脚本顺序应为 compat/upstream-back → bridge-shim → update-shim → compat/webview104 → module', ui.scripts);
    const errs = collectFrom(cdp, 0);
    assert(errs.exceptions.length === 0, '启动出现页面异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, '启动出现 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    const bad404 = errs.httpErrors.filter((h) => !/\/fonts\/[^/]+\.(ttf|woff2?)$/.test(h.url) && !/\/favicon\.ico$/.test(h.url));
    assert(bad404.length === 0, '启动出现非预期 404: ' + JSON.stringify(bad404), errs.httpErrors);
    assert(errs.netFailures.length === 0, '启动出现网络失败: ' + JSON.stringify(errs.netFailures.slice(0, 3)), errs.netFailures);
    const shot = await cdp.shot('upstream-e2e-boot-library');
    return { readyMs, launch: { thisTimeMs: launch.thisTimeMs, totalTimeMs: launch.totalTimeMs }, ui: { title: ui.title, viewport: ui.viewport, shellAttrs: ui.shellAttrs, topbar: ui.topbar, bottomNav: ui.bottomNav, mobileClassCount: ui.mobileClassCount, bodyText: ui.bodyText, fontFaces: ui.fontFaces, loadedFamilies: ui.loadedFamilies, channels: { total: ui.runtimeChannels.total, upstream: ui.runtimeChannels.upstream, test: ui.runtimeChannels.test } }, errors: { exceptions: errs.exceptions.length, consoleErrors: errs.consoleErrors.length, warnings: errs.warnings.length, http404: errs.httpErrors, netFailures: errs.netFailures.length }, shot };
  });

  // ---------------- 2. settings all sections ----------------
  await step('nav.settings_sections', '底部导航「设置」→ 10 个设置子页全部可达（AI 模型/检索模型/外观/分工模型/网络代理/提示词模板/写作 Skills/项目备份/关于与更新/数据与存储）', async () => {
    const mark = cdp.events.length;
    const res = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const nav = document.querySelector('.pk-m-bottomnav');
      const setBtn = Array.from(nav ? nav.querySelectorAll('button') : []).find(b => (b.innerText || '').includes('设置'));
      if (!setBtn) return { error: 'no settings nav button' };
      setBtn.click();
      await sleep(1400);
      const sel = document.querySelector('select.stage-set-pages');
      const options = sel ? Array.from(sel.options).map(o => o.value) : [];
      const expected = {
        appearance: ['改动立即生效', '主题'],
        embedding: ['检索模型', '还没有配置检索模型'],
        'stage-models': ['分工模型', '还没有 AI 模型'],
        proxy: ['网络代理', '启用代理'],
        prompts: ['提示词模板', '创作资料角色提取'],
        skills: ['写作 Skills', '导入写作 Skill'],
        backup: ['项目备份', '把作品打包存到本机'],
        about: ['关于与更新', '版本'],
        llm: ['AI 模型', '添加模型'],
        storage: ['数据与存储', '清理缓存'],
      };
      const out = [];
      for (const value of ['appearance', 'embedding', 'stage-models', 'proxy', 'prompts', 'skills', 'backup', 'about', 'llm', 'storage']) {
        const selNow = document.querySelector('select.stage-set-pages');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(selNow, value);
        selNow.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(950);
        const txt = (document.body.innerText || '').replace(/\\s+/g, ' ');
        const topbar = (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' ');
        const markers = expected[value] || [];
        out.push({ value, topbar, bodyLen: txt.length, markersOk: markers.every(m => txt.includes(m)), missing: markers.filter(m => !txt.includes(m)), sample: txt.slice(0, 140) });
      }
      // leave on appearance for theme step + screenshot
      const selEnd = document.querySelector('select.stage-set-pages');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(selEnd, 'appearance');
      selEnd.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(900);
      return { options, sections: out, topbarAfter: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' '), bottomNavActive: (document.querySelector('.pk-m-bottomnav [aria-current="page"], .pk-m-bottomnav .pk-m-nav-item[data-active]')?.innerText || '') };
    })()`, { timeoutMs: 60000 });
    assert(!res.error, '未找到设置入口: ' + res.error, res);
    assert(res.options.length === 10, '设置子页选项数应为 10，实际 ' + res.options.length, res.options);
    for (const s of res.sections) {
      assert(s.markersOk, '设置子页 ' + s.value + ' 内容缺失: ' + JSON.stringify(s.missing) + ' sample=' + s.sample, s);
      assert(s.topbar.startsWith('设置'), '设置子页 ' + s.value + ' 顶栏不符: ' + s.topbar, s);
    }
    const errs = collectFrom(cdp, mark);
    const unknown = unknownChannelsIn(errs.warnings);
    // cloud-backup:view is not registered (WebDAV cloud backup is desktop/cloud-only, panel degrades to 尚未配置 warning)
    const unexpectedUnknown = unknown.filter((c) => c !== 'cloud-backup:view');
    assert(errs.exceptions.length === 0, '设置页出现异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, '设置页出现 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    assert(unexpectedUnknown.length === 0, '设置页出现未登记的未知通道: ' + unexpectedUnknown.join(','), unknown);
    const shot = await cdp.shot('upstream-e2e-settings-appearance');
    return { sections: res.sections, toleratedUnknownChannels: unknown, warnings: errs.warnings.map((w) => w.text.slice(0, 200)), shot };
  });

  // ---------------- 3. dark / light theme toggle in 外观 ----------------
  await step('settings.appearance_dark_light', '外观页切换深色/浅色主题：.paper-ink[data-theme] 与 localStorage 外观档案即时更新并可切回', async () => {
    const r = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const current = () => (document.querySelector('.paper-ink')?.getAttribute('data-theme') || '');
      const darkBtn = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').includes('深色'));
      const lightBtn = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').includes('浅色'));
      if (!darkBtn || !lightBtn) return { error: 'theme buttons missing' };
      const before = current();
      darkBtn.click();
      await sleep(900);
      const afterDark = current();
      const stored = (() => { try { return localStorage.getItem('ai-novel-writer-appearance-v3'); } catch (_) { return null; } })();
      return { before, afterDark, stored, hasLight: !!lightBtn };
    })()`);
    assert(!r.error, '主题按钮缺失', r);
    assert(r.before === 'light' && r.afterDark === 'dark', '深色主题未生效', r);
    assert(r.stored && JSON.parse(r.stored).colorTheme === 'dark', '外观档案未写入 dark', r.stored);
    const darkShot = await cdp.shot('upstream-e2e-appearance-dark');
    const back = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const lightBtn = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').includes('浅色'));
      if (lightBtn) lightBtn.click();
      await sleep(900);
      return { theme: document.querySelector('.paper-ink')?.getAttribute('data-theme'), stored: (() => { try { return localStorage.getItem('ai-novel-writer-appearance-v3'); } catch (_) { return null; } })() };
    })()`);
    assert(back.theme === 'light' && back.stored && JSON.parse(back.stored).colorTheme === 'light', '切回浅色失败', back);
    return { before: r.before, afterDark: r.afterDark, backLight: back.theme, storedRevision: JSON.parse(back.stored).revision, darkShot };
  });

  // ---------------- 4. back to library empty state ----------------
  await step('library.empty_state', '底部导航「书房」→ 空书房页（书架还是空的 / 新建作品 / 导入拆书 / 从备份恢复 / 打开作品 / AI 模型未配置提示）', async () => {
    const r = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const nav = document.querySelector('.pk-m-bottomnav');
      const lib = Array.from(nav ? nav.querySelectorAll('button') : []).find(b => (b.innerText || '').includes('书房'));
      if (!lib) return { error: 'no library nav' };
      lib.click();
      await sleep(1300);
      const txt = (document.body.innerText || '').replace(/\\s+/g, ' ');
      const shell = document.querySelector('.stage-shell');
      return { topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' '), bodyText: txt.slice(0, 700), library: shell.getAttribute('data-library'), mobile: shell.getAttribute('data-mobile') };
    })()`);
    assert(!r.error, '未找到书房导航', r);
    assert(r.library === 'true' && r.mobile === 'true', '书房壳标记异常', r);
    assert(r.topbar.includes('书童') && r.topbar.includes('书房'), '书房顶栏不符', r.topbar);
    for (const m of ['书架还是空的', '新建作品', '导入拆书', '从备份恢复', '打开作品', '还没有配置 AI 模型']) assert(r.bodyText.includes(m), '空书房缺少文案: ' + m, r.bodyText);
    return r;
  });

  // ---------------- 5. create project through real dialog ----------------
  await step('project.create_via_dialog', '新建作品真实流程：对话框 → 预置 pickDirectory 选择项目目录 → 填作品名 → 创建作品 → 进入移动「设定」工作区', async () => {
    const mark = cdp.events.length;
    const t0 = Date.now();
    const r = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const newBtn = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').trim() === '新建作品');
      if (!newBtn) return { error: 'no 新建作品 button' };
      newBtn.click();
      await sleep(800);
      const dialog = document.querySelector('[role="dialog"]') || document.querySelector('.pi-dialog');
      if (!dialog) return { error: 'dialog did not open' };
      const dialogText = (dialog.innerText || '').replace(/\\s+/g, ' ').slice(0, 400);
      const queued = await window.aiNovelAPI.invoke('host:dialog-queue', { kind: 'pickDirectory', value: { canceled: false, filePaths: [${JSON.stringify(PROJECTS_DIR)}] } });
      const chooseBtn = Array.from(dialog.querySelectorAll('button')).find(b => (b.innerText || '').includes('选择'));
      if (!chooseBtn) return { error: 'no choose button', dialogText, queued };
      chooseBtn.click();
      await sleep(900);
      const inputs = () => Array.from(document.querySelectorAll('[role="dialog"] input, .pi-dialog input'));
      const pathValue = inputs()[1] ? inputs()[1].value : null;
      const nameInput = inputs()[0];
      if (!nameInput) return { error: 'no name input', pathValue };
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(nameInput, ${JSON.stringify(projectName)});
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(400);
      const createBtn = Array.from((document.querySelector('[role="dialog"]') || document.querySelector('.pi-dialog') || document).querySelectorAll('button')).find(b => (b.innerText || '').includes('创建作品'));
      const disabled = createBtn ? createBtn.disabled : null;
      if (createBtn && !createBtn.disabled) createBtn.click();
      return { dialogText, queued, pathValue, createDisabled: disabled, clickedCreate: !!createBtn && !createBtn.disabled };
    })()`, { timeoutMs: 30000 });
    assert(!r.error, '新建作品对话框流程异常: ' + r.error, r);
    assert(r.dialogText.includes('新建作品') && r.dialogText.includes('作品名') && r.dialogText.includes('保存位置'), '新建作品对话框文案不符', r.dialogText);
    assert(r.pathValue === 'projects', '选择目录后路径栏应为 projects，实际 ' + r.pathValue, r);
    assert(r.clickedCreate === true, '创建作品按钮不可用', r);
    // wait for workspace (stage rail appears, topbar shows project name + 设定)
    const created = await waitFor(async () => await cdp.evalJson(`(() => {
      const shell = document.querySelector('.stage-shell');
      const rail = document.querySelector('.pk-m-rail');
      const topbar = (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' ');
      if (!shell || !rail || !topbar.includes(${JSON.stringify(projectName)}) || !topbar.includes('设定')) return null;
      return {
        topbar, library: shell.getAttribute('data-library'), mobile: shell.getAttribute('data-mobile'),
        railText: (rail.innerText || '').replace(/\\s+/g, ' '),
        railSteps: document.querySelectorAll('.pk-m-rail-step').length,
        bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 1200),
        activeClasses: Array.from(new Set(Array.from(document.querySelectorAll('[class*="pk-mt-"], [class*="pk-ms-"]')).map(e => String(e.className).split(' ')[0]))).slice(0, 20),
      };
    })()`), 20000, 300, 'workspace after project:create');
    const elapsedMs = Date.now() - t0;
    assert(created.mobile === 'true' && created.library === null, '工作区壳标记异常', created);
    assert(created.railSteps === 4 && /设定/.test(created.railText) && /架构/.test(created.railText) && /蓝图/.test(created.railText) && /正文/.test(created.railText), '阶段轨步骤不符', created.railText);
    for (const m of ['先定下这本书的设定', '类型', '篇幅', '目标读者', '核心大纲', '下一步：故事架构', '还差 3 项']) assert(created.bodyText.includes(m), '设定页缺少文案: ' + m, created.bodyText.slice(0, 400));
    const errs = collectFrom(cdp, mark);
    assert(errs.exceptions.length === 0, '新建作品/设定页出现异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, '新建作品/设定页出现 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(unknown.length === 0, '新建作品/设定页出现未知通道: ' + unknown.join(','), errs.warnings);
    const shot = await cdp.shot('upstream-e2e-setup');
    return { elapsedMs, dialog: { text: r.dialogText, pathValue: r.pathValue }, workspace: created, warnings: errs.warnings.map((w) => w.text.slice(0, 160)), shot };
  });

  // ---------------- 6. architecture tabs ----------------
  await step('workspace.architecture_tabs', '阶段轨「架构」→ 移动四节页签（故事前提/角色名单/世界观/情节大纲）全部可切换渲染', async () => {
    const mark = cdp.events.length;
    const r = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const step = Array.from(document.querySelectorAll('.pk-m-rail-step')).find(s => (s.innerText || '').includes('架构'));
      if (!step) return { error: 'no architecture rail step' };
      step.click();
      await sleep(1500);
      const tabs = Array.from(document.querySelectorAll('.pk-ma-arch-tab'));
      const tabTexts = tabs.map(t => (t.innerText || '').replace(/\\s+/g, ' ').trim());
      const out = [];
      for (const name of ['故事前提', '角色名单', '世界观', '情节大纲']) {
        const tab = Array.from(document.querySelectorAll('.pk-ma-arch-tab')).find(t => (t.innerText || '').includes(name));
        if (!tab) { out.push({ name, missing: true }); continue; }
        tab.click();
        await sleep(650);
        const txt = (document.body.innerText || '').replace(/\\s+/g, ' ');
        out.push({ name, selected: tab.getAttribute('aria-selected') || tab.getAttribute('data-active') || null, hasHeading: txt.includes(name), sample: txt.slice(0, 260) });
      }
      return { tabCount: tabs.length, tabTexts, out, topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' '), bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 700) };
    })()`);
    assert(!r.error, '未找到架构阶段', r);
    assert(r.tabCount === 4, '架构四节页签数量应为 4，实际 ' + r.tabCount, r.tabTexts);
    for (const t of r.out) assert(!t.missing && t.hasHeading, '架构页签点击后未见对应内容: ' + t.name, t);
    assert(r.topbar.includes('架构'), '架构页顶栏不符: ' + r.topbar, r.topbar);
    const errs = collectFrom(cdp, mark);
    assert(errs.exceptions.length === 0, '架构页出现异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, '架构页出现 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    const shot = await cdp.shot('upstream-e2e-architecture');
    return { tabTexts: r.tabTexts, tabs: r.out.map((t) => ({ name: t.name, selected: t.selected })), topbar: r.topbar, warnings: errs.warnings.map((w) => w.text.slice(0, 160)), shot };
  });

  // ---------------- 7. blueprint: create + save chapter 1 ----------------
  await step('workspace.blueprint_chapter', '阶段轨「蓝图」→ 更多蓝图操作 → 新建章节 → 第 1 章蓝图详情 → 保存此章（真实 db:blueprint-upsert + project 会话）', async () => {
    const mark = cdp.events.length;
    const r = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const step = Array.from(document.querySelectorAll('.pk-m-rail-step')).find(s => (s.innerText || '').includes('蓝图'));
      if (!step) return { error: 'no blueprint rail step' };
      step.click();
      await sleep(1500);
      const beforeText = (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 400);
      const more = document.querySelector('button[aria-label="更多蓝图操作"]');
      if (!more) return { error: 'no blueprint more button', beforeText };
      more.click();
      await sleep(600);
      const item = Array.from(document.querySelectorAll('[role="menuitem"]')).find(b => (b.innerText || '').includes('新建章节'));
      if (!item) return { error: 'no 新建章节 menuitem', beforeText };
      item.click();
      await sleep(1800);
      const afterNew = (document.body.innerText || '').replace(/\\s+/g, ' ');
      const saveBtn = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').trim() === '保存此章');
      if (!saveBtn) return { error: 'no 保存此章 button', afterNew: afterNew.slice(0, 500) };
      saveBtn.click();
      await sleep(1600);
      const afterSave = (document.body.innerText || '').replace(/\\s+/g, ' ');
      return {
        beforeText, afterNew: afterNew.slice(0, 600), afterSave: afterSave.slice(0, 700),
        railText: (document.querySelector('.pk-m-rail')?.innerText || '').replace(/\\s+/g, ' '),
        topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' '),
        hasSavedMarker: /已保存/.test(afterSave), hasBlueprintMarker: afterNew.includes('第 1 章 · 章节蓝图'),
      };
    })()`);
    assert(!r.error, '蓝图新建章节流程异常: ' + r.error, r);
    assert(r.beforeText.includes('逐章规划') && r.beforeText.includes('还没有章节蓝图'), '蓝图空态文案不符', r.beforeText);
    assert(r.hasBlueprintMarker === true, '新建章节后未进入第 1 章蓝图详情', r.afterNew);
    assert(r.hasSavedMarker === true || /1\/100/.test(r.railText), '保存此章后未见已保存/进度更新', { afterSave: r.afterSave, rail: r.railText });
    const errs = collectFrom(cdp, mark);
    assert(errs.exceptions.length === 0, '蓝图页出现异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, '蓝图页出现 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    const shot = await cdp.shot('upstream-e2e-blueprint-chapter');
    return { beforeText: r.beforeText, railText: r.railText, hasSavedMarker: r.hasSavedMarker, warnings: errs.warnings.map((w) => w.text.slice(0, 160)), shot };
  });

  // ---------------- 8. manuscript chapter 1 (no draft yet) ----------------
  await step('workspace.manuscript_chapter', '阶段轨「正文」→ 第 1 章页面渲染（尚无草稿/目标 3,000 字/写作此章/蓝图只读），chapter:list-incomplete-deletions / replacement-impacts 不再报错或告警', async () => {
    const mark = cdp.events.length;
    const r = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const step = Array.from(document.querySelectorAll('.pk-m-rail-step')).find(s => (s.innerText || '').includes('正文'));
      if (!step) return { error: 'no manuscript rail step' };
      step.click();
      await sleep(2200);
      const txt = (document.body.innerText || '').replace(/\\s+/g, ' ');
      return {
        topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' '),
        bodyText: txt.slice(0, 900),
        railText: (document.querySelector('.pk-m-rail')?.innerText || '').replace(/\\s+/g, ' '),
        tabs: Array.from(document.querySelectorAll('.stage-tab')).map(t => (t.innerText || '').replace(/\\s+/g, ' ')).slice(0, 6),
        hasCodeMirror: !!document.querySelector('.cm-editor'),
      };
    })()`);
    assert(!r.error, '未找到正文阶段: ' + r.error, r);
    assert(r.topbar.includes(projectName) && r.topbar.includes('正文') && r.topbar.includes('第 1 章'), '正文页顶栏不符: ' + r.topbar, r.topbar);
    for (const m of ['尚无草稿', '目标 3,000 字', '写作此章', '本章蓝图']) assert(r.bodyText.includes(m), '正文页缺少文案: ' + m, r.bodyText.slice(0, 400));
    const errs = collectFrom(cdp, mark);
    assert(errs.exceptions.length === 0, '正文页出现异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, '正文页出现 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(unknown.length === 0, '正文页出现未知通道告警: ' + unknown.join(','), errs.warnings);
    const shot = await cdp.shot('upstream-e2e-manuscript');
    return { topbar: r.topbar, railText: r.railText, tabs: r.tabs, bodyText: r.bodyText, warnings: errs.warnings.map((w) => w.text.slice(0, 160)), shot };
  });

  // ---------------- 9. resource sheet + trash dialog ----------------
  await step('workspace.resource_sheet_trash', '顶栏「作品资料」→ 移动资料抽屉 8 项 → 回收站对话框（chapter:trash-list / list-incomplete-deletions 已注册）', async () => {
    const mark = cdp.events.length;
    const r = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const refBtn = document.querySelector('button[aria-label="作品资料"]');
      if (!refBtn) return { error: 'no 作品资料 button' };
      refBtn.click();
      await sleep(800);
      const sheet = document.querySelector('.pk-m-sheet');
      if (!sheet) return { error: 'resource sheet did not open' };
      const sheetTitle = (document.querySelector('.pk-m-sheet-title')?.innerText || '').trim();
      const items = Array.from(sheet.querySelectorAll('button')).map(b => (b.innerText || '').replace(/\\s+/g, ' ').trim()).filter(Boolean);
      const trashItem = Array.from(sheet.querySelectorAll('button')).find(b => (b.innerText || '').includes('回收站'));
      if (!trashItem) return { error: 'no 回收站 item', items, sheetTitle };
      trashItem.click();
      await sleep(1600);
      const dialog = document.querySelector('[role="dialog"]');
      const sheetNow = document.querySelector('.pk-m-sheet');
      const txt = (document.body.innerText || '').replace(/\\s+/g, ' ');
      const open = { hasDialog: !!dialog, dialogText: dialog ? (dialog.innerText || '').replace(/\\s+/g, ' ').slice(0, 420) : null, sheetOpen: !!sheetNow, bodyHasTrash: txt.includes('回收站'), bodySample: txt.slice(0, 500) };
      // close dialog if open
      if (dialog) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(500); }
      const dlg2 = document.querySelector('[role="dialog"]');
      if (dlg2) { const closeBtn = dlg2.querySelector('button[aria-label], button'); if (closeBtn) closeBtn.click(); await sleep(400); }
      if (document.querySelector('.pk-m-sheet-scrim')) { document.querySelector('.pk-m-sheet-scrim').click(); await sleep(400); }
      return { sheetTitle, items, open, afterCloseDialog: !!document.querySelector('[role="dialog"]'), afterCloseSheet: !!document.querySelector('.pk-m-sheet') };
    })()`);
    assert(!r.error, '资料抽屉流程异常: ' + r.error, r);
    assert(r.sheetTitle === '作品资料', '抽屉标题不符: ' + r.sheetTitle, r);
    assert(r.items.length === 8 && r.items.some((t) => t.includes('角色名单')) && r.items.some((t) => t.includes('回收站')) && r.items.some((t) => t.includes('写作统计')), '资料抽屉 8 项不符', r.items);
    assert(r.open.hasDialog || r.open.sheetOpen || r.open.bodyHasTrash, '点击回收站后未打开回收站界面', r.open);
    const errs = collectFrom(cdp, mark);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(errs.exceptions.length === 0, '资料抽屉/回收站出现异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(unknown.length === 0, '资料抽屉/回收站出现未知通道告警: ' + unknown.join(','), errs.warnings);
    return { sheetTitle: r.sheetTitle, items: r.items, trashOpen: { hasDialog: r.open.hasDialog, dialogText: r.open.dialogText, sheetOpen: r.open.sheetOpen }, warnings: errs.warnings.map((w) => w.text.slice(0, 160)) };
  });

  // ---------------- 10. back to library + run sheet ----------------
  await step('nav.run_sheet', '返回书房（顶栏返回）→ 底栏「运行」→ 运行侧页（进行中/历史/诊断，空态）', async () => {
    const mark = cdp.events.length;
    const r = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      // back to library (topbar back may need 1 click from chapter/resource)
      for (let i = 0; i < 4; i++) {
        const closeScrim = document.querySelector('.pk-m-sheet-scrim');
        if (closeScrim) { closeScrim.click(); await sleep(350); }
        const dlg = document.querySelector('[role="dialog"]');
        if (dlg) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(350); }
        const txt = (document.body.innerText || '');
        if (txt.includes('书架还是空的') || txt.includes('写哪一部')) break;
        const back = document.querySelector('.pk-m-topbar button');
        if (!back) break;
        back.click();
        await sleep(1100);
      }
      const inLibrary = (document.body.innerText || '').includes('写哪一部') || (document.body.innerText || '').includes('书架还是空的');
      const nav = document.querySelector('.pk-m-bottomnav');
      const runBtn = Array.from(nav ? nav.querySelectorAll('button') : []).find(b => (b.innerText || '').includes('运行'));
      if (!runBtn) return { error: 'no run nav button', inLibrary, topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' ') };
      runBtn.click();
      await sleep(1500);
      const sheet = document.querySelector('.pi-sheet') || document.querySelector('.pk-m-sheet');
      const sheetText = (sheet ? sheet.innerText : document.body.innerText || '').replace(/\\s+/g, ' ');
      const tabs = Array.from((sheet || document).querySelectorAll('button, [role="tab"]')).map(b => (b.innerText || '').replace(/\\s+/g, ' ').trim()).filter(t => ['进行中', '历史', '诊断'].includes(t));
      const hist = Array.from((sheet || document).querySelectorAll('button, [role="tab"]')).find(b => (b.innerText || '').trim() === '历史');
      if (hist) { hist.click(); await sleep(600); }
      const histText = (sheet ? sheet.innerText : '').replace(/\\s+/g, ' ').slice(0, 200);
      const diag = Array.from((sheet || document).querySelectorAll('button, [role="tab"]')).find(b => (b.innerText || '').trim() === '诊断');
      if (diag) { diag.click(); await sleep(600); }
      const diagText = (sheet ? sheet.innerText : '').replace(/\\s+/g, ' ').slice(0, 200);
      return { inLibrary, sheetOpen: !!sheet, sheetText: sheetText.slice(0, 700), tabs, histText, diagText, topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' ') };
    })()`);
    assert(!r.error, '运行侧页流程异常: ' + r.error, r);
    assert(r.sheetOpen === true, '运行侧页未打开', r);
    for (const m of ['进行中', '历史', '诊断', '没有进行中的运行']) assert(r.sheetText.includes(m), '运行侧页缺少文案: ' + m, r.sheetText);
    assert(r.tabs.length === 3, '运行侧页页签数量不符', r.tabs);
    const errs = collectFrom(cdp, mark);
    assert(errs.exceptions.length === 0, '运行侧页出现异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, '运行侧页出现 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(unknown.length === 0, '运行侧页出现未知通道: ' + unknown.join(','), errs.warnings);
    const shot = await cdp.shot('upstream-e2e-run-sheet');
    return { inLibrary: r.inLibrary, sheetText: r.sheetText, tabs: r.tabs, histText: r.histText, diagText: r.diagText, warnings: errs.warnings.map((w) => w.text.slice(0, 160)), shot };
  });

  // ---------------- 11. force-stop + relaunch persistence ----------------
  await step('persistence.force_stop_relaunch', 'force-stop 后冷重启：全局数据持久化，书房显示已建作品（共 1 部），点击继续写作重新 project:open 进入工作区', async () => {
    const beforePid = pid;
    const oldEvents = cdp.events.slice();
    cdp.close();
    adbOk('shell', 'am', 'force-stop', PKG);
    await sleep(900);
    assert(getPid() === '', 'force-stop 后进程仍存在');
    const t0 = Date.now();
    const launch = amStartW();
    assert(launch.ok && launch.statusOk, '重启 am start -W 失败', launch);
    pid = await waitFor(() => getPid() || null, 12000, 100, 'relaunch pid');
    assert(pid !== beforePid, '重启后 PID 未变化');
    cdp = await attachCdp(pid);
    await waitFor(async () => await cdp.evalJson(`(document.body.innerText || '').includes(${JSON.stringify(projectName)}) && (document.body.innerText || '').includes('写哪一部')`), 25000, 250, 'library with persisted book');
    const readyMs = Date.now() - t0;
    results.environment.relaunch = { beforePid, pid, readyMs, launch: { thisTimeMs: launch.thisTimeMs, totalTimeMs: launch.totalTimeMs } };
    const lib = await cdp.evalJson(`(async () => {
      try { await document.fonts.ready; } catch (_) {}
      const txt = (document.body.innerText || '').replace(/\\s+/g, ' ');
      const cont = document.querySelector('.pk-ml-continue-primary');
      const shell = document.querySelector('.stage-shell');
      const tb = document.querySelector('.stage-shell > .pk-m-topbar');
      const bcs = (() => { const c = document.querySelector('.pk-ml-shelf .stage-book-cover') || document.querySelector('.pk-ml-continue .stage-book-cover'); return c ? getComputedStyle(c).backgroundColor : null; })();
      return {
        topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' '),
        bodyText: txt.slice(0, 900),
        hasContinue: !!cont,
        contText: (cont?.innerText || '').replace(/\\s+/g, ' '),
        shelfText: (document.querySelector('.pk-ml-shelf')?.innerText || '').replace(/\\s+/g, ' ').slice(0, 300),
        topbarDisplay: tb ? getComputedStyle(tb).display : null,
        libHome: shell ? shell.getAttribute('data-pk-lib-home') : null,
        brandText: (document.querySelector('.pk-ml-top')?.innerText || '').replace(/\\s+/g, ' ').trim(),
        coverBackground: bcs,
      };
    })()`);
    const shotLibrary = await cdp.shot('upstream-e2e-restart-library');
    const libAfterOpen = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const cont = document.querySelector('.pk-ml-continue-primary');
      if (cont) cont.click();
      await sleep(2000);
      const shell = document.querySelector('.stage-shell');
      return { topbar: (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' '), mobile: shell?.getAttribute('data-mobile'), bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 500), rail: (document.querySelector('.pk-m-rail')?.innerText || '').replace(/\\s+/g, ' ') };
    })()`, { timeoutMs: 30000 });
    lib.afterOpen = libAfterOpen;
    // After a cold relaunch (no currentProject yet) the library shows the recent-project continue card:
    // primary button label is just "继续写作" (project name lives in the card title / body).
    assert(lib.contText.includes('继续写作') && lib.bodyText.includes(projectName), '重启后最近作品继续写作卡未显示作品: ' + lib.contText, { contText: lib.contText, body: lib.bodyText.slice(0, 400) });
    assert(lib.bodyText.includes('共 1 部作品'), '重启后书架数量应为 共 1 部作品', lib.bodyText.slice(0, 300));
    assert(lib.topbarDisplay === 'none' && lib.libHome === 'true' && /书童/.test(lib.brandText), '重启后书房根页应隐藏重复顶栏并显示页内品牌行', { topbarDisplay: lib.topbarDisplay, libHome: lib.libHome, brandText: lib.brandText });
    assert(lib.coverBackground && lib.coverBackground !== 'rgba(0, 0, 0, 0)', '重启后移动书封背景应可见（color-mix 兜底生效）: ' + lib.coverBackground, lib.coverBackground);
    assert(lib.afterOpen.topbar.includes(projectName) && lib.afterOpen.mobile === 'true', '重启后重新打开作品失败', lib.afterOpen);
    assert(lib.afterOpen.bodyText.length > 100, '重启后工作区内容为空', lib.afterOpen);
    assert(/1\/100/.test(lib.afterOpen.rail || ''), '重启后阶段轨未恢复已保存的第 1 章蓝图进度(1/100): ' + lib.afterOpen.rail, lib.afterOpen.rail);
    const errs = collectFrom(cdp, 0);
    assert(errs.exceptions.length === 0, '重启后出现页面异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, '重启后出现 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(unknown.length === 0, '重启后出现未知通道告警: ' + unknown.join(','), errs.warnings);
    const shot = await cdp.shot('upstream-e2e-restart-workspace');
    return { readyMs, relaunch: results.environment.relaunch, library: { topbar: lib.topbar, contText: lib.contText, shelfText: lib.shelfText, hasBook: lib.bodyText.includes(projectName), topbarDisplay: lib.topbarDisplay, libHome: lib.libHome, brandText: lib.brandText, coverBackground: lib.coverBackground }, reopened: lib.afterOpen, shot: shotLibrary, workspaceShot: shot };
  });

  // ---------------- 12. aggregate errors ----------------
  await step('errors.summary', '全程错误汇总：0 页面异常 / 0 console.error / 0 网络失败 / 未知通道仅允许 cloud-backup:view / 404 仅未部署的 /fonts/*.ttf 与 favicon', async () => {
    const errs = collectFrom(cdp, 0);
    const unknown = unknownChannelsIn(errs.warnings);
    const bad404 = errs.httpErrors.filter((h) => !/\/fonts\/[^/]+\.(ttf|woff2?)$/.test(h.url) && !/\/favicon\.ico$/.test(h.url));
    const unexpectedUnknown = unknown.filter((c) => c !== 'cloud-backup:view');
    const logcat = adb('logcat', '-d').out;
    const fatal = logcat.split(/\r?\n/).filter((l) => /FATAL EXCEPTION|AndroidRuntime: FATAL/.test(l)).slice(0, 5);
    const hostStartup = logcat.split(/\r?\n/).filter((l) => l.includes('NodejsPlugin') && l.includes('host runtime 启动完成')).pop() || '';
    let startupInfo = null;
    try { startupInfo = JSON.parse(hostStartup.slice(hostStartup.indexOf('{'))); } catch (_) {}
    assert(errs.exceptions.length === 0, '存在未捕获页面异常: ' + JSON.stringify(errs.exceptions.slice(0, 3)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, '存在 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 3)), errs.consoleErrors);
    assert(errs.netFailures.length === 0, '存在网络加载失败: ' + JSON.stringify(errs.netFailures.slice(0, 3)), errs.netFailures);
    assert(unexpectedUnknown.length === 0, '存在未处理未知通道: ' + unexpectedUnknown.join(','), unknown);
    assert(bad404.length === 0, '存在非预期 404: ' + JSON.stringify(bad404), errs.httpErrors);
    assert(fatal.length === 0, 'logcat 出现 FATAL EXCEPTION', fatal);
    assert(startupInfo && startupInfo.channels && startupInfo.channels.total === EXPECTED.total, '重启后宿主启动日志通道数不符', startupInfo && startupInfo.channels);
    return {
      exceptions: errs.exceptions, consoleErrors: errs.consoleErrors, unknownChannels: unknown, toleratedUnknownChannels: ['cloud-backup:view'],
      warnings: errs.warnings.map((w) => w.text.slice(0, 220)),
      http404: errs.httpErrors, netFailures: errs.netFailures, logErrors: errs.logErrors,
      hostBoot: startupInfo ? { channels: startupInfo.channels, keystore: startupInfo.keystore, node: startupInfo.node, sqliteVersion: startupInfo.sqliteVersion } : null, fatal,
    };
  });

  results.meta.finishedAt = nowIso();
  const passed = results.tests.filter((t) => t.pass).length;
  results.summary = {
    total: results.tests.length, passed, failed: results.tests.length - passed, allPassed: passed === results.tests.length,
    failedIds: results.tests.filter((t) => !t.pass).map((t) => t.id),
    totalMs: results.tests.reduce((a, t) => a + t.ms, 0),
    project: results.meta.project,
    screenshots: results.tests.filter((t) => t.details && t.details.shot).map((t) => t.details.shot.file),
  };
  save();
  console.log('\n=== UPSTREAM E2E SUMMARY ===');
  console.log(JSON.stringify(results.summary, null, 2));
  try { cdp.close(); } catch (_) {}
  process.exit(results.summary.allPassed ? 0 : 1);
}

main().catch((e) => { console.error('E2E FATAL:', e && e.stack || e); results.meta.finishedAt = nowIso(); save(); try { if (cdp) cdp.close(); } catch (_) {} process.exit(1); });
