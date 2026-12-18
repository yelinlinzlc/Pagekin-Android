'use strict';

/*
 * P2-11 设备端验收：真实 SAF 文件/目录选择 + 上游 dialog:* / fs:grant-* 通道 + 真实 React UI 路径。
 * 设备：仅 MEmu `-s 127.0.0.1:21503`（Android 9 / x86_64 / WebView 104 / 1080x1920）。
 *
 * 链路：CDP 调 window.aiNovelAPI / __pkBridge → 真实 pagekin-host（328 通道 = 305 上游 + 23 host:*）
 *       → host:saf-request → bridge-shim.js → Capacitor PagekinPlatform（ACTION_OPEN_DOCUMENT /
 *       ACTION_OPEN_DOCUMENT_TREE / ACTION_CREATE_DOCUMENT）→ DocumentsUI（adb input + uiautomator dump 操作）
 *       → saf:response → 宿主 resolve；导出回写由 writeTreeFile/createTreeDirectory 写入持久化 treeUri。
 *
 * 用例：
 *   1) boot：冷启动 328 通道、saf.enabled、原生 getSafState
 *   2) fixtures：中文名 .txt/.md/.epub fixture 推送到 /sdcard/Download 并校验 sha256
 *   3) dialog:select-knowledge-files 真实 DocumentsUI 单选 → fs:grant-read-file 内容/字节一致 + 单次授权语义
 *   4) dialog:select-knowledge-files 多选（长按多选）→ 2 个 grant 各自可读
 *   5) dialog:select-folder('project-create') 真实目录树 → project:create/open（目录暂存 + treeUri 持久化）
 *   6) dialog:select-novel-files（author-manuscript 单文件）→ import-controller 解析出 2 章
 *   7) dialog:select-novel-files（多文件 txt+epub）→ 3 章（二进制 epub 暂存读取）
 *   8) 取消返回 null/canceled，宿主不挂起；宿主超时 SAF_BRIDGE_TIMEOUT + 迟到响应被丢弃 + 后续通道正常
 *   9) dialog:select-export-directory 真实目录树 → grant + treeUri
 *  10) fs:grant-write-file / fs:grant-mkdir 回写真实 /sdcard/Download（合并/分章/嵌套/覆盖/越权拒绝/过期授权）
 *  11) saveFile(defer) + writeUriFile 与 saveFile(content) → 文件真实出现在 /sdcard/Download
 *  12) 真实 React UI 路径：reload 重连 → 继续写作 → 作品资料 → 知识库 → 导入创作资料 → 真实 DocumentsUI 选文件
 *      → 资料列表出现「知识资料-守塔人」、创作资料 1、工作流已完成；0 异常/0 console.error/0 未知通道
 *  13) logcat 健康 + 诊断汇总
 *
 * 运行：node tools/saf-e2e.js
 * 输出：build-output/saf-e2e-results.json、saf-e2e.log、saf-e2e-*.png
 */

const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build-output');
const OUT_FILE = process.env.PK_RESULTS_FILE ? path.resolve(process.env.PK_RESULTS_FILE) : path.join(OUT_DIR, 'saf-e2e-results.json');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const SERIAL = '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const CDP_PORT = Number(process.env.CDP_PORT || 9229);
const DOWNLOAD_DIR = '/sdcard/Download';
const EXPECTED = { total: 328, upstream: 305, test: 23 };
const UI_DUMP_REMOTE = '/sdcard/ui_saf_e2e.xml';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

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
function adbBuffer(...args) {
  const r = spawnSync(ADB, ['-s', SERIAL, ...args], { timeout: 60000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || r.error) throw new Error('adb buffer ' + args.join(' ') + ' failed: ' + String(r.stderr || r.error || '').slice(0, 300));
  return Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout || '');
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
// 结果 & 步骤
// ---------------------------------------------------------------------------
const results = {
  meta: { startedAt: nowIso(), finishedAt: null, device: SERIAL, package: PKG, cdpPort: CDP_PORT, expectedChannels: EXPECTED, documentsUiPackage: null },
  fixtures: null,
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
    // 失败自愈：若 DocumentsUI 仍在前台，按返回键取消（释放原生 safPickerBusy 并让宿主挂起请求收尾），避免污染后续步骤
    try {
      if (isDocumentsUiResumed()) {
        pressBack();
        await sleep(700);
        if (isDocumentsUiResumed()) { pressBack(); await sleep(600); }
        await sleep(400);
      }
    } catch (_) { /* ignore cleanup errors */ }
    const rec = { id, title, pass: false, ms: Date.now() - t0, details: e && e.details !== undefined ? e.details : null, error: String((e && e.stack) || e).slice(0, 2500) };
    results.tests.push(rec);
    console.log('  FAIL ' + id + ' (' + rec.ms + ' ms): ' + ((e && e.message) || e));
    save();
    return rec;
  }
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
    for (const m of String(w.text || '').matchAll(/未知通道:\s*([a-z0-9-]+(?::[a-z0-9-]+)+)/gi)) set.add(m[1]);
  }
  return [...set];
}

// ---------------------------------------------------------------------------
// DocumentsUI 自动化（adb input + uiautomator dump）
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
    const boundsStr = get('bounds');
    const bm = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(boundsStr);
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
function dumpUiSync() {
  for (let attempt = 0; attempt < 3; attempt++) {
    adb('shell', 'rm', '-f', UI_DUMP_REMOTE);
    const r = adb('shell', 'uiautomator', 'dump', UI_DUMP_REMOTE);
    if (r.ok && /dumped to/i.test(r.out)) {
      try {
        const xml = adbBuffer('exec-out', 'cat', UI_DUMP_REMOTE).toString('utf8');
        if (xml.includes('<hierarchy')) return parseUiXml(xml);
      } catch (_) { /* retry */ }
    }
    execFileSync(process.execPath, ['-e', 'setTimeout(()=>{}, 350)'], { windowsHide: true });
  }
  return [];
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
    } else {
      lastErr = out.slice(0, 200);
    }
  }
  throw new Error('uiautomator dump failed: ' + lastErr);
}
function findNode(nodes, predicate) { return nodes.find(predicate) || null; }
function nodeByText(nodes, text, exact = true) {
  return nodes.find((n) => (exact ? n.text === text : n.text.includes(text)) && n.bounds.x2 > n.bounds.x1) || null;
}
function tapNode(node) { adbOk('shell', 'input', 'tap', String(node.cx), String(node.cy)); }
function tap(x, y) { adbOk('shell', 'input', 'tap', String(x), String(y)); }
function longPress(node) { adbOk('shell', 'input', 'swipe', String(node.cx), String(node.cy), String(node.cx), String(node.cy), '900'); }
function pressBack() { adbOk('shell', 'input', 'keyevent', '4'); }

const FIXTURE_NAMES = ['知识资料-守塔人.txt', '拆书样本-雪夜.txt', '设定笔记-铜镜.md', '资料甲-人物.txt', '资料乙-地理.md', '参考小说-铜镜.epub'];
const OUTPUT_NAMES = ['saf-e2e-合并导出.md', 'saf-e2e-保存.txt', 'saf-e2e-直写.txt'];

function isDownloadsRoot(nodes) {
  const title = nodeByText(nodes, '下载', true);
  const hasFixture = nodes.some((n) => FIXTURE_NAMES.includes(n.text));
  const hasOpenOrSelect = nodes.some((n) => (n.text === '打开' || n.text === '打开文档' || n.text === '选择') && n.bounds.y1 > 1600);
  return !!(title && (hasFixture || hasOpenOrSelect || nodes.some((n) => n.text === '上次修改时间')));
}

