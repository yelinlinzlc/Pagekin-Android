'use strict';

/*
 * P1-10: upstream React renderer diagnostics probe (MEmu only: 127.0.0.1:21503).
 * Cold-starts com.pagekin.shutong, attaches CDP to the WebView, enables Runtime/Log/Network/Page,
 * waits for the upstream React app + mobile shell, then dumps DOM/console/network evidence.
 *
 * Usage:
 *   node tools/upstream-probe.js [--attach] [--wait-ms 6000] [--shot upstream-e2e]
 *                               [--eval "expression"] [--out build-output/upstream-probe.json]
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build-output');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const SERIAL = '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const CDP_PORT = Number(process.env.CDP_PORT || 9228);

const argv = process.argv.slice(2);
function argValue(name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
}
const ATTACH = argv.includes('--attach');
const WAIT_MS = Number(argValue('--wait-ms', '6000'));
const SHOT = argValue('--shot', 'upstream-e2e');
const EVAL_EXPR = argValue('--eval', '');
const OUT_FILE = path.resolve(ROOT, argValue('--out', 'build-output/upstream-probe.json'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

function adb(...args) {
  try {
    const out = execFileSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', timeout: 90000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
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
  const t0 = Date.now();
  let lastErr = null;
  while (Date.now() - t0 < timeoutMs) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { lastErr = e; }
    await sleep(intervalMs || 200);
  }
  throw new Error('waitFor timeout (' + timeoutMs + 'ms): ' + label + (lastErr ? ' / ' + lastErr.message : ''));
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
        if (this.events.length > 4000) this.events.shift();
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
      expression, returnByValue: true, awaitPromise: opts.awaitPromise !== false, userGesture: false,
    }, opts.timeoutMs || 40000);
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
  close() { try { if (this.ws) this.ws.close(); } catch (_) {} }
}

function summarizeEvents(events) {
  const exceptions = [];
  const consoleErrors = [];
  const consoleWarnings = [];
  const logErrors = [];
  const netFailures = [];
  const httpErrors = [];
  for (const e of events) {
    if (e.method === 'Runtime.exceptionThrown') {
      const d = (e.params && e.params.exceptionDetails) || {};
      exceptions.push({ text: d.text || null, url: d.url || null, line: d.lineNumber, column: d.columnNumber, desc: String((d.exception && (d.exception.description || d.exception.value)) || '').slice(0, 900) });
    } else if (e.method === 'Runtime.consoleAPICalled') {
      const p = e.params || {};
      const args = (p.args || []).map((a) => (a.value !== undefined ? String(a.value) : (a.description || a.className || a.type))).join(' ');
      const rec = { type: p.type, text: args.slice(0, 700), at: e.at };
      if (p.type === 'error') consoleErrors.push(rec);
      else if (p.type === 'warning') consoleWarnings.push(rec);
    } else if (e.method === 'Log.entryAdded') {
      const en = (e.params && e.params.entry) || {};
      if (en.level === 'error') logErrors.push({ source: en.source, text: String(en.text || '').slice(0, 500), url: en.url || null });
    } else if (e.method === 'Network.loadingFailed') {
      const p = e.params || {};
      if (!p.canceled) netFailures.push({ requestId: p.requestId, type: p.type, errorText: p.errorText, blockedReason: p.blockedReason || null, at: e.at });
    } else if (e.method === 'Network.responseReceived') {
      const p = e.params || {};
      const r = p.response || {};
      if (typeof r.status === 'number' && r.status >= 400) httpErrors.push({ url: String(r.url || '').slice(0, 300), status: r.status, type: p.type });
    }
  }
  // attach URLs to failed requests
  const reqUrls = new Map();
  for (const e of events) {
    if (e.method === 'Network.requestWillBeSent') {
      const p = e.params || {};
      reqUrls.set(p.requestId, String((p.request && p.request.url) || '').slice(0, 300));
    }
  }
  for (const f of netFailures) f.url = reqUrls.get(f.requestId) || null;
  const dedupe = (arr, keyFn) => { const seen = new Set(); return arr.filter((x) => { const k = keyFn(x); if (seen.has(k)) return false; seen.add(k); return true; }); };
  return {
    exceptions: dedupe(exceptions, (x) => (x.text || '') + '|' + (x.desc || '').slice(0, 200)),
    consoleErrors: dedupe(consoleErrors, (x) => x.text),
    consoleWarnings: dedupe(consoleWarnings, (x) => x.text).slice(0, 40),
    logErrors: dedupe(logErrors, (x) => x.text),
    netFailures: dedupe(netFailures, (x) => (x.url || '') + '|' + x.errorText),
    httpErrors: dedupe(httpErrors, (x) => x.url + '|' + x.status),
  };
}

const PAGE_EXPR = `(async () => {
  const txt = (el) => (el ? (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim() : '');
  const root = document.getElementById('root');
  const shell = document.querySelector('.stage-shell');
  const fontList = [];
  try { document.fonts.forEach((f) => fontList.push({ family: f.family, status: f.status, weight: f.weight })); } catch (_) {}
  const loadedFamilies = Array.from(new Set(fontList.filter((f) => f.status === 'loaded').map((f) => f.family)));
  const fontFaces = {};
  for (const fam of ['PK Mobile Serif', 'PK Mobile Sans', 'PK Mobile WenKai', 'PK Mobile Inter', 'PK Mobile Num', 'Noto Serif SC', 'Noto Sans SC', 'Noto Serif SC Latin Quotes', 'Inter', 'LXGW WenKai']) {
    try { fontFaces[fam] = document.fonts.check('16px "' + fam + '"'); } catch (_) { fontFaces[fam] = null; }
  }
  const resPerf = (performance.getEntriesByType('resource') || []).map((r) => ({ name: r.name.replace(/^https?:\\/\\/[^/]+/, ''), initiator: r.initiatorType, transferSize: r.transferSize, decodedBodySize: r.decodedBodySize || 0 }));
  const badRes = resPerf.filter((r) => r.decodedBodySize === 0 && /fonts|\\.woff2?|\\.ttf|\\.css|\\.js/.test(r.name)).slice(0, 60);
  const btnLike = Array.from(document.querySelectorAll('button, [role="button"], a')).slice(0, 40).map((b) => txt(b).slice(0, 30));
  return {
    href: location.href,
    title: document.title,
    lang: document.documentElement.lang,
    theme: document.documentElement.getAttribute('data-theme') || document.documentElement.className,
    viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
    bodyText: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 2500),
    bodyTextLen: (document.body.innerText || '').length,
    rootChildren: root ? root.children.length : 0,
    rootHtmlLen: root ? root.innerHTML.length : 0,
    hasStageShell: !!shell,
    stageShellAttrs: shell ? Array.from(shell.attributes).map((a) => a.name + '=' + a.value) : null,
    dataMobileCount: document.querySelectorAll('[data-mobile="true"]').length,
    hasMobileTopBar: !!document.querySelector('.pk-m-topbar'),
    mobileClasses: Array.from(document.querySelectorAll('[class*="pk-m-"]')).slice(0, 85).map((e) => e.className && String(e.className).slice(0, 90)),
    mobileClassCount: document.querySelectorAll('[class*="pk-m-"]').length,
    bottomNavText: txt(document.querySelector('.pk-m-bottomnav')),
    topbarText: txt(document.querySelector('.pk-m-topbar')),
    railText: txt(document.querySelector('.pk-m-rail')),
    buttons: btnLike,
    fontStatus: document.fonts ? document.fonts.status : null,
    fontCount: document.fonts ? document.fonts.size : null,
    loadedFamilies,
    fontFaces,
    badRes,
    resourcesSample: resPerf.slice(0, 12),
    scripts: Array.from(document.scripts).map((s) => s.getAttribute('src')).filter(Boolean),
    api: window.aiNovelAPI ? { type: typeof window.aiNovelAPI, methods: ['invoke','on','once','send','setZoomLevel','setZoomFactor','getZoomLevel'].filter((k) => typeof window.aiNovelAPI[k] === 'function') } : null,
    bridge: window.__pkBridge ? { ready: window.__pkBridge.isReady(), version: window.__pkBridge.version, protocol: window.__pkBridge.protocol, info: window.__pkBridge.info() } : null,
    hasPK: typeof window.PK !== 'undefined',
    hasUpdateShim: typeof window.pkUpdate !== 'undefined',
  };
})()`;

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const out = {
    meta: { startedAt: nowIso(), serial: SERIAL, attach: ATTACH, waitMs: WAIT_MS, cdpPort: CDP_PORT },
    launch: null, page: null, errors: null, evalResult: null, screenshot: null, logcat: null,
  };
  let pid = '';
  if (!ATTACH) {
    adb('shell', 'am', 'force-stop', PKG);
    await sleep(700);
    adb('logcat', '-c');
    const t0 = Date.now();
    const launch = adb('shell', 'am', 'start', '-W', '-n', ACTIVITY);
    out.launch = { amStart: launch.out, ms: launch.ok ? Date.now() - t0 : null };
    pid = await waitFor(() => getPid() || null, 15000, 100, 'app pid');
    out.launch.pid = pid;
    adbOk('forward', 'tcp:' + CDP_PORT, 'localabstract:webview_devtools_remote_' + pid);
  } else {
    pid = getPid();
    if (!pid) throw new Error('app not running (pid missing)');
    adbOk('forward', 'tcp:' + CDP_PORT, 'localabstract:webview_devtools_remote_' + pid);
  }
  const target = await waitFor(async () => {
    const list = await httpGetJson('http://127.0.0.1:' + CDP_PORT + '/json');
    return Array.isArray(list) ? list.find((t) => t.type === 'page' && /localhost/.test(t.url || '')) : null;
  }, 25000, 200, 'cdp target');
  out.meta.target = { url: target.url, title: target.title };
  const cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  await cdp.send('Page.enable');
  await sleep(WAIT_MS);
  try {
    const pageJson = await cdp.evaluate('(async () => JSON.stringify(await ' + PAGE_EXPR + '))()');
    out.page = JSON.parse(pageJson);
  } catch (e) {
    out.page = { error: String(e.message || e).slice(0, 1000) };
  }
  if (EVAL_EXPR) {
    try { out.evalResult = await cdp.evaluate('(async () => { return JSON.stringify(await (async () => { return (' + EVAL_EXPR + '); })()); })()'); } catch (e) { out.evalResult = 'ERROR: ' + String(e.message || e).slice(0, 1500); }
  }
  out.errors = summarizeEvents(cdp.events);
  // screenshot: native debug PagekinPlatform.captureScreen (CDP Page.captureScreenshot fallback)
  try {
    const r = await cdp.evaluate(`(async () => {
      try {
        const P = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.PagekinPlatform;
        if (P && typeof P.captureScreen === 'function') {
          const res = await P.captureScreen({ name: ${JSON.stringify(SHOT)} });
          return JSON.stringify({ kind: 'native', res });
        }
      } catch (e) { return JSON.stringify({ kind: 'native', error: String(e && (e.message || e) || e) }); }
      return JSON.stringify({ kind: 'none' });
    })()`, { timeoutMs: 30000 });
    out.screenshot = JSON.parse(r);
    if (out.screenshot.kind === 'native' && out.screenshot.res && out.screenshot.res.ok && out.screenshot.res.path) {
      const local = path.join(OUT_DIR, SHOT + '.png');
      // adb.exe on Windows cannot create output files under non-ASCII paths → pull to ASCII temp then copy.
      const tmpDir = path.join(process.env.TEMP || process.env.TMP || 'D:\\Temp\\opencode', 'pagekin-p1-10');
      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpShot = path.join(tmpDir, SHOT + '.png');
      const pull = adb('pull', out.screenshot.res.path, tmpShot);
      if (pull.ok && fs.existsSync(tmpShot)) { fs.copyFileSync(tmpShot, local); try { fs.unlinkSync(tmpShot); } catch (_) {} }
      out.screenshot.local = local;
      out.screenshot.pulled = fs.existsSync(local);
      if (out.screenshot.pulled) out.screenshot.localBytes = fs.statSync(local).size;
    }
  } catch (e) { out.screenshot = { error: String(e.message || e).slice(0, 500) }; }
  if (!out.screenshot || !out.screenshot.pulled) {
    try {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, 15000);
      if (shot && shot.result && shot.result.data) {
        const local = path.join(OUT_DIR, SHOT + '.png');
        fs.writeFileSync(local, Buffer.from(shot.result.data, 'base64'));
        out.screenshot = { kind: 'cdp', local, pulled: true, localBytes: fs.statSync(local).size };
      }
    } catch (e) { /* ignore */ }
  }
  out.logcat = {
    hostStartupLines: adb('logcat', '-d', '-s', 'NodejsPlugin:V', 'PagekinMain:I', 'chromium:W', 'WebView:W').out.split(/\r?\n/).filter((l) => /host|chromium|WebView|Console|FATAL|pagekin/i.test(l)).slice(-50),
    fatal: adb('logcat', '-d').out.split(/\r?\n/).filter((l) => /FATAL EXCEPTION|AndroidRuntime: FATAL/.test(l)).slice(0, 10),
  };
  out.meta.finishedAt = nowIso();
  fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2) + '\n', 'utf8');
  cdp.close();

  console.log('=== upstream-probe summary ===');
  console.log('out:', OUT_FILE);
  console.log('launch:', JSON.stringify(out.launch));
  if (out.page && !out.page.error) {
    console.log('title:', out.page.title, '| language:', out.page.lang, '| theme:', out.page.theme);
    console.log('viewport:', JSON.stringify(out.page.viewport), 'data-mobile:', out.page.dataMobileCount, 'stageShell:', out.page.hasStageShell, JSON.stringify(out.page.stageShellAttrs));
    console.log('rootChildren:', out.page.rootChildren, 'rootHtmlLen:', out.page.rootHtmlLen, 'bodyTextLen:', out.page.bodyTextLen);
    console.log('topbar:', out.page.topbarText.slice(0, 160));
    console.log('bottomNav:', out.page.bottomNavText.slice(0, 160));
    console.log('mobileClassCount:', out.page.mobileClassCount);
    console.log('fontStatus:', out.page.fontStatus, 'fontCount:', out.page.fontCount, 'fontFaces:', JSON.stringify(out.page.fontFaces));
    console.log('font loaded families:', JSON.stringify(out.page.loadedFamilies));
    console.log('bridge ready:', out.page.bridge && out.page.bridge.ready, 'channels:', JSON.stringify(out.page.bridge && out.page.bridge.info && out.page.bridge.info.node && out.page.bridge.info.node.channels));
    console.log('badRes:', JSON.stringify(out.page.badRes));
    console.log('bodyText:', out.page.bodyText.slice(0, 900));
  } else {
    console.log('page error:', out.page && out.page.error);
  }
  console.log('exceptions:', out.errors.exceptions.length, JSON.stringify(out.errors.exceptions.slice(0, 5)).slice(0, 1500));
  console.log('consoleErrors:', out.errors.consoleErrors.length, JSON.stringify(out.errors.consoleErrors.slice(0, 10)).slice(0, 2000));
  console.log('logErrors:', out.errors.logErrors.length, JSON.stringify(out.errors.logErrors.slice(0, 6)).slice(0, 1200));
  console.log('netFailures:', out.errors.netFailures.length, JSON.stringify(out.errors.netFailures.slice(0, 8)).slice(0, 1200));
  console.log('httpErrors:', out.errors.httpErrors.length, JSON.stringify(out.errors.httpErrors.slice(0, 8)).slice(0, 1200));
  console.log('screenshot:', JSON.stringify(out.screenshot));
  if (out.evalResult !== null) console.log('evalResult:', String(out.evalResult).slice(0, 1500));
  console.log('logcat host lines tail:', out.logcat.hostStartupLines.slice(-8).join('\n  ').slice(0, 2500));
}

main().catch((e) => { console.error('PROBE FAILED:', e && e.stack || e); process.exit(1); });
