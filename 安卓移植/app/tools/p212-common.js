'use strict';

/*
 * P2-12 shared device e2e harness (MEmu 127.0.0.1:21503 only).
 * Used by archive-e2e.js / webdav-e2e.js / update-channel-e2e.js.
 */
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build-output');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const SERIAL = '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const HOST_DATA_DIR = '/data/data/' + PKG + '/files';
const DOWNLOAD_DIR = '/sdcard/Download';
const UI_DUMP_REMOTE = '/sdcard/ui_p212_e2e.xml';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const round1 = (n) => Math.round(n * 10) / 10;

function adb(...args) {
  try {
    const out = execFileSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', timeout: 90000, windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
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
function adbBuffer(...args) {
  const r = spawnSync(ADB, ['-s', SERIAL, ...args], { timeout: 90000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || r.error) throw new Error('adb buffer ' + args.join(' ') + ' failed: ' + String(r.stderr || r.error || '').slice(0, 300));
  return Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout || '');
}
function runAsSh(script) {
  if (script.includes("'")) throw new Error('runAsSh script must not contain single quotes: ' + script);
  return adb('shell', 'run-as ' + PKG + ' sh -c \'' + script + '\'');
}
function runAsCat(remotePath) {
  return adbBuffer('exec-out', 'run-as', PKG, 'cat', remotePath);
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
        if (this.events.length > 8000) this.events.shift();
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
// results / step runner
// ---------------------------------------------------------------------------
function createRunner(name, extraMeta = {}) {
  const outFile = process.env.PK_RESULTS_FILE ? path.resolve(process.env.PK_RESULTS_FILE) : path.join(OUT_DIR, name + '-results.json');
  const results = { meta: { name, startedAt: nowIso(), finishedAt: null, device: SERIAL, package: PKG, ...extraMeta }, environment: {}, state: {}, tests: [], summary: null, fatal: null };
  function save() {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(results, null, 2) + '\n', 'utf8');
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
      try {
        if (isDocumentsUiResumed()) { pressBack(); await sleep(700); }
      } catch (_) { /* cleanup */ }
      const rec = { id, title, pass: false, ms: Date.now() - t0, details: e && e.details !== undefined ? e.details : null, error: String((e && e.stack) || e).slice(0, 2500) };
      results.tests.push(rec);
      console.log('  FAIL ' + id + ' (' + rec.ms + ' ms): ' + ((e && e.message) || e));
      save();
      return rec;
    }
  }
  function finish() {
    results.meta.finishedAt = nowIso();
    const passed = results.tests.filter((t) => t.pass).length;
    const failed = results.tests.filter((t) => !t.pass).length;
    results.summary = { total: results.tests.length, passed, failed, allPassed: failed === 0 && !results.fatal, failedIds: results.tests.filter((t) => !t.pass).map((t) => t.id) };
    save();
    console.log('\n===== SUMMARY =====\n' + JSON.stringify(results.summary, null, 1) + '\nresults: ' + outFile);
    return results.summary;
  }
  return { results, save, assert, step, finish, outFile };
}

// ---------------------------------------------------------------------------
// CDP attach / app lifecycle
// ---------------------------------------------------------------------------
async function attachCdp(pid, cdpPort) {
  adbOk('forward', 'tcp:' + cdpPort, 'localabstract:webview_devtools_remote_' + pid);
  const target = await waitFor(async () => {
    const list = await httpGetJson('http://127.0.0.1:' + cdpPort + '/json');
    return Array.isArray(list) ? list.find((t) => t.type === 'page' && /localhost/.test(t.url || '')) : null;
  }, 25000, 200, 'WebView CDP target pid=' + pid);
  const c = new Cdp(target.webSocketDebuggerUrl);
  await c.connect();
  await c.send('Runtime.enable');
  await c.send('Log.enable');
  await c.send('Page.enable');
  return c;
}
async function waitUpstreamShell(c, timeoutMs = 30000) {
  return await waitFor(async () => {
    const s = await c.evalJson(`(() => {
      const shell = document.querySelector('.stage-shell');
      const root = document.getElementById('root');
      if (!shell || !root || root.children.length === 0) return null;
      const txt = (document.body.innerText || '');
      if (txt.length < 20) return null;
      return {
        title: document.title, lang: document.documentElement.lang,
        mobile: shell.getAttribute('data-mobile'), library: shell.getAttribute('data-library'),
        bodyLen: txt.length, bodySample: txt.replace(/\\s+/g, ' ').slice(0, 160),
        bridgeReady: !!(window.__pkBridge && window.__pkBridge.isReady()),
        channels: window.__pkBridge && window.__pkBridge.getNodeInfo() ? window.__pkBridge.getNodeInfo().channels : null,
      };
    })()`);
    return s && s.bridgeReady && s.mobile === 'true' && s.bodyLen > 20 ? s : null;
  }, timeoutMs, 250, 'upstream React mobile shell');
}
async function startApp({ cdpPort, clearData = false, clearLogcat = true }) {
  adb('shell', 'am', 'force-stop', PKG);
  await sleep(600);
  if (clearData) {
    adb('shell', 'pm', 'clear', PKG);
    await sleep(600);
  }
  if (clearLogcat) adb('logcat', '-c');
  const launch = amStartW();
  const pid = await waitFor(() => getPid() || null, 12000, 120, 'app pid');
  const cdp = await attachCdp(pid, cdpPort);
  await waitUpstreamShell(cdp, 30000);
  return { cdp, pid, launch };
}
async function restartApp(oldCdp, { cdpPort, clearLogcat = true }) {
  const beforePid = getPid();
  adbOk('shell', 'am', 'force-stop', PKG);
  await sleep(700);
  if (clearLogcat) adb('logcat', '-c');
  const launch = amStartW();
  const pid = await waitFor(() => getPid() || null, 12000, 120, 'app pid after restart');
  try { if (oldCdp) oldCdp.close(); } catch (_) {}
  const cdp = await attachCdp(pid, cdpPort);
  await waitUpstreamShell(cdp, 30000);
  return { cdp, pid, launch, beforePid };
}

// ---------------------------------------------------------------------------
// invoke helpers + error collection
// ---------------------------------------------------------------------------
async function fireInvoke(cdp, key, channel, args, timeoutMs = 120000) {
  const script = `(() => {
    window.__p212E2E = window.__p212E2E || {};
    window.__p212E2E[${JSON.stringify(key)}] = { done: false, at: Date.now() };
    window.__pkBridge.invokeWithTimeout(${timeoutMs}, ${JSON.stringify(channel)}, ...${JSON.stringify(args || [])})
      .then(function (v) { window.__p212E2E[${JSON.stringify(key)}] = { done: true, value: v === undefined ? null : v, at: Date.now() }; },
            function (e) { window.__p212E2E[${JSON.stringify(key)}] = { done: true, error: { message: (e && e.message) || String(e), code: e && e.code !== undefined ? e.code : null }, at: Date.now() }; });
    return true;
  })()`;
  await cdp.evalJson(script);
}
async function readResult(cdp, key, timeoutMs = 60000, intervalMs = 250) {
  return await waitFor(async () => {
    const r = await cdp.evalJson(`(function () { var s = window.__p212E2E && window.__p212E2E[${JSON.stringify(key)}]; return s && s.done ? s : null; })()`);
    return r || null;
  }, timeoutMs, intervalMs, 'p212 result ' + key);
}
async function invokeHost(cdp, channel, ...args) {
  return await cdp.evalJson(`window.aiNovelAPI.invoke(${JSON.stringify(channel)}${args.length ? ', ...' + JSON.stringify(args) : ''})`);
}
function collectFrom(cdp, fromIndex) {
  const out = { exceptions: [], consoleErrors: [], warnings: [], logErrors: [] };
  for (let i = fromIndex; i < cdp.events.length; i++) {
    const e = cdp.events[i];
    if (e.method === 'Runtime.exceptionThrown') {
      const d = (e.params && e.params.exceptionDetails) || {};
      out.exceptions.push({ text: d.text || null, desc: String((d.exception && (d.exception.description || d.exception.value)) || '').slice(0, 600) });
    } else if (e.method === 'Runtime.consoleAPICalled') {
      const p = e.params || {};
      const txt = (p.args || []).map((a) => (a.value !== undefined ? String(a.value) : (a.description || a.className || a.type))).join(' ').slice(0, 600);
      if (p.type === 'error') out.consoleErrors.push({ text: txt, at: e.at });
      else if (p.type === 'warning') out.warnings.push({ text: txt, at: e.at });
    } else if (e.method === 'Log.entryAdded' && e.params && e.params.entry && e.params.entry.level === 'error') {
      const en = e.params.entry;
      const url = en.url || '';
      if (/\/fonts\/[^/]+\.(ttf|woff2?)$/.test(url) || /\/favicon\.ico$/.test(url)) continue;
      out.logErrors.push({ source: en.source, text: String(en.text || '').slice(0, 400), url });
    }
  }
  const dedupe = (arr, keyFn) => { const seen = new Set(); return arr.filter((x) => { const k = keyFn(x); if (seen.has(k)) return false; seen.add(k); return true; }); };
  out.exceptions = dedupe(out.exceptions, (x) => (x.text || '') + '|' + (x.desc || '').slice(0, 120));
  out.consoleErrors = dedupe(out.consoleErrors, (x) => x.text);
  out.warnings = dedupe(out.warnings, (x) => x.text);
  return out;
}
function unknownChannelsIn(warnings) {
  const set = new Set();
  for (const w of warnings) {
    for (const m of String(w && w.text || '').matchAll(/未知通道[:：]\s*([a-z0-9-]+(?::[a-z0-9-]+)+)/gi)) set.add(m[1]);
  }
  return [...set];
}

// ---------------------------------------------------------------------------
// UI helpers (settings select / backup panel / about)
// ---------------------------------------------------------------------------
async function openSettingsSection(cdp, value) {
  return await cdp.evalJson(`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const txt = (el) => (el ? (el.innerText || '') : '').replace(/\\s+/g, ' ').trim();
    let sel = document.querySelector('select.stage-set-pages');
    if (!sel) {
      const nav = document.querySelector('.pk-m-bottomnav');
      const setBtn = Array.from(nav ? nav.querySelectorAll('button') : []).find(b => txt(b).includes('设置'));
      if (!setBtn) return { error: 'no settings nav button', body: txt(document.body).slice(0, 200) };
      setBtn.click();
      await sleep(1400);
      sel = document.querySelector('select.stage-set-pages');
    }
    if (!sel) return { error: 'no settings select', body: txt(document.body).slice(0, 300) };
    if (sel.value !== ${JSON.stringify(value)}) {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, ${JSON.stringify(value)});
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(1600);
    }
    const selNow = document.querySelector('select.stage-set-pages');
    return { value: selNow ? selNow.value : null, topbar: txt(document.querySelector('.pk-m-topbar')), body: txt(document.body).slice(0, 1800) };
  })()`, { timeoutMs: 30000 });
}
async function openProjectViaUi(cdp, projectName) {
  return await cdp.evalJson(`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const txt = (el) => (el ? (el.innerText || '') : '').replace(/\\s+/g, ' ').trim();
    for (let i = 0; i < 12; i++) {
      const body = txt(document.body);
      if (document.querySelector('.stage-shell[data-mobile="true"]') && body.includes(${JSON.stringify(projectName)}) && (body.includes('新建作品') || body.includes('继续写作') || body.includes('作品'))) break;
      if (!document.querySelector('.stage-shell')) await sleep(400);
      else await sleep(300);
    }
    const continueBtn = Array.from(document.querySelectorAll('button')).find(b => txt(b).includes('继续写作'));
    if (continueBtn) continueBtn.click();
    else {
      const el = Array.from(document.querySelectorAll('button, [role="button"], a, li, div')).filter(e => txt(e) === ${JSON.stringify(projectName)});
      if (!el.length) return { error: 'project not visible', body: txt(document.body).slice(0, 500) };
      el[el.length - 1].click();
    }
    await sleep(2200);
    let body = txt(document.body);
    let topbar = txt(document.querySelector('.pk-m-topbar'));
    if (!body.includes(${JSON.stringify(projectName)}) || !document.querySelector('button[aria-label="作品资料"]')) {
      const card = Array.from(document.querySelectorAll('button, [role="button"]')).find(b => txt(b).includes(${JSON.stringify(projectName)}));
      if (card) { card.click(); await sleep(2200); }
    }
    body = txt(document.body);
    topbar = txt(document.querySelector('.pk-m-topbar'));
    return { topbar, body: body.slice(0, 600), hasRef: !!document.querySelector('button[aria-label="作品资料"]'), hasMobileNav: !!document.querySelector('.pk-m-bottomnav') };
  })()`, { timeoutMs: 30000 });
}

// ---------------------------------------------------------------------------
// DocumentsUI automation (adb input + uiautomator dump)
// ---------------------------------------------------------------------------
function resumedActivity() {
  const out = adb('shell', 'dumpsys', 'activity', 'activities').out;
  const m = out.match(/mResumedActivity:\s*ActivityRecord\{[^}]*\s+u\d+\s+([^\s/]+)\/([^\s}]+)/);
  return m ? { pkg: m[1], activity: m[2], raw: m[0] } : null;
}
function isDocumentsUiResumed() {
  const r = resumedActivity();
  return !!r && /documentsui/i.test(r.pkg) ? r : null;
}
function isAppResumed() {
  const r = resumedActivity();
  return !!r && r.pkg === PKG ? r : null;
}
async function waitDocumentsUi(timeoutMs = 12000) {
  return await waitFor(() => isDocumentsUiResumed(), timeoutMs, 250, 'DocumentsUI foreground');
}
async function waitAppResumed(timeoutMs = 12000) {
  return await waitFor(() => isAppResumed(), timeoutMs, 250, 'Pagekin foreground');
}
function parseUiXml(xml) {
  const nodes = [];
  const nodeRe = /<node\b([^>]*?)\/?>/g;
  let m;
  while ((m = nodeRe.exec(xml))) {
    const attrs = m[1];
    const get = (name) => {
      const am = new RegExp(name + '="([^"]*)"').exec(attrs);
      return am ? am[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#10;/g, '\n') : '';
    };
    const bm = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(get('bounds'));
    if (!bm) continue;
    const bounds = { x1: Number(bm[1]), y1: Number(bm[2]), x2: Number(bm[3]), y2: Number(bm[4]) };
    nodes.push({
      text: get('text'), desc: get('content-desc'), rid: get('resource-id'), cls: get('class'),
      clickable: get('clickable') === 'true', bounds,
      cx: Math.round((bounds.x1 + bounds.x2) / 2), cy: Math.round((bounds.y1 + bounds.y2) / 2),
    });
  }
  return nodes;
}
async function dumpUiAsync() {
  let lastErr = '';
  for (let attempt = 0; attempt < 12; attempt++) {
    await sleep(attempt === 0 ? 350 : 500);
    adb('shell', 'rm', '-f', UI_DUMP_REMOTE);
    const r = adb('shell', 'uiautomator', 'dump', UI_DUMP_REMOTE);
    const out = r.out || '';
    if (r.ok && /dumped to/i.test(out)) {
      try {
        const xml = adbBuffer('exec-out', 'cat', UI_DUMP_REMOTE).toString('utf8');
        if (xml.includes('<hierarchy')) return parseUiXml(xml);
        lastErr = 'xml missing hierarchy';
      } catch (e) { lastErr = 'cat: ' + e.message; }
    } else lastErr = out.slice(0, 200);
  }
  throw new Error('uiautomator dump failed: ' + lastErr);
}
function nodeByText(nodes, text, exact = true) {
  return nodes.find((n) => (exact ? n.text === text : n.text.includes(text)) && n.bounds.x2 > n.bounds.x1) || null;
}
function tapNode(node) { adbOk('shell', 'input', 'tap', String(node.cx), String(node.cy)); }
function pressBack() { adbOk('shell', 'input', 'keyevent', '4'); }

async function ensureDownloadsFolder(knownNames = []) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const nodes = await dumpUiAsync();
    if (nodes.some((n) => knownNames.includes(n.text) || (n.text && n.text.endsWith('.ainovel')))) return nodes;
    const drawerItem = nodes.find((n) => (n.text === '下载' || n.text === 'Downloads') && n.bounds.x2 <= 620 && n.bounds.y1 > 200);
    if (drawerItem) { tapNode(drawerItem); await sleep(1300); continue; }
    const titleZh = nodeByText(nodes, '下载', true);
    if (titleZh && titleZh.bounds.y1 < 200) {
      await sleep(900);
      const again = await dumpUiAsync();
      if (again.some((n) => knownNames.includes(n.text) || (n.text && n.text.endsWith('.ainovel')))) return again;
      adbOk('shell', 'input', 'swipe', '540', '1300', '540', '800', '250');
      await sleep(800);
      const afterScroll = await dumpUiAsync();
      if (afterScroll.some((n) => knownNames.includes(n.text) || (n.text && n.text.endsWith('.ainovel')))) return afterScroll;
    }
    const hamburger = nodes.find((n) => n.cls === 'android.widget.ImageButton' && (/显示根目录|Show roots|打开导航/.test(n.desc) || n.bounds.x1 <= 10 && n.bounds.y1 <= 70))
      || nodes.find((n) => /显示根目录|Show roots/.test(n.desc));
    if (hamburger) tapNode(hamburger); else adbOk('shell', 'input', 'tap', '63', '117');
    await sleep(1100);
  }
  throw new Error('unable to reach Downloads folder in DocumentsUI');
}
async function findFileNode(name, knownNames) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const nodes = await dumpUiAsync();
    const node = nodeByText(nodes, name, true) || nodes.find((n) => n.text && n.text.startsWith(name));
    if (node) return { node, nodes };
    adbOk('shell', 'input', 'swipe', '540', '1500', '540', '700', '280');
    await sleep(900);
  }
  throw new Error('file not found in DocumentsUI: ' + name);
}
async function selectSingleFile(name, knownNames = []) {
  await ensureDownloadsFolder([name, ...knownNames]);
  const { node } = await findFileNode(name, knownNames);
  tapNode(node);
  await sleep(1300);
  if (isDocumentsUiResumed()) {
    const nodes = await dumpUiAsync();
    const openBtn = nodes.find((n) => n.text === '打开' && n.bounds.y1 < 260);
    if (openBtn) { tapNode(openBtn); await sleep(1000); }
  }
  await waitAppResumed(12000);
}
async function pickTreeFolder(knownNames = []) {
  const nodes0 = await ensureDownloadsFolder(knownNames);
  const selectBtn = nodes0.find((n) => n.text === '选择' && n.bounds.y1 > 1500) || nodes0.find((n) => n.text === '选择');
  if (!selectBtn) throw new Error('directory picker missing 选择 button: ' + nodes0.filter((n) => n.text).map((n) => n.text).slice(0, 25).join('|'));
  tapNode(selectBtn);
  await sleep(900);
  await waitAppResumed(12000);
}
async function confirmCreateDocument() {
  const nodes = await dumpUiAsync();
  const saveBtn = nodes.find((n) => (n.text === '保存' || n.text === 'Save') && n.bounds.y1 > 1500)
    || nodes.find((n) => n.text === '保存' || n.text === 'Save');
  if (!saveBtn) throw new Error('save dialog missing 保存 button: ' + nodes.filter((n) => n.text).map((n) => n.text).slice(0, 20).join('|'));
  tapNode(saveBtn);
  await sleep(1000);
  await waitAppResumed(12000);
}

module.exports = {
  ROOT, OUT_DIR, ADB, SERIAL, PKG, ACTIVITY, HOST_DATA_DIR, DOWNLOAD_DIR,
  sleep, nowIso, sha256, round1, adb, adbOk, adbBuffer, runAsSh, runAsCat, getPid, httpGetJson, waitFor,
  amStartW, Cdp, createRunner, attachCdp, waitUpstreamShell, startApp, restartApp,
  fireInvoke, readResult, invokeHost, collectFrom, unknownChannelsIn,
  openSettingsSection, openProjectViaUi,
  resumedActivity, isDocumentsUiResumed, isAppResumed, waitDocumentsUi, waitAppResumed,
  dumpUiAsync, nodeByText, tapNode, pressBack, ensureDownloadsFolder, findFileNode,
  selectSingleFile, pickTreeFolder, confirmCreateDocument,
};