async function ensureDownloadsFolder() {
  for (let attempt = 0; attempt < 8; attempt++) {
    const nodes = await dumpUiAsync();
    if (nodes.some((n) => FIXTURE_NAMES.includes(n.text))) return nodes;
    // Drawer open? Look for a drawer item "下载" (x2 <= 600, y > 250)
    const drawerItem = nodes.find((n) => (n.text === '下载' || n.text === 'Downloads') && n.bounds.x2 <= 620 && n.bounds.y1 > 200);
    if (drawerItem) {
      tapNode(drawerItem);
      await sleep(1300);
      continue;
    }
    // Already at 下载 root but list not yet rendered / need refresh
    const titleZh = nodeByText(nodes, '下载', true);
    if (titleZh && titleZh.bounds.y1 < 200) {
      await sleep(900);
      const again = await dumpUiAsync();
      if (again.some((n) => FIXTURE_NAMES.includes(n.text))) return again;
      // scroll down/up a little to trigger redraw
      adbOk('shell', 'input', 'swipe', '540', '1300', '540', '800', '250');
      await sleep(800);
      const afterScroll = await dumpUiAsync();
      if (afterScroll.some((n) => FIXTURE_NAMES.includes(n.text))) return afterScroll;
    }
    // Open drawer via hamburger (content-desc 显示根目录 / Show roots) or fixed top-left area
    const hamburger = nodes.find((n) => n.cls === 'android.widget.ImageButton' && (/显示根目录|Show roots|打开导航/.test(n.desc) || n.bounds.x1 <= 10 && n.bounds.y1 <= 70))
      || nodes.find((n) => /显示根目录|Show roots/.test(n.desc));
    if (hamburger) tapNode(hamburger); else tap(63, 117);
    await sleep(1100);
  }
  throw new Error('无法在 DocumentsUI 中定位「下载」目录');
}

async function findFileNode(name) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const nodes = await dumpUiAsync();
    const node = nodeByText(nodes, name, true) || nodes.find((n) => n.text.startsWith(name));
    if (node) return { node, nodes };
    // try scroll down then up to reveal
    adbOk('shell', 'input', 'swipe', '540', '1500', '540', '700', '280');
    await sleep(900);
  }
  throw new Error('DocumentsUI 中找不到文件: ' + name);
}

async function selectSingleFile(name) {
  await ensureDownloadsFolder();
  const { node } = await findFileNode(name);
  tapNode(node);
  await sleep(1300);
  if (isDocumentsUiResumed()) {
    const nodes = await dumpUiAsync();
    const openBtn = nodes.find((n) => n.text === '打开' && n.bounds.y1 < 260);
    if (openBtn) { tapNode(openBtn); await sleep(1000); }
  }
  await waitAppResumed(12000);
}
async function selectMultipleFiles(names) {
  await ensureDownloadsFolder();
  const first = await findFileNode(names[0]);
  longPress(first.node);
  await sleep(1000);
  let nodes = await dumpUiAsync();
  if (!nodes.some((n) => /已选择|selected/i.test(n.text))) {
    // Some layouts enter selection on first tap; fall back to tap sequence
    tapNode(first.node);
    await sleep(800);
    nodes = await dumpUiAsync();
  }
  for (let i = 1; i < names.length; i++) {
    const { node } = await findFileNode(names[i]);
    tapNode(node);
    await sleep(700);
  }
  nodes = await dumpUiAsync();
  const openBtn = nodes.find((n) => n.text === '打开' && n.bounds.y1 < 260);
  assert(openBtn, '多选后未找到顶部「打开」按钮', nodes.filter((n) => n.text).map((n) => n.text).slice(0, 20));
  tapNode(openBtn);
  await sleep(1000);
  await waitAppResumed(12000);
}
async function pickTreeFolder() {
  const nodes0 = await ensureDownloadsFolder();
  const selectBtn = nodes0.find((n) => n.text === '选择' && n.bounds.y1 > 1500) || nodes0.find((n) => n.text === '选择');
  assert(selectBtn, '目录选择器未找到「选择」按钮', nodes0.filter((n) => n.text).map((n) => n.text).slice(0, 25));
  tapNode(selectBtn);
  await sleep(900);
  await waitAppResumed(12000);
}
async function confirmCreateDocument() {
  const nodes = await dumpUiAsync();
  const saveBtn = nodes.find((n) => (n.text === '保存' || n.text === 'Save') && n.bounds.y1 > 1500)
    || nodes.find((n) => n.text === '保存' || n.text === 'Save');
  assert(saveBtn, '保存对话框未找到「保存」按钮', nodes.filter((n) => n.text).map((n) => n.text).slice(0, 20));
  tapNode(saveBtn);
  await sleep(1000);
  await waitAppResumed(12000);
}

// ---------------------------------------------------------------------------
// 广播 CDP 求值辅助
// ---------------------------------------------------------------------------
let cdp = null;
let pid = '';

function collectFromMark(mark) { return collectFrom(cdp, mark); }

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
        title: document.title, lang: document.documentElement.lang,
        viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
        mobile: shell.getAttribute('data-mobile'), library: shell.getAttribute('data-library'),
        bodyLen: txt.length, bodySample: txt.replace(/\\s+/g, ' ').slice(0, 160),
        bridgeReady: !!(window.__pkBridge && window.__pkBridge.isReady()),
        channels: window.__pkBridge && window.__pkBridge.getNodeInfo() ? window.__pkBridge.getNodeInfo().channels : null,
      };
    })()`);
    return s && s.bridgeReady && s.mobile === 'true' && s.bodyLen > 30 ? s : null;
  }, timeoutMs, 250, 'upstream React mobile shell');
}

async function fireInvoke(key, channel, args, timeoutMs = 180000) {
  const script = `(() => {
    window.__safE2E = window.__safE2E || {};
    window.__safE2E[${JSON.stringify(key)}] = { done: false, at: Date.now() };
    window.__pkBridge.invokeWithTimeout(${timeoutMs}, ${JSON.stringify(channel)}, ...${JSON.stringify(args)})
      .then(function (v) { window.__safE2E[${JSON.stringify(key)}] = { done: true, value: v === undefined ? null : v, at: Date.now() }; },
            function (e) { window.__safE2E[${JSON.stringify(key)}] = { done: true, error: { message: (e && e.message) || String(e), code: e && e.code !== undefined ? e.code : null }, at: Date.now() }; });
    return true;
  })()`;
  await cdp.evalJson(script);
}
async function readResult(key, timeoutMs = 60000, intervalMs = 250) {
  return await waitFor(async () => {
    const r = await cdp.evalJson(`(function () { var s = window.__safE2E && window.__safE2E[${JSON.stringify(key)}]; return s && s.done ? s : null; })()`);
    return r || null;
  }, timeoutMs, intervalMs, 'saf result ' + key);
}
async function invokeHost(channel, ...args) {
  return await cdp.evalJson(`window.aiNovelAPI.invoke(${JSON.stringify(channel)}${args.length ? ', ...' + JSON.stringify(args) : ''})`);
}
async function readDiagnostics() {
  return await cdp.evalJson(`(async () => { const d = await window.aiNovelAPI.invoke('host:diagnostics'); const n = await window.Capacitor.Plugins.PagekinPlatform.getSafState({}); return { saf: d.saf, hostErrors: d.hostErrors, safBridge: window.__pkBridge.saf.stats(), native: { busy: n.busy, persistedPermissions: n.persistedPermissions, grants: n.grants, trees: n.trees } }; })()`);
}
function runAsCat(remotePath) {
  // exec-out 是二进制安全的（adb shell 文本模式会把 LF 改成 CRLF，导致字节数不符）
  return adbBuffer('exec-out', 'run-as', PKG, 'cat', remotePath);
}
function downloadFileBytes(name) {
  return adbBuffer('exec-out', 'cat', DOWNLOAD_DIR + '/' + name);
}
async function waitDownloadEquals(name, expected, timeoutMs = 2500) {
  const start = Date.now();
  let last = null;
  let attempts = 0;
  while (Date.now() - start < timeoutMs) {
    attempts++;
    last = downloadFileBytes(name);
    if (last.equals(expected)) return { attempts, ms: Date.now() - start, bytes: last.length };
    await sleep(attempts < 4 ? 100 : 250);
  }
  const preview = last ? last.subarray(0, 120).toString('utf8') : null;
  throw new Error('下载文件内容不符: ' + name + ' (disk=' + (last ? last.length : -1) + ' expected=' + expected.length + ' preview=' + JSON.stringify(preview) + ')');
}
function downloadExists(name) {
  return adb('shell', 'ls', '-la', DOWNLOAD_DIR + '/' + name).ok;
}
function screencapTo(name) {
  const r = spawnSync(ADB, ['-s', SERIAL, 'exec-out', 'screencap', '-p'], { timeout: 30000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout || r.stdout.length < 2000) return { file: null, bytes: 0, error: String(r.stderr || r.error || 'screencap failed').slice(0, 200) };
  const buf = Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const local = path.join(OUT_DIR, name + '.png');
  fs.writeFileSync(local, buf);
  return { file: name + '.png', bytes: buf.length };
}

// ---------------------------------------------------------------------------
// fixtures（含最小合法 EPUB：stored ZIP）
// ---------------------------------------------------------------------------
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xFF];
  return (crc ^ -1) >>> 0;
}
function buildStoredZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const body = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const crc = crc32(body);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8);      // stored
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    locals.push(local, body);
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(body.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + body.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function buildFixtures() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagekin-saf-e2e-'));
  const files = {
    '知识资料-守塔人.txt': Buffer.from('守塔人姓周，在灯塔守了三十年。\n风暴夜，他把最后一盏灯芯换成了铜镜。\n', 'utf8'),
    '拆书样本-雪夜.txt': Buffer.from('第一章 雪夜\n风雪很大，沈青在渡口拾得一面铜镜。\n第二章 归人\n灯还亮着，镜中多了一道影子。\n', 'utf8'),
    '设定笔记-铜镜.md': Buffer.from('# 设定笔记\n铜镜能照出人的旧名。\n', 'utf8'),
    '资料甲-人物.txt': Buffer.from('沈青：渡口少年，拾得铜镜后能看见旧名。\n', 'utf8'),
    '资料乙-地理.md': Buffer.from('# 地理\n青石渡口位于北境大河转弯处，冬夜常起大雾。\n', 'utf8'),
    '参考小说-铜镜.epub': buildStoredZip([
      { name: 'mimetype', data: 'application/epub+zip' },
      { name: 'META-INF/container.xml', data: '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' },
      { name: 'OEBPS/content.opf', data: '<?xml version="1.0" encoding="UTF-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:pagekin-saf-e2e-epub</dc:identifier><dc:title>铜镜</dc:title><dc:language>zh-CN</dc:language></metadata><manifest><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>' },
      // 章号用第三章：与 txt 的第 1/2 章不冲突（author-manuscript 要求章号唯一）
      { name: 'OEBPS/chapter1.xhtml', data: '<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>铜镜</title></head><body><h1>第三章 铜镜</h1><p>铜镜照出旧名，雪夜归人。</p></body></html>' },
    ]),
  };
  const metas = {};
  for (const [name, buf] of Object.entries(files)) {
    const local = path.join(dir, name);
    fs.writeFileSync(local, buf);
    metas[name] = { local, bytes: buf.length, sha256: sha256(buf) };
  }
  return { dir, metas };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const nonce = Date.now().toString(36).slice(-5);
  const projectName = 'SAF实测作品';
  results.meta.nonce = nonce;
  save();

  // 0. 清理 app 测试数据 + 下载目录旧产物 + 推 fixture
  adb('shell', 'am', 'force-stop', PKG);
  await sleep(500);
  adb('shell', 'pm', 'clear', PKG);
  await sleep(500);
  adbOk('shell', 'run-as', PKG, 'mkdir', '-p', 'files/projects');
  // 清掉旧的手工/上次测试产物，避免 CREATE_DOCUMENT 同名追加或列表遮挡
  for (const old of ['saf-回写测试.md', 'saf-保存测试.md', 'saf导出目录', ...OUTPUT_NAMES, 'saf-e2e-分章']) {
    adb('shell', 'rm', '-rf', DOWNLOAD_DIR + '/' + old);
  }
  const fixtures = buildFixtures();
  results.fixtures = { dir: fixtures.dir, files: Object.fromEntries(Object.entries(fixtures.metas).map(([n, m]) => [n, { bytes: m.bytes, sha256: m.sha256 }])) };
  for (const [name, meta] of Object.entries(fixtures.metas)) {
    const r = adb('push', meta.local, DOWNLOAD_DIR + '/' + name);
    if (!r.ok) throw new Error('push fixture failed: ' + name + ': ' + r.out.slice(0, 200));
  }
  adb('logcat', '-c');

  // 1. boot
  await step('boot.saf_ready', '冷启动：328 通道（305 上游 + 23 host:*）、saf.enabled、PagekinPlatform SAF 方法可用、无异常', async () => {
    const launch = amStartW();
    assert(launch.ok && launch.statusOk, 'am start -W 失败: ' + launch.raw, launch);
    pid = await waitFor(() => getPid() || null, 12000, 100, 'app pid');
    cdp = await attachCdp(pid);
    await waitUpstreamShell(cdp, 25000);
    const r = await cdp.evalJson(`(async () => {
      const info = await window.aiNovelAPI.invoke('host:runtime-info');
      const diag = await window.aiNovelAPI.invoke('host:diagnostics');
      const P = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.PagekinPlatform;
      const native = P && typeof P.getSafState === 'function' ? await P.getSafState({}) : null;
      return {
        channels: { total: info.channels.total, upstream: info.channels.upstream, test: info.channels.test },
        hasNew: ['dialog:select-export-directory','dialog:select-novel-files','fs:grant-read-file','fs:grant-write-file','fs:grant-mkdir','character-avatar:choose'].filter(c => info.channels.upstreamChannels.includes(c)),
        hasProbe: info.channels.testChannels.includes('host:saf-probe'),
        saf: { enabled: diag.saf.enabled, pending: diag.saf.pending },
        native: native ? { busy: native.busy, persisted: (native.persistedPermissions || []).length } : null,
        methods: P ? ['pickFiles','pickDirectory','saveFile','writeTreeFile','createTreeDirectory','writeUriFile','getSafState'].filter(m => typeof P[m] === 'function') : [],
        channelTimeouts: window.__pkBridge.info().channelTimeouts,
        shellMobile: document.querySelector('.stage-shell')?.getAttribute('data-mobile'),
        body: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 120),
      };
    })()`);
    assert(r.channels.total === EXPECTED.total && r.channels.upstream === EXPECTED.upstream && r.channels.test === EXPECTED.test, '通道数应为 328=305+23', r.channels);
    assert(r.hasNew.length === 6 && r.hasProbe, 'P2-11 通道缺失', r);
    assert(r.saf.enabled === true && r.saf.pending === 0, 'diagnostics.saf 异常', r.saf);
    assert(r.native && r.native.busy === false, '原生 getSafState 异常', r.native);
    assert(r.methods.length === 7, 'PagekinPlatform SAF 方法不齐', r.methods);
    assert(r.channelTimeouts && r.channelTimeouts['dialog:select-*'] >= 600000, 'dialog:select-* 长超时未设置', r.channelTimeouts);
    assert(r.shellMobile === 'true', '上游移动壳未渲染', r);
    const errs = collectFrom(cdp, 0);
    assert(errs.exceptions.length === 0, '启动异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    return { channels: r.channels, hasNew: r.hasNew, saf: r.saf, native: r.native, methods: r.methods };
  });

  // 2. fixtures
  await step('fixtures.push_verify', '推送中文名 fixture（.txt/.md/.epub）到 /sdcard/Download 并校验设备端 sha256 与内容字节', async () => {
    const out = [];
    for (const [name, meta] of Object.entries(fixtures.metas)) {
      const onDevice = downloadFileBytes(name);
      assert(onDevice.length === meta.bytes && sha256(onDevice) === meta.sha256, 'fixture 字节不一致: ' + name, { local: meta.bytes, device: onDevice.length });
      out.push({ name, bytes: onDevice.length });
    }
    assert(out.length === 6, 'fixture 数量不符');
    results.fixtures.verified = out;
    return out;
  });

  // 3. knowledge single pick
  await step('dialog.select_knowledge_files.single', '真实 React 调用链：dialog:select-knowledge-files → 系统 DocumentsUI（com.android.documentsui）单选 知识资料-守塔人.txt → grant；fs:grant-read-file 内容/暂存文件字节一致；单次授权', async () => {
    const mark = cdp.events.length;
    await fireInvoke('kbSingle', 'dialog:select-knowledge-files', [], 180000);
    const fg = await waitDocumentsUi(12000);
    results.meta.documentsUiPackage = fg.pkg;
    assert(/documentsui/i.test(fg.pkg), '前台不是 DocumentsUI: ' + fg.pkg, fg);
    const shotDoc = screencapTo('saf-e2e-documentsui');
    await selectSingleFile('知识资料-守塔人.txt');
    const res = await readResult('kbSingle', 20000);
    assert(!res.error, 'dialog:select-knowledge-files 失败: ' + JSON.stringify(res.error), res);
    const grants = res.value;
    assert(Array.isArray(grants) && grants.length === 1, '单选应返回 1 个 grant', grants);
    assert(/^[0-9a-f-]{36}$/.test(grants[0].grantId), 'grantId 非 uuid', grants[0]);
    assert(grants[0].displayName === '知识资料-守塔人.txt', 'displayName 不符', grants[0]);
    const read1 = await invokeHost('fs:grant-read-file', grants[0].grantId);
    const expected = fixtures.metas['知识资料-守塔人.txt'];
    const expectedText = fs.readFileSync(expected.local, 'utf8');
    assert(read1 && read1.success === true && read1.content === expectedText, 'fs:grant-read-file 内容不符', read1);
    const diag = await readDiagnostics();
    const pick = diag.saf.lastPick;
    assert(pick && pick.kind === 'pickFiles' && pick.canceled === false && pick.multiple === true && pick.count === 1, 'saf.lastPick 异常', pick);
    const stagedPath = pick.files[0].path;
    assert(stagedPath.startsWith('/data/data/com.pagekin.shutong/files/saf-inbox/'), '暂存路径不在应用私有 saf-inbox: ' + stagedPath);
    assert(String(pick.files[0].uri).startsWith('content://'), 'URI 缺失', pick.files[0]);
    const stagedBytes = runAsCat(stagedPath);
    assert(stagedBytes.length === expected.bytes && sha256(stagedBytes) === expected.sha256, '暂存文件字节与 fixture 不一致', { staged: stagedBytes.length, expected: expected.bytes });
    assert(diag.saf.requests >= 1 && diag.saf.ok >= 1 && diag.saf.pending === 0, 'diagnostics.saf 计数异常', diag.saf);
    const read2 = await invokeHost('fs:grant-read-file', grants[0].grantId);
    assert(read2 && read2.success === false && read2.failure && read2.failure.code === 'EXTERNAL_FILE_GRANT_EXPIRED', 'grant 应单次使用（第二次应过期）', read2);
    const readUnknown = await invokeHost('fs:grant-read-file', '00000000-0000-4000-8000-000000000000');
    assert(readUnknown && readUnknown.success === false && readUnknown.failure.code === 'EXTERNAL_FILE_GRANT_EXPIRED', '未知 grant 应返回过期失败', readUnknown);
    const errs = collectFromMark(mark);
    assert(errs.exceptions.length === 0 && errs.consoleErrors.length === 0, '单选流程异常', errs);
    return {
      grant: grants[0], stagedPath, stagedBytes: stagedBytes.length, uri: pick.files[0].uri,
      read: { success: read1.success, chars: read1.content.length }, reuse: read2.failure.code, documentsUi: fg.pkg, documentsUiShot: shotDoc,
      saf: { requests: diag.saf.requests, ok: diag.saf.ok, canceled: diag.saf.canceled, timeouts: diag.saf.timeouts },
    };
  });

  // 4. knowledge multi pick
  await step('dialog.select_knowledge_files.multi', '真实 DocumentsUI 长按多选 资料甲-人物.txt + 资料乙-地理.md → 1 次选择返回 2 个 grant（同一 saf-inbox 会话），各自 fs:grant-read-file 内容一致', async () => {
    const mark = cdp.events.length;
    await fireInvoke('kbMulti', 'dialog:select-knowledge-files', [], 180000);
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), '前台不是 DocumentsUI', fg);
    await selectMultipleFiles(['资料甲-人物.txt', '资料乙-地理.md']);
    const res = await readResult('kbMulti', 20000);
    assert(!res.error, '多选调用失败: ' + JSON.stringify(res.error), res);
    const grants = res.value;
    assert(Array.isArray(grants) && grants.length === 2, '多选应返回 2 个 grant', grants);
    const names = grants.map((g) => g.displayName).sort();
    assert(names.join(',') === ['资料甲-人物.txt', '资料乙-地理.md'].sort().join(','), '多选 displayName 不符', names);
    const contents = {};
    const paths = [];
    for (const g of grants) {
      const read = await invokeHost('fs:grant-read-file', g.grantId);
      assert(read && read.success === true, '多选 grant 读取失败: ' + g.displayName, read);
      const expectedText = fs.readFileSync(fixtures.metas[g.displayName].local, 'utf8');
      assert(read.content === expectedText, '多选内容不符: ' + g.displayName);
      contents[g.displayName] = read.content.length;
    }
    const diag = await readDiagnostics();
    const pick = diag.saf.lastPick;
    assert(pick && pick.kind === 'pickFiles' && pick.count === 2 && pick.multiple === true, '多选 lastPick 异常', pick);
    for (const f of pick.files) {
      paths.push(f.path);
      assert(f.path.startsWith('/data/data/com.pagekin.shutong/files/saf-inbox/'), '多选暂存路径异常: ' + f.path);
      const b = runAsCat(f.path);
      const expected = fixtures.metas[f.name];
      assert(b.length === expected.bytes && sha256(b) === expected.sha256, '多选暂存字节不符: ' + f.name);
    }
    const sessions = new Set(paths.map((p) => p.split('/')[p.split('/').length - 2]));
    assert(sessions.size === 1, '多选文件应落在同一 saf-inbox 会话目录', paths);
    const errs = collectFromMark(mark);
    assert(errs.exceptions.length === 0 && errs.consoleErrors.length === 0, '多选流程异常', errs);
    return { grants: grants.map((g) => g.displayName), session: [...sessions][0], paths, contents };
  });

  // 5. select-folder real SAF + create/open project
  let projectState = null;
  await step('dialog.select_folder.real_saf_project', 'dialog:select-folder(project-create) → DocumentsUI 目录树选「下载」→ {grantId, displayName}；diagnostics 记录 treeUri/persisted/暂存目录；project:create + project:open 成功', async () => {
    const mark = cdp.events.length;
    await invokeHost('host:ping');
    await fireInvoke('folderGrant', 'dialog:select-folder', ['project-create'], 180000);
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), '前台不是 DocumentsUI', fg);
    await pickTreeFolder();
    const res = await readResult('folderGrant', 20000);
    assert(!res.error, 'dialog:select-folder 失败: ' + JSON.stringify(res.error), res);
    const grant = res.value;
    assert(grant && /^[0-9a-f-]{36}$/.test(grant.grantId), '目录 grant 缺失', grant);
    assert(grant.displayName === '下载', '目录 displayName 应为暂存目录名「下载」，实际 ' + grant.displayName, grant);
    const diag = await readDiagnostics();
    const pick = diag.saf.lastPick;
    assert(pick && pick.kind === 'pickDirectory' && pick.canceled === false, 'lastPick 非 pickDirectory', pick);
    assert(/^content:\/\/.*\/tree\//.test(pick.treeUri || ''), 'treeUri 非 content tree URI', pick.treeUri);
    assert(pick.persisted === true, '目录树未取得持久化权限', pick);
    assert(String(pick.directoryPath).startsWith('/data/data/com.pagekin.shutong/files/saf-trees/'), '暂存目录不在 saf-trees', pick.directoryPath);
    assert(pick.copiedFiles >= 6 && pick.truncated !== true, '目录树内容未复制齐全', pick);
    const g = diag.saf.grants.find((x) => x.grantId === grant.grantId);
    assert(g && g.kind === 'project-folder' && g.treeUri === pick.treeUri, 'grant→tree 映射缺失', g);
    const nativeState = diag.native;
    const persistedHit = (nativeState.persistedPermissions || []).some((p) => p.uri === pick.treeUri && p.read && p.write);
    assert(persistedHit, '原生 persistedPermissions 未记录读写权限', nativeState.persistedPermissions);

    const created = await invokeHost('project:create', {
      name: projectName, parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN',
    }, 'req-saf-create-' + nonce, null);
    assert(created && created.success === true, 'project:create 失败', created);
    assert(String(created.projectPath).startsWith(pick.directoryPath + '/'), '项目不在暂存目录下', { projectPath: created.projectPath, staged: pick.directoryPath });
    const opened = await invokeHost('project:open', created.projectPath, 'req-saf-open-' + nonce);
    assert(opened && opened.success === true && opened.project && opened.project.name === projectName, 'project:open 失败', opened);
    const ctx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
    projectState = { grantId: grant.grantId, stagedRoot: pick.directoryPath, treeUri: pick.treeUri, projectPath: created.projectPath, ctx };
    // project:open 会读规范 manifest（.ai-novel/project.json）——确认它确实由宿主创建在暂存目录
    const manifestLs = adbOk('shell', 'run-as', PKG, 'ls', created.projectPath + '/.ai-novel');
    assert(manifestLs.includes('project.json'), '暂存目录缺少 .ai-novel/project.json', manifestLs.slice(0, 200));
    const errs = collectFromMark(mark);
    assert(errs.exceptions.length === 0 && errs.consoleErrors.length === 0, '目录选择流程异常', errs);
    return {
      grant, treeUri: pick.treeUri, persisted: pick.persisted, stagedRoot: pick.directoryPath,
      copiedFiles: pick.copiedFiles, copiedBytes: pick.copiedBytes, projectPath: created.projectPath,
      projectId: opened.project.id, leaseId: opened.project.sessionLease ? 'set' : null,
    };
  });

  // 6. select-novel-files single txt
  await step('dialog.select_novel_files.single_txt', 'dialog:select-novel-files（author-manuscript 结构化请求）→ DocumentsUI 选 拆书样本-雪夜.txt → import-controller 返回 success+inspection（2 章：雪夜/归人）', async () => {
    const mark = cdp.events.length;
    assert(projectState, '缺少 projectState');
    const pp = projectState.projectPath;
    const ctx = projectState.ctx;
    const request = { runId: 'saf-e2e-novel-' + nonce, purpose: 'author-manuscript', locale: 'zh-CN', expectedProjectPath: pp };
    await fireInvoke('novelSingle', 'dialog:select-novel-files', [request, ctx], 180000);
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), '前台不是 DocumentsUI', fg);
    await selectSingleFile('拆书样本-雪夜.txt');
    const res = await readResult('novelSingle', 30000);
    assert(!res.error, 'dialog:select-novel-files 失败: ' + JSON.stringify(res.error), res);
    const v = res.value;
    assert(v && v.success === true && v.inspection, '未返回 success+inspection', v);
    assert(v.inspection.purpose === 'author-manuscript' && v.inspection.sourceCount === 1, 'inspection 基本字段异常', v.inspection);
    assert(v.inspection.sourceDisplayNames[0] === '拆书样本-雪夜.txt', 'sourceDisplayNames 不符', v.inspection.sourceDisplayNames);
    assert(v.inspection.chapterCount === 2, '应拆出 2 章，实际 ' + v.inspection.chapterCount, v.inspection);
    // 上游 ImportChapterPreview 契约：{ number, title, wordCount }（不返回全文，全文由暂存文件/后续导入消费）
    assert(v.inspection.preview[0].title === '雪夜' && v.inspection.preview[1].title === '归人', '章节标题不符', v.inspection.preview.map((p) => p.title));
    assert(v.inspection.preview[0].number === 1 && v.inspection.preview[1].number === 2, '章节号不符', v.inspection.preview);
    assert(v.inspection.preview[0].wordCount > 0 && v.inspection.preview[1].wordCount > 0 && v.inspection.totalWords >= 20, '章节字数异常', v.inspection.preview);
    // totalBytes = 拆章后正文内容的 UTF-8 字节数（章节标题行不重复计入）
    const expectedBodyBytes = Buffer.byteLength('风雪很大，沈青在渡口拾得一面铜镜。', 'utf8') + Buffer.byteLength('灯还亮着，镜中多了一道影子。', 'utf8');
    assert(v.inspection.totalBytes === expectedBodyBytes, 'inspection.totalBytes 应等于拆章后正文字节数', { totalBytes: v.inspection.totalBytes, expected: expectedBodyBytes });
    const diag = await readDiagnostics();
    assert(diag.saf.lastPick && diag.saf.lastPick.kind === 'pickFiles' && diag.saf.lastPick.count === 1, 'lastPick 异常', diag.saf.lastPick);
    const staged = diag.saf.lastPick.files[0];
    assert(staged.path.startsWith('/data/data/com.pagekin.shutong/files/saf-inbox/'), '暂存路径异常', staged.path);
    const bytes = runAsCat(staged.path);
    const expected = fixtures.metas['拆书样本-雪夜.txt'];
    assert(bytes.length === expected.bytes && sha256(bytes) === expected.sha256, 'novel 暂存字节不符');
    const errs = collectFromMark(mark);
    assert(errs.exceptions.length === 0 && errs.consoleErrors.length === 0, 'novel 导入流程异常', errs);
    return { input: 'author-manuscript', sourceCount: 1, chapterCount: 2, preview: v.inspection.preview, totalWords: v.inspection.totalWords, totalBytes: v.inspection.totalBytes, stagedPath: staged.path };
  });

  // 7. select-novel-files multi txt+epub
  await step('dialog.select_novel_files.multi_txt_epub', 'dialog:select-novel-files 多选 参考小说-铜镜.epub + 拆书样本-雪夜.txt → 二进制 epub 暂存可读 + 共 3 章（铜镜/雪夜/归人）', async () => {
    const mark = cdp.events.length;
    assert(projectState, '缺少 projectState');
    const pp = projectState.projectPath;
    const ctx = projectState.ctx;
    const request = { runId: 'saf-e2e-novel-multi-' + nonce, purpose: 'author-manuscript', locale: 'zh-CN', expectedProjectPath: pp };
    await fireInvoke('novelMulti', 'dialog:select-novel-files', [request, ctx], 180000);
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), '前台不是 DocumentsUI', fg);
    await selectMultipleFiles(['拆书样本-雪夜.txt', '参考小说-铜镜.epub']);
    const res = await readResult('novelMulti', 30000);
    assert(!res.error, 'dialog:select-novel-files 多选失败: ' + JSON.stringify(res.error), res);
    const v = res.value;
    assert(v && v.success === true && v.inspection, '多文件未返回 success+inspection: ' + JSON.stringify(v).slice(0, 400), v);
    assert(v.inspection.sourceCount === 2, 'sourceCount 应为 2，实际 ' + v.inspection.sourceCount, v.inspection);
    const names = v.inspection.sourceDisplayNames.slice().sort();
    assert(names.join(',') === ['参考小说-铜镜.epub', '拆书样本-雪夜.txt'].sort().join(','), 'sourceDisplayNames 不符', v.inspection.sourceDisplayNames);
    assert(v.inspection.chapterCount === 3, '应共 3 章（2 txt + 1 epub），实际 ' + v.inspection.chapterCount, v.inspection);
    const titles = v.inspection.preview.map((p) => p.title);
    assert(titles.includes('雪夜') && titles.includes('归人') && titles.some((t) => t.includes('铜镜')), '章节标题不符: ' + JSON.stringify(titles), titles);
    const numbers = v.inspection.preview.map((p) => p.number).sort((a, b) => a - b).join(',');
    assert(numbers === '1,2,3', '章节号应为 1,2,3（txt 1/2 + epub 3），实际 ' + numbers, v.inspection.preview);
    assert(v.inspection.totalWords >= 30, 'totalWords 异常', v.inspection.totalWords);
    const diag = await readDiagnostics();
    const pick = diag.saf.lastPick;
    assert(pick && pick.kind === 'pickFiles' && pick.count === 2, '多选 lastPick 异常', pick);
    const epubFile = pick.files.find((f) => f.name === '参考小说-铜镜.epub');
    assert(epubFile, 'lastPick 缺少 epub 文件', pick.files.map((f) => f.name));
    const epubBytes = runAsCat(epubFile.path);
    const expectedEpub = fixtures.metas['参考小说-铜镜.epub'];
    assert(epubBytes.length === expectedEpub.bytes && sha256(epubBytes) === expectedEpub.sha256, 'epub 暂存字节与 fixture 不一致', { got: epubBytes.length, expected: expectedEpub.bytes });
    const errs = collectFromMark(mark);
    assert(errs.exceptions.length === 0 && errs.consoleErrors.length === 0, 'novel 多选流程异常', errs);
    return { sourceCount: 2, chapterCount: 3, preview: v.inspection.preview, totalWords: v.inspection.totalWords, epubBytes: epubBytes.length, epubUri: epubFile.uri };
  });

  // 8. cancel + timeout + late response
  await step('dialog.cancel_timeout_recover', '取消：DocumentsUI 返回键 → dialog:select-knowledge-files 返回 null、宿主不挂起；超时：host:saf-probe timeoutMs=2500 → SAF_BRIDGE_TIMEOUT，迟到的 saf:response 被丢弃、pending 归零、后续通道正常', async () => {
    await fireInvoke('kbCancel', 'dialog:select-knowledge-files', [], 60000);
    await waitDocumentsUi(12000);
    await sleep(500);
    pressBack();
    await waitAppResumed(10000);
    const res = await readResult('kbCancel', 15000);
    assert(!res.error, '取消调用不应报错: ' + JSON.stringify(res.error), res);
    assert(res.value === null, '取消应返回 null（上游 controller 约定），实际 ' + JSON.stringify(res.value), res.value);
    let diag = await readDiagnostics();
    assert(diag.saf.canceled >= 1 && diag.saf.pending === 0, '取消后 diagnostics.saf 异常', diag.saf);
    assert(diag.saf.lastAction === 'pickFiles:canceled' || diag.saf.lastAction === 'pickFiles:ok', 'lastAction 异常: ' + diag.saf.lastAction, diag.saf);
    const beforeTimeouts = diag.saf.timeouts;
    const beforeLate = diag.saf.lateResponses;
    // timeout：请求 2.5s 超时，但不去操作 DocumentsUI；宿主超时后按返回键让原生迟到返回 canceled
    await fireInvoke('timeoutProbe', 'host:saf-probe', [{ action: 'pickFiles', params: { mimeTypes: ['*/*'], multiple: false, title: '超时探测' }, timeoutMs: 2500 }], 15000);
    await waitDocumentsUi(10000);
    const tRes = await readResult('timeoutProbe', 15000);
    assert(!tRes.error, '超时探测不应抛错: ' + JSON.stringify(tRes.error), tRes);
    assert(tRes.value && tRes.value.ok === false && tRes.value.error && tRes.value.error.code === 'SAF_BRIDGE_TIMEOUT', '应返回 SAF_BRIDGE_TIMEOUT', tRes.value);
    assert(isDocumentsUiResumed(), '超时后 DocumentsUI 应仍在前台（原生侧尚未回调）');
    await sleep(400);
    pressBack();
    await waitAppResumed(10000);
    await sleep(1500);
    diag = await readDiagnostics();
    assert(diag.saf.timeouts >= beforeTimeouts + 1, 'timeouts 未增加', { before: beforeTimeouts, after: diag.saf.timeouts });
    assert(diag.saf.lateResponses >= beforeLate + 1, '迟到响应未被丢弃计数', { before: beforeLate, after: diag.saf.lateResponses });
    assert(diag.saf.pending === 0, 'pending 未归零', diag.saf.pending);
    assert(diag.native.busy === false, '原生 safPickerBusy 未释放', diag.native.busy);
    const ping = await invokeHost('host:ping');
    assert(ping && ping.ok === true, '超时后后续通道异常', ping);
    const ev = await invokeHost('host:echo', 'after-timeout');
    assert(ev === 'after-timeout', 'echo 异常', ev);
    return {
      cancel: { result: res.value, canceledCount: diag.saf.canceled },
      timeout: { code: tRes.value.error.code, timeouts: diag.saf.timeouts, lateResponses: diag.saf.lateResponses, hostErrorsTail: diag.hostErrors.slice(-2) },
      pending: diag.saf.pending, nativeBusy: diag.native.busy, afterPing: ping.ok,
    };
  });

  // 9. export directory grant
  let exportState = null;
  await step('dialog.select_export_directory.real_saf', 'dialog:select-export-directory → DocumentsUI 目录树选「下载」→ {grantId, displayName}；diagnostics 记录 export-directory grant + treeUri/persisted', async () => {
    const mark = cdp.events.length;
    await fireInvoke('exportDir', 'dialog:select-export-directory', [], 180000);
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), '前台不是 DocumentsUI', fg);
    await pickTreeFolder();
    const res = await readResult('exportDir', 20000);
    assert(!res.error, 'dialog:select-export-directory 失败: ' + JSON.stringify(res.error), res);
    const grant = res.value;
    assert(grant && /^[0-9a-f-]{36}$/.test(grant.grantId), '导出目录 grant 缺失', grant);
    assert(grant.displayName === '下载', 'displayName 应为「下载」', grant);
    const diag = await readDiagnostics();
    const pick = diag.saf.lastPick;
    assert(pick && pick.kind === 'pickDirectory' && /^content:\/\/.*\/tree\//.test(pick.treeUri), 'lastPick 异常', pick);
    const g = diag.saf.grants.find((x) => x.grantId === grant.grantId);
    assert(g && g.kind === 'export-directory' && g.treeUri === pick.treeUri, 'export-directory grant 映射缺失', g);
    exportState = { grantId: grant.grantId, treeUri: pick.treeUri, stagedRoot: pick.directoryPath };
    const errs = collectFromMark(mark);
    assert(errs.exceptions.length === 0 && errs.consoleErrors.length === 0, '导出目录选择异常', errs);
    return { grant, treeUri: pick.treeUri, stagedRoot: pick.directoryPath, persisted: pick.persisted, copiedFiles: pick.copiedFiles };
  });

  // 10. fs:grant-* writes mirror to /sdcard/Download
  await step('fs.grant_write_mirror_download', 'fs:grant-write-file / fs:grant-mkdir → 暂存写入并回写真实 /sdcard/Download：合并文件、分章嵌套文件、覆盖写（截断）、越权路径拒绝、过期/未知 grant 失败', async () => {
    assert(exportState, '缺少 exportState');
    const grantId = exportState.grantId;
    const mergedPath = 'saf-e2e-合并导出.md';
    const mergedContent = '# SAF实测作品\n\n> 仙侠 · 青年\n\n---\n\n第一章 雪夜\n风雪很大，沈青拾得铜镜。\n';
    const w1 = await invokeHost('fs:grant-write-file', grantId, mergedPath, mergedContent);
    assert(w1 && w1.success === true, '合并导出写入失败', w1);
    const onDisk1 = await waitDownloadEquals(mergedPath, Buffer.from(mergedContent, 'utf8'));

    const dirName = 'saf-e2e-分章';
    const mk = await invokeHost('fs:grant-mkdir', grantId, dirName);
    assert(mk && mk.success === true, 'fs:grant-mkdir 失败', mk);
    assert(adb('shell', 'ls', '-d', DOWNLOAD_DIR + '/' + dirName).ok, '分章目录未出现在 /sdcard/Download');

    const nestedPath = dirName + '/第 1 章.md';
    const nestedContent = '# 第 1 章 雪夜\n\n风雪很大，沈青在渡口拾得一面铜镜。\n';
    const w2 = await invokeHost('fs:grant-write-file', grantId, nestedPath, nestedContent);
    assert(w2 && w2.success === true, '嵌套导出写入失败', w2);
    const onDisk2 = await waitDownloadEquals(nestedPath, Buffer.from(nestedContent, 'utf8'));

    // 覆盖写（更短内容，验证截断）
    const shorter = '# 雪夜（二版）\n\n改稿。\n';
    const w3 = await invokeHost('fs:grant-write-file', grantId, nestedPath, shorter);
    assert(w3 && w3.success === true, '覆盖写失败', w3);
    const onDisk3 = await waitDownloadEquals(nestedPath, Buffer.from(shorter, 'utf8'));

    // 顶层文件覆盖写
    const mergedV2 = '# SAF实测作品 v2\n\n修订导语。\n';
    const w4 = await invokeHost('fs:grant-write-file', grantId, mergedPath, mergedV2);
    assert(w4 && w4.success === true, '顶层覆盖写失败', w4);
    await waitDownloadEquals(mergedPath, Buffer.from(mergedV2, 'utf8'));

    // 越权相对路径被上游授权服务拒绝（不会触发回写）
    const traversal = await invokeHost('fs:grant-write-file', grantId, '../saf-e2e-逃逸.md', 'x');
    assert(traversal && traversal.success === false && traversal.failure && traversal.failure.code === 'EXTERNAL_FILE_GRANT_PATH_INVALID', '越权路径应被拒绝', traversal);
    assert(!downloadExists('../saf-e2e-逃逸.md'), '越权文件不应存在');

    // 未知/过期 grant
    const bogus = await invokeHost('fs:grant-write-file', '00000000-0000-4000-8000-000000000000', 'x.md', 'x');
    assert(bogus && bogus.success === false && bogus.failure && bogus.failure.code === 'EXTERNAL_FILE_GRANT_EXPIRED', '未知 grant 应返回过期失败', bogus);
    const bogusMkdir = await invokeHost('fs:grant-mkdir', '00000000-0000-4000-8000-000000000000', 'x');
    assert(bogusMkdir && bogusMkdir.success === false && bogusMkdir.failure.code === 'EXTERNAL_FILE_GRANT_EXPIRED', '未知 grant mkdir 应返回过期失败', bogusMkdir);

    // 原生 writeTreeFile 错误路径（无效 treeUri → 明确错误码）
    const badTree = await invokeHost('host:saf-probe', { action: 'writeTreeFile', params: { treeUri: 'content://pagekin.invalid/tree/none', relativePath: 'x.md', content: 'x' }, timeoutMs: 15000 });
    assert(badTree && badTree.ok === false && badTree.error && typeof badTree.error.code === 'string' && badTree.error.code.length > 0, '无效 treeUri 应返回明确错误', badTree);

    const diag = await readDiagnostics();
    assert(diag.saf.pending === 0, '写回后 pending 非 0');
    assert((diag.saf.grants || []).some((g) => g.grantId === grantId && g.kind === 'export-directory'), 'grant 映射丢失');
    return {
      merged: { path: DOWNLOAD_DIR + '/' + mergedPath, bytes: onDisk1.bytes, firstReadAttempts: onDisk1.attempts, firstReadMs: onDisk1.ms, overwrittenBytes: downloadFileBytes(mergedPath).length },
      nested: { path: DOWNLOAD_DIR + '/' + nestedPath, bytes: onDisk2.bytes, overwrittenBytes: onDisk3.bytes },
      mkdir: dirName, traversal: traversal.failure.code, bogus: bogus.failure.code, badTree: badTree.error,
      grantStats: { requests: diag.saf.requests, ok: diag.saf.ok, errors: diag.saf.errors },
    };
  });

  // 11. saveFile / writeUriFile
  await step('save_file.defer_and_direct', 'saveFile(defer:true) → DocumentsUI CREATE_DOCUMENT 保存 saf-e2e-保存.txt → writeUriFile 写入 → /sdcard/Download 内容一致；saveFile(content) 直写 saf-e2e-直写.txt 内容一致', async () => {
    const mark = cdp.events.length;
    await fireInvoke('saveDefer', 'host:saf-probe', [{ action: 'saveFile', params: { suggestedName: 'saf-e2e-保存.txt', mimeType: 'text/plain', defer: true }, timeoutMs: 120000 }], 180000);
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), '前台不是 DocumentsUI', fg);
    let nodes = await dumpUiAsync();
    // CREATE_DOCUMENT 可能停在最近/下载；若不在下载，先导航（文件名输入框在底部保留）
    if (!nodes.some((n) => n.text === 'saf-e2e-保存.txt' || /saf-e2e-保存/.test(n.text))) {
      await ensureDownloadsFolder();
    }
    await confirmCreateDocument();
    const r1 = await readResult('saveDefer', 20000);
    assert(!r1.error, 'saveFile defer 失败: ' + JSON.stringify(r1.error), r1);
    assert(r1.value && r1.value.ok === true && r1.value.result && r1.value.result.deferred === true, 'saveFile defer 返回异常', r1.value);
    const saved = r1.value.result;
    assert(saved.canceled === false && saved.bytes === 0 && String(saved.uri).startsWith('content://'), 'deferred 结果字段异常', saved);
    assert(downloadExists('saf-e2e-保存.txt'), '创建文档后 /sdcard/Download 未出现 saf-e2e-保存.txt');
    const content = '通过 writeUriFile 写入的最终内容。\n第二行。\n';
    const w = await invokeHost('host:saf-probe', { action: 'writeUriFile', params: { uri: saved.uri, content }, timeoutMs: 30000 });
    assert(w && w.ok === true && w.result && w.result.ok === true && w.result.bytes === Buffer.byteLength(content), 'writeUriFile 失败', w);
    const disk = await waitDownloadEquals('saf-e2e-保存.txt', Buffer.from(content, 'utf8'));

    // direct content mode
    await fireInvoke('saveDirect', 'host:saf-probe', [{ action: 'saveFile', params: { suggestedName: 'saf-e2e-直写.txt', mimeType: 'text/plain', content: '直写内容-中文。' }, timeoutMs: 120000 }], 180000);
    const fg2 = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg2.pkg), '前台不是 DocumentsUI', fg2);
    await confirmCreateDocument();
    const r2 = await readResult('saveDirect', 20000);
    assert(!r2.error, 'saveFile content 失败: ' + JSON.stringify(r2.error), r2);
    assert(r2.value.ok === true && r2.value.result.saved === true && r2.value.result.bytes === Buffer.byteLength('直写内容-中文。'), 'saveFile content 返回异常', r2.value);
    await waitDownloadEquals('saf-e2e-直写.txt', Buffer.from('直写内容-中文。', 'utf8'));
    const errs = collectFromMark(mark);
    assert(errs.exceptions.length === 0 && errs.consoleErrors.length === 0, 'saveFile 流程异常', errs);
    return {
      defer: { uri: saved.uri, name: saved.name, bytesAfterWrite: w.result.bytes, path: DOWNLOAD_DIR + '/saf-e2e-保存.txt' },
      direct: { bytes: r2.value.result.bytes, path: DOWNLOAD_DIR + '/saf-e2e-直写.txt' },
    };
  });

  // 12. real React UI: reload -> continue writing -> resource sheet -> knowledge -> import via real SAF
  await step('real_ui.knowledge_import', '真实 React UI 路径：reload 重连 → 继续写作（SAF实测作品）→ 作品资料 → 知识库 → 导入创作资料 → DocumentsUI 选 知识资料-守塔人.txt → 「创作资料 1」「知识资料-守塔人」、工作流「导入创作资料 已完成」、0 异常/0 console.error/0 未知通道', async () => {
    // page reload: bridge-shim sends ipc:handshake, host answers bridge:ready(handshake)
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(1200);
    const shell = await waitUpstreamShell(cdp, 30000);
    assert(shell.bridgeReady === true, 'reload 后桥接未重新就绪', shell);
    const mark = cdp.events.length;
    // wait library + our project
    await waitFor(async () => await cdp.evalJson(`(document.body.innerText || '').includes(${JSON.stringify(projectName)})`), 15000, 300, 'library shows project ' + projectName);
    const enter = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const btn = Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').includes('继续写作'));
      if (!btn) return { error: 'no 继续写作 button', body: (document.body.innerText || '').slice(0, 300) };
      btn.click();
      await sleep(2500);
      const topbar = (document.querySelector('.pk-m-topbar')?.innerText || '').replace(/\\s+/g, ' ');
      return { topbar, body: (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 260), hasRef: !!document.querySelector('button[aria-label="作品资料"]') };
    })()`);
    assert(!enter.error, '进入作品失败: ' + JSON.stringify(enter), enter);
    assert(enter.topbar.includes(projectName) && enter.hasRef, '未进入 SAF实测作品 工作区', enter);
    const openKb = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const txt = (el) => (el ? (el.innerText || '') : '').replace(/\\s+/g, ' ').trim();
      const ref = document.querySelector('button[aria-label="作品资料"]');
      if (!ref) return { error: 'no ref button' };
      ref.click();
      await sleep(900);
      const sheet = document.querySelector('.pk-m-sheet');
      const kb = sheet && Array.from(sheet.querySelectorAll('button')).find(b => txt(b).includes('知识库'));
      if (!kb) return { error: 'no 知识库 item', items: sheet ? Array.from(sheet.querySelectorAll('button')).map(b => txt(b)) : null };
      kb.click();
      await sleep(1800);
      const importBtn = Array.from(document.querySelectorAll('button')).find(b => txt(b).includes('导入创作资料'));
      return { body: txt(document.body).slice(0, 500), hasImport: !!importBtn };
    })()`);
    assert(!openKb.error && openKb.hasImport, '知识库页面未就绪: ' + JSON.stringify(openKb), openKb);
    // click 导入创作资料 (fire and forget; React invokes dialog:select-knowledge-files)
    await cdp.evalJson(`(() => { const txt = (el) => (el ? (el.innerText || '') : '').replace(/\\s+/g, ' ').trim(); const btn = Array.from(document.querySelectorAll('button')).find(b => txt(b).includes('导入创作资料')); if (!btn) return false; btn.click(); return true; })()`);
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), '真实 UI 点击后前台不是 DocumentsUI: ' + fg.pkg, fg);
    await selectSingleFile('知识资料-守塔人.txt');
    // wait for UI to reflect imported material
    const imported = await waitFor(async () => {
      const s = await cdp.evalJson(`(() => {
        const txt = (el) => (el ? (el.innerText || '') : '').replace(/\\s+/g, ' ').trim();
        const body = txt(document.body);
        const ok = body.includes('知识资料-守塔人') && /创作资料\\s*1/.test(body);
        return ok ? { body: body.slice(0, 1200), buttons: Array.from(document.querySelectorAll('button')).map(b => txt(b)).filter(Boolean).slice(0, 30) } : null;
      })()`);
      return s;
    }, 25000, 400, 'knowledge import reflected in UI');
    // dismiss extraction prompt if present (取消)
    const dismissed = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const txt = (el) => (el ? (el.innerText || '') : '').replace(/\\s+/g, ' ').trim();
      const cancelBtn = Array.from(document.querySelectorAll('button')).find(b => txt(b) === '取消');
      if (cancelBtn) { cancelBtn.click(); await sleep(1200); }
      return {
        cancelClicked: !!cancelBtn,
        body: txt(document.body).slice(0, 900),
        buttons: Array.from(document.querySelectorAll('button')).map(b => txt(b)).filter(Boolean).slice(0, 25),
      };
    })()`);
    assert(/资料已存进这部作品的本地知识库|导入创作资料/.test(imported.body), '导入后页面内容异常', imported.body.slice(0, 300));
    // verify via host kb:list-documents on the current UI project lease? UI project:open used its own lease; DOM already reflects imported doc.
    const shot = await cdp.shot('saf-e2e-knowledge-imported');
    // leave the knowledge page via back to library (topbar back button) so later steps start clean
    await cdp.evalJson(`(async () => { const sleep = (ms) => new Promise(r => setTimeout(r, ms)); for (let i = 0; i < 3; i++) { const txt = (document.body.innerText || ''); if (txt.includes('写哪一部')) break; const back = document.querySelector('.pk-m-topbar button'); if (!back) break; back.click(); await sleep(1100); } return true; })()`);
    const errs = collectFromMark(mark);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(errs.exceptions.length === 0, '真实 UI 导入过程出现异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, '真实 UI 导入过程出现 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    assert(unknown.length === 0, '真实 UI 导入过程出现未知通道: ' + unknown.join(','), errs.warnings);
    const diag = await readDiagnostics();
    assert(diag.saf.lastPick && diag.saf.lastPick.kind === 'pickFiles' && diag.saf.lastPick.files && diag.saf.lastPick.files[0].name === '知识资料-守塔人.txt', '真实 UI 选择记录缺失', diag.saf.lastPick);
    return {
      reloadBridgeReady: true, project: projectName, topbar: enter.topbar,
      importedText: '知识资料-守塔人 / 创作资料 1',
      workflowDone: /导入创作资料/.test(imported.body) && /已完成|写入项目知识库/.test(imported.body),
      cancelPromptClicked: dismissed.cancelClicked, warnings: errs.warnings.map((w) => w.text.slice(0, 120)), shot,
      safLastPick: { kind: diag.saf.lastPick.kind, files: diag.saf.lastPick.files.map((f) => ({ name: f.name, path: f.path, size: f.size })) },
    };
  });

  // 13. logcat health + final diagnostics
  await step('logcat.health_diagnostics', 'logcat 健康：无 FATAL EXCEPTION / hostBootFailed / uncaughtException / unhandledRejection / bridge:node-error；最终 SAF 诊断汇总', async () => {
    const log = adb('logcat', '-d').out;
    const fatal = (log.match(/FATAL EXCEPTION[^\n]*/g) || []).slice(0, 3);
    const bootFailed = (log.match(/hostBootFailed|host 启动失败/g) || []).slice(0, 3);
    const uncaught = (log.match(/uncaughtException|unhandledRejection/g) || []).slice(0, 3);
    const nodeErr = (log.match(/bridge:node-error/g) || []).slice(0, 3);
    assert(fatal.length === 0, 'logcat 出现 FATAL EXCEPTION: ' + fatal.join(' | '), fatal);
    assert(bootFailed.length === 0, 'logcat 出现 host 启动失败: ' + bootFailed.join(' | '), bootFailed);
    assert(uncaught.length === 0, 'logcat 出现未捕获异常: ' + uncaught.join(' | '), uncaught);
    assert(nodeErr.length === 0, 'logcat 出现 bridge:node-error: ' + nodeErr.join(' | '), nodeErr);
    const diag = await readDiagnostics();
    const hostErrLines = diag.hostErrors.map((e) => e.where + ': ' + e.message);
    // 仅允许：无效 treeUri 探测（saf.writeTreeFile / saf.pickFiles）与真实超时/迟到账
    const unexpectedErrors = diag.hostErrors.filter((e) => !/^saf\.(pickFiles|writeTreeFile|createTreeDirectory)/.test(e.where));
    assert(unexpectedErrors.length === 0, '出现非预期 hostErrors: ' + JSON.stringify(unexpectedErrors), unexpectedErrors);
    const ping = await invokeHost('host:ping');
    assert(ping && ping.ok === true, '最终 host:ping 失败', ping);
    const hostSafLogs = (log.match(/\[host\] (invoke (dialog:|fs:grant-|host:saf-probe)[^\n]*|saf:response[^\n]*)/g) || []).slice(-14);
    const pluginLogs = (log.match(/PagekinPlatformPlugin: (pickFiles|pickDirectory|saveFile|writeTreeFile|createTreeDirectory|writeUriFile)[^\n]*/g) || []).slice(-12);
    results.summary = {
      passed: results.tests.filter((t) => t.pass).length,
      failed: results.tests.filter((t) => !t.pass).length,
      total: results.tests.length,
      saf: diag.saf,
      safBridge: diag.safBridge,
      nativePersisted: (diag.native.persistedPermissions || []).map((p) => ({ uri: p.uri.slice(0, 90), read: p.read, write: p.write })),
    };
    return {
      logcat: { fatal: fatal.length, bootFailed: bootFailed.length, uncaught: uncaught.length, nodeError: nodeErr.length, hostSafLogs, pluginLogs },
      saf: {
        requests: diag.saf.requests, responses: diag.saf.responses, ok: diag.saf.ok, canceled: diag.saf.canceled,
        errors: diag.saf.errors, timeouts: diag.saf.timeouts, lateResponses: diag.saf.lateResponses, pending: diag.saf.pending,
        grants: diag.saf.grants.map((g) => ({ kind: g.kind, grantId: g.grantId.slice(0, 8), treeUri: (g.treeUri || '').slice(0, 60) })),
      },
      bridgeSaf: diag.safBridge,
      nativePersisted: (diag.native.persistedPermissions || []).length,
      hostErrors: hostErrLines,
    };
  });

  // 14. cleanup test outputs from Download? keep files as evidence? leave exported files in Download as artifacts.
  results.meta.finishedAt = nowIso();
  const passed = results.tests.filter((t) => t.pass).length;
  const failed = results.tests.filter((t) => !t.pass).length;
  results.summary = Object.assign(results.summary || {}, { passed, failed, total: results.tests.length, finishedAt: results.meta.finishedAt });
  save();
  console.log('\n================ SAF E2E SUMMARY ================');
  console.log('PASS ' + passed + ' / ' + results.tests.length + '  FAIL ' + failed);
  for (const t of results.tests) console.log((t.pass ? '  PASS ' : '  FAIL ') + t.id + ' (' + t.ms + ' ms)' + (t.pass ? '' : ' : ' + String(t.error || '').split('\n')[0]));
  try { cdp && cdp.close(); } catch (_) {}
  try { fs.rmSync(fixtures.dir, { recursive: true, force: true }); } catch (_) {}
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('FATAL: ' + ((e && e.stack) || e));
  results.meta.finishedAt = nowIso();
  results.summary = { passed: results.tests.filter((t) => t.pass).length, failed: results.tests.filter((t) => !t.pass).length, total: results.tests.length, fatal: String((e && e.stack) || e).slice(0, 1500) };
  save();
  try { cdp && cdp.close(); } catch (_) {}
  process.exit(1);
});
