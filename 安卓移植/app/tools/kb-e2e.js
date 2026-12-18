'use strict';

/*
 * 书童 Pagekin — P2-7b 设备端验收：知识库替代层接入宿主（kb:* 通道 + SQLite kb_* 表 + 生成取料）
 * 设备：MEmu 127.0.0.1:21503（Android 9 / x86_64 / Node 24.5）；通过 CDP 驱动 WebView 的 window.aiNovelAPI。
 *
 * 架构：设备上的真实 pagekin-host（328 通道 = 305 上游 controller + 23 host:*；kb:* 19 + dialog:select-knowledge-files 1）
 * 经上游 registerKBController → knowledge-base-adapter → @pagekin/host-knowledge（项目独立库 <project>/.ai-novel/knowledge.db）
 * 访问本机 Windows 宿主 Node 上的确定性 mock embedding 服务器（OpenAI 兼容 POST /v1/embeddings，仅 127.0.0.1，
 * 经 `adb reverse tcp:<port>` 映射到设备 loopback）。
 *
 * 覆盖步骤：
 *   1) host.boot             宿主启动：328 通道 = 305 上游 + 23 host:*；kb 通道齐全；启动日志/Keystore/pid
 *   2) project.seed          dialog:select-folder → project:create → project:open（session lease）→ core/blueprint 种子
 *   3) kb.no_embedding       无嵌入模型：kb:import-text ×2 + kb:import-planning-text + kb:list-documents/kb:stats/
 *                            kb:read-document-copy + kb:search 全文降级命中中文部分词（score 0.5）+ 语义查询无命中 +
 *                            kb:search-writing-context + kb:get-vectorless-count / rebuild-status 未配置
 *   4) embed.config          启动宿主 loopback mock embedding + adb reverse；llm:save-model / set-default-embedding-model；
 *                            kb:get-vector-rebuild-status → embeddingConfigured=true / vectorlessCount=3
 *   5) kb.backfill           kb:backfill-vectors（mock 收到 /v1/embeddings 请求）→ 状态/统计 activeVectorDimension=64
 *   6) kb.semantic           "账银" 纯语义命中（无 bigram 词命中）top=A2、score>0.5、matchedBy=meaning；
 *                            kb:save-document-copy 编辑 → kb:fill-document-vectors 补向量 → 语义检索仍命中
 *   7) generation.prepare    generation:prepare-draft-context 捕获 v2 知识快照（author 通道 passage、guardKnowledge 校验）
 *   8) restart.persist       force-stop 重启（新 Node 进程）：328 通道、项目重开、kb:stats/list-documents/copy/向量仍在、
 *                            再检索走 mock 语义命中、knowledge.db 落盘
 *   9) kb.clear              kb:clear-all → stats=0、search=[]、rebuild-status 不可重建、generation 快照空通道
 *  10) log.health           logcat：2 次启动（328 通道）/ 无 FATAL / 无 hostBootFailed / 无未捕获异常 / 无非预期错误
 *
 * 结果写入 app/build-output/kb-e2e-results.json（含 summary）。
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build-output');
const OUT_FILE = process.env.PK_RESULTS_FILE ? path.resolve(process.env.PK_RESULTS_FILE) : path.join(OUT_DIR, 'kb-e2e-results.json');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const SERIAL = process.env.PK_SERIAL || '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const CDP_PORT = Number(process.env.CDP_PORT || 9228);
const HOST_DATA_DIR = '/data/data/' + PKG + '/files';
const EXPECTED_KEYSTORE_BACKEND = 'android_keystore_cached_aes256gcm';
const EXPECTED_CHANNELS = { total: 328, upstream: 305, test: 23 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const sha = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// 测试数据
// ---------------------------------------------------------------------------
const A1_TEXT = '清晨的渡口雾气未散，船夫整理着账本，记下昨夜的潮位。';
const A2_TEXT = '老船夫把渡船停在港口，翻开旧账，数着那本册子里的银两。';
const PLAN_TEXT = '人物小传：沈青，青石镇药铺学徒，雪夜拾得旧铜镜。';
const KB_QUERY = { version: 2, fields: [{ kind: 'title', text: '雪夜归人' }, { kind: 'events', text: '雪夜拾得铜镜' }, { kind: 'names', text: '沈青' }] };
const AUTHOR_INPUTS = [
  { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '雪夜归人', keyEvents: '雪夜拾得铜镜', characters: ['沈青'], povCharacter: '沈青' }) },
  { id: 'draft:author-config', text: JSON.stringify({ genre: '仙侠', writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', totalChapters: 60, wordsPerChapter: 2800 }) },
  { id: 'draft:target-units', text: '300' },
];
const BLUEPRINT_1 = {
  chapterNumber: 1, title: '雪夜归人', role: '开篇', purpose: '引入主角', keyEvents: '雪夜拾得铜镜', characters: ['沈青'],
  suspenseHook: '镜中多了一道影子', userGuidance: '克制留白', notes: '', notesUpdatedAt: '',
  startState: '风雪夜归', endState: '得镜入局', mustAvoid: '', povCharacter: '沈青',
};

// ---------------------------------------------------------------------------
// 确定性 mock embedding（64 维，汉字单字 + 英文/数字词哈希 2 桶，L2 归一化）
// ---------------------------------------------------------------------------
const EMBED_DIM = 64;
function tokenize(text) {
  const tokens = [];
  for (const match of String(text).toLowerCase().matchAll(/\p{Script=Han}|[a-z0-9]+/gu)) tokens.push(match[0]);
  return tokens;
}
function fnv1a(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function embedText(text) {
  const vec = new Array(EMBED_DIM).fill(0);
  for (const token of tokenize(text)) {
    const h = fnv1a(token);
    vec[h % EMBED_DIM] += 1;
    vec[(h >>> 11) % EMBED_DIM] += 0.5;
  }
  let norm = Math.sqrt(vec.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) norm = 1;
  return vec.map((value) => value / norm);
}
async function startMockEmbeddingServer() {
  const requests = [];
  let delayMs = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', async () => {
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch (_) { body = null; }
      const pathname = String(req.url || '/').split('?')[0];
      const inputs = Array.isArray(body && body.input) ? body.input : (typeof (body && body.input) === 'string' ? [body.input] : []);
      requests.push({ method: req.method, path: pathname, authorization: req.headers.authorization || null, model: body && body.model, inputCount: inputs.length });
      if (req.method !== 'POST' || !/\/embeddings$/.test(pathname)) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: { message: 'not found' } }));
        return;
      }
      if (delayMs > 0) await sleep(delayMs);
      const model = String((body && body.model) || 'mock-embed-small');
      const data = inputs.map((text, index) => ({ object: 'embedding', index, embedding: embedText(String(text)) }));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ object: 'list', data, model, usage: { prompt_tokens: inputs.length * 4, total_tokens: inputs.length * 4 } }));
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    origin: 'http://127.0.0.1:' + port,
    requests,
    setDelay(ms) { delayMs = ms; },
    reset() { requests.length = 0; },
    async close() {
      if (server.closeAllConnections) server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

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
function forwardCdp(targetPid) {
  adbOk('forward', 'tcp:' + CDP_PORT, 'localabstract:webview_devtools_remote_' + targetPid);
}
function runAsSh(script) {
  if (script.includes("'")) throw new Error('runAsSh script must not contain single quotes: ' + script);
  return adbOk('shell', 'run-as ' + PKG + ' sh -c \'' + script + '\'');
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
async function waitForTarget(targetPid, timeoutMs = 25000) {
  forwardCdp(targetPid);
  return await waitFor(async () => {
    const list = await httpGetJson('http://127.0.0.1:' + CDP_PORT + '/json');
    if (!Array.isArray(list)) return null;
    return list.find((t) => t.type === 'page' && /localhost/.test(t.url || '')) || null;
  }, timeoutMs, 250, 'WebView CDP target (pid ' + targetPid + ')');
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
      for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('CDP 连接已关闭')); }
      this.pending.clear();
    };
  }
  send(method, params = {}, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(new Error('CDP 未连接'));
      const id = ++this.nextId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP 超时 ' + timeoutMs + 'ms: ' + method)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }
  async evaluate(expression, opts = {}) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: opts.awaitPromise !== false, userGesture: false }, opts.timeoutMs || 60000);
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
  close() { try { if (this.ws) this.ws.close(); } catch (_) {} }
}

function assert(cond, message, details) {
  if (!cond) {
    const e = new Error(message);
    if (details !== undefined) e.details = details;
    throw e;
  }
}

const results = {
  meta: { startedAt: nowIso(), finishedAt: null, device: SERIAL, package: PKG, hostNode: process.version, hostPlatform: process.platform + ' ' + process.arch, adb: ADB, cdpPort: CDP_PORT },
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

let cdp = null;
let pid = '';
let mock = null;
let mockPort = 0;
let mockReversed = false;

const PAGE_HELPERS = `
  const __call = async (ch, ...args) => { try { return { ok: true, value: await window.aiNovelAPI.invoke(ch, ...args) }; } catch (e) { return { ok: false, error: { code: (e && e.code) || null, message: (e && e.message) || String(e) } }; } };
  const __ok = async (ch, ...args) => { const r = await __call(ch, ...args); if (!r.ok) throw new Error(ch + ': ' + JSON.stringify(r.error)); return r.value; };
`;

async function waitAppReady(c, timeoutMs = 25000) {
  return await waitFor(async () => {
    const s = await c.evaluate("JSON.stringify({ ready: !!(window.__pkBridge && window.__pkBridge.isReady()), ui: !!(document.querySelector('#root') && document.querySelector('#root').children.length > 0 && !!document.querySelector('.stage-shell') && (document.body.innerText || '').length > 20), hasApi: typeof window.aiNovelAPI, hasBridge: !!window.__pkBridge })");
    const o = JSON.parse(s);
    return o.ready && o.ui && o.hasApi === 'object' && o.hasBridge ? o : null;
  }, timeoutMs, 200, '桥接 ready + UI 渲染');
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
function logcatHealth(raw) {
  const lines = String(raw || '').split(/\r?\n/);
  const eLines = lines.filter((l) => l.includes('NodejsPlugin') && /\sE NodejsPlugin:/.test(l));
  const ALLOWED = /ExperimentalWarning: SQLite|trace-warnings|\[ipc-slow\]|\[event-loop-lag\]|\[ignored\] Failed to cancel .* stream reader|\[ai-novel\]/;
  const CONTINUATION = /E NodejsPlugin:\s+(at |code:|note:|\}|\)|\]|Error:|DOMException|GENERATION_STOPPED|KNOWLEDGE_|EMBEDDING_)/;
  const unexpectedNodeErrors = [];
  const allowedNodeLines = [];
  for (const l of eLines) {
    if (ALLOWED.test(l) || CONTINUATION.test(l)) allowedNodeLines.push(l);
    else unexpectedNodeErrors.push(l);
  }
  const host = hostLogLines(raw);
  const hostErrors = host.filter((l) => /uncaughtException|hostBootFailed|unhandledRejection|宿主启动失败|bridge:node-error/.test(l));
  const fatal = adb('logcat', '-d').out.split(/\r?\n/).filter((l) => /FATAL EXCEPTION|AndroidRuntime: (Shutting down|FATAL)|process has died|libnode.*crash|SIGSEGV/.test(l) && /pagekin|shutong|NodejsPlugin|libnode|node/i.test(l));
  return {
    hostLineCount: host.length,
    startupCount: host.filter((l) => l.includes('host runtime 启动完成')).length,
    invokeLogCount: host.filter((l) => l.includes('[host] invoke ')).length,
    unexpectedNodeErrors,
    allowedNodeLineCount: allowedNodeLines.length,
    allowedNodeSamples: allowedNodeLines.slice(0, 12),
    hostErrors,
    fatal,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const nonce = 'p27b-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
  const projectName = 'P27b知识库-' + nonce;
  results.state = { nonce, projectName };
  save();

  mock = await startMockEmbeddingServer();
  mockPort = mock.port;
  const reverseOut = adbOk('reverse', 'tcp:' + mockPort, 'tcp:' + mockPort);
  mockReversed = true;
  const reverseList = adb('reverse', '--list').out;
  results.environment.mock = { port: mockPort, origin: mock.origin, reverse: 'tcp:' + mockPort + ' -> tcp:' + mockPort, reverseOut, reverseList };
  save();
  console.log('[mock] host loopback ' + mock.origin + ' reversed on device via adb reverse tcp:' + mockPort);

  const embedModel = {
    id: 'kb-mock-embed-' + nonce, name: 'Mock Embedding 小模型', provider: 'custom', protocol: 'openai',
    modelName: 'mock-embed-small', apiKey: 'sk-mock-embed-key', baseUrl: mock.origin + '/v1',
    embeddingOptions: { chunkSize: 100, chunkOverlap: 10, batchSize: 2 },
    capabilities: { contextWindowTokens: 8192, maxOutputTokens: 0, reasoning: false, structuredOutput: false, usage: true },
    purposes: ['embedding'],
  };
  const genModel = {
    id: 'kb-test-gen-' + nonce, name: 'KB 测试写作模型', provider: 'custom', protocol: 'openai',
    modelName: 'mock-writer', apiKey: 'sk-local-test-key-1234567890', baseUrl: 'http://127.0.0.1:9/v1',
    temperature: 0.7, maxTokens: 2048,
    capabilities: { contextWindowTokens: 32768, maxOutputTokens: 2048, reasoning: false, structuredOutput: false, usage: false },
    purposes: ['generation'],
  };
  results.state.embedModel = { id: embedModel.id, modelName: embedModel.modelName, baseUrl: embedModel.baseUrl };
  results.state.genModel = { id: genModel.id };

  runAsSh('mkdir -p files/projects');

  const cold = await coldStart();
  results.environment.coldStart = { pid: cold.pid, amStart: cold.launch, target: cold.target };
  results.meta.pid = cold.pid;
  results.environment.bridgeInfo = await cdp.evalJson('(() => window.__pkBridge.info())()');

  let globalGeneration = null;
  const ctxOf = (p) => ({ projectId: p.id, leaseId: p.sessionLease, projectPath: p.path });

  // ---------------- 1. 宿主启动信息 ----------------
  await step('host.boot', '真实 pagekin-host：328 通道 = 305 上游 + 23 host:*；kb:* 19 + dialog:select-knowledge-files 齐全；Keystore/路径', async () => {
    const r = await cdp.evalJson(`(async () => {
      const info = await window.aiNovelAPI.invoke('host:runtime-info');
      const diag = await window.aiNovelAPI.invoke('host:diagnostics');
      const ping = await window.aiNovelAPI.invoke('host:ping');
      const warnings = await window.aiNovelAPI.invoke('host:shim-warnings');
      const pb = window.__pkBridge.info();
      return { info, diag, ping, warnings, pb };
    })()`, { timeoutMs: 25000 });
    assert(r.ping && r.ping.ok === true && /^v24\.5\./.test(r.ping.node), 'host:ping 异常', r.ping);
    assert(r.ping.platform === 'android' && r.ping.sqlite === '3.50.3' && String(r.ping.pid) === String(pid), '设备/node/sqlite/pid 异常', r.ping);
    assert(r.ping.dataDir === HOST_DATA_DIR, 'dataDir 应为 ' + HOST_DATA_DIR + '，实际 ' + r.ping.dataDir, r.ping.dataDir);
    const ch = r.info.channels;
    assert(ch.total === 328 && ch.upstream === 305 && ch.test === 23, '通道数应为 328=305+23', { total: ch.total, upstream: ch.upstream, test: ch.test });
    const kbChannels = ch.upstreamChannels.filter((c) => c.startsWith('kb:'));
    assert(kbChannels.length === 19, 'kb:* 应为 19 条', kbChannels.length);
    for (const c of ['kb:import-text', 'kb:import-planning-text', 'kb:import-reference-text', 'kb:search', 'kb:search-writing-context',
      'kb:list-documents', 'kb:read-document-copy', 'kb:save-document-copy', 'kb:fill-document-vectors', 'kb:clear-all', 'kb:stats',
      'kb:get-vectorless-count', 'kb:get-vector-rebuild-status', 'kb:rebuild-stop', 'kb:tidy-stop', 'kb:backfill-vectors', 'dialog:select-knowledge-files']) {
      assert(ch.upstreamChannels.includes(c), '缺少 kb 上游通道 ' + c, ch.upstreamChannels.length);
    }
    for (const c of ['generation:prepare-draft-context', 'project:create', 'project:open', 'llm:save-model', 'llm:set-default-embedding-model', 'dialog:select-folder']) {
      assert(ch.upstreamChannels.includes(c), '缺少上游通道 ' + c, ch.upstreamChannels.length);
    }
    assert(r.info.ok === true && r.info.protocol === 1 && r.info.version === '0.2.0' && r.info.schemaVersion === 13 && r.info.blockedCode === null, 'runtime-info 头部异常', { ok: r.info.ok, version: r.info.version, schemaVersion: r.info.schemaVersion, blocked: r.info.blockedCode });
    assert(r.diag.safeStorage.available === true && r.diag.safeStorage.backend === EXPECTED_KEYSTORE_BACKEND, 'Keystore backend 异常', r.diag.safeStorage);
    assert(Array.isArray(r.diag.hostErrors) && r.diag.hostErrors.length === 0 && Array.isArray(r.diag.transportErrors) && r.diag.transportErrors.length === 0, 'host/transport 错误非空', { host: r.diag.hostErrors, transport: r.diag.transportErrors });
    assert(Array.isArray(r.warnings) && r.warnings.length === 0, 'shim warnings 非空', r.warnings);
    assert(r.pb && r.pb.node && r.pb.node.host === 'pagekin-host-entry' && r.pb.node.channels === 328 && r.pb.node.schemaVersion === 13, '__pkBridge nodeInfo 异常', r.pb && r.pb.node);
    const raw = appTagLogcat();
    const startup = parseHostStartup(raw);
    assert(startup && startup.channels && startup.channels.total === 328 && startup.channels.upstream === 305 && startup.channels.test === 23, '启动日志通道数异常或缺失', startup && startup.channels);
    globalGeneration = r.info.globalGeneration;
    results.state.globalGeneration = globalGeneration;
    results.state.velaHome = r.info.paths.velaHome;
    results.environment.hostBoot = { channels: { total: ch.total, upstream: ch.upstream, test: ch.test, kb: kbChannels.length }, timings: r.info.timings, startup, safeStorage: r.diag.safeStorage };
    return { ping: r.ping, channels: { total: ch.total, upstream: ch.upstream, test: ch.test, kb: kbChannels.length }, startupChannels: startup && startup.channels };
  });
  assert(globalGeneration, 'host.boot 失败，后续步骤无法继续');

  // ---------------- 2. 种子项目 ----------------
  await step('project.seed', 'dialog:select-folder → project:create → project:open（session lease）→ project_core / blueprint ch1 种子', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      await __ok('host:dialog-queue', { kind: 'pickDirectory', value: ${JSON.stringify(HOST_DATA_DIR + '/projects')} });
      const grant = await __ok('dialog:select-folder', 'project-create');
      const created = await __ok('project:create', { name: ${JSON.stringify(projectName)}, parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' }, 'req-p27b-create-A');
      const t0 = performance.now();
      const opened = await __ok('project:open', created.projectPath, 'req-p27b-open-A');
      const openMs = Math.round((performance.now() - t0) * 10) / 10;
      const ctx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
      const pp = opened.project.path;
      const core = await __ok('db:project-core-update', { writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', synopsis: '一枚铜镜，一桩旧案。', totalChapters: 60, wordsPerChapter: 2800 }, pp, ctx);
      const bp = await __ok('db:blueprint-upsert', ${JSON.stringify(BLUEPRINT_1)}, pp, ctx);
      return { created: { success: created.success, projectId: created.projectId, projectPath: created.projectPath }, openMs, opened: { success: opened.success, dbReady: opened.dbReady, id: opened.project.id, path: opened.project.path, lease: opened.project.sessionLease }, ctx, core, bp, pp };
    })()`, { timeoutMs: 30000 });
    assert(r.created.success === true, 'project:create 失败', r.created);
    assert(r.opened.success === true && r.opened.dbReady === true && typeof r.opened.lease === 'string', 'project:open 失败', r.opened);
    assert(r.core && r.core.success === true && r.bp && r.bp.success === true, 'core/blueprint 写入失败', { core: r.core, bp: r.bp });
    results.state.project = { id: r.opened.id, name: projectName, path: r.pp };
    results.state.ctx = r.ctx;
    return { created: r.created, openMs: r.openMs, opened: r.opened, ctx: r.ctx };
  });
  assert(results.state.project && results.state.ctx, 'project.seed 失败，后续步骤无法继续');
  const pp = results.state.ctx.projectPath;
  const ctx = results.state.ctx;
  const ctxJson = JSON.stringify(ctx);
  const ppJson = JSON.stringify(pp);

  // ---------------- 3. 无嵌入模型：导入 + 全文降级检索 ----------------
  await step('kb.no_embedding', '无嵌入模型：kb:import-text ×2 + kb:import-planning-text → list-documents/stats/copy → kb:search 全文降级命中中文部分词（0.5）→ 语义查询无命中 → 未配置状态', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${ppJson}, ctx = ${ctxJson};
      await __ok('llm:set-default-embedding-model', null);
      const empty = await __ok('kb:import-text', '   ', '空白.txt', pp, ctx);
      const a1 = await __ok('kb:import-text', ${JSON.stringify(A1_TEXT)}, '第1章 渡口 正文.md', pp, ctx);
      const a2 = await __ok('kb:import-text', ${JSON.stringify(A2_TEXT)}, '第2章 清账 正文.md', pp, ctx);
      const plan = await __ok('kb:import-planning-text', ${JSON.stringify(PLAN_TEXT)}, '人物小传.md', pp, [], 'p27b-plan-1', ctx);
      const docs = await __ok('kb:list-documents', pp, ctx);
      const stats = await __ok('kb:stats', pp, ctx);
      const copy = await __ok('kb:read-document-copy', a1.docId, pp, ctx);
      const t0 = performance.now();
      const hits = await __ok('kb:search', '渡口账本', 5, pp, ctx);
      const searchMs0 = Math.round((performance.now() - t0) * 10) / 10;
      const hits2 = await __ok('kb:search', '渡船', 5, pp, ctx);
      const semanticNone = await __ok('kb:search', '账银', 5, pp, ctx);
      const writing = await __ok('kb:search-writing-context', '铜镜', 5, pp, ctx);
      const vectorless = await __ok('kb:get-vectorless-count', pp, ctx);
      const status = await __ok('kb:get-vector-rebuild-status', pp, ctx);
      const fill = await __ok('kb:fill-document-vectors', a1.docId, pp, ctx);
      const backfill = await __ok('kb:backfill-vectors', pp, ctx);
      const stop = await __ok('kb:rebuild-stop', pp, ctx);
      const tidyStop = await __ok('kb:tidy-stop', pp, ctx);
      return { empty, a1, a2, plan, docs, stats, copy, hits, searchMs0, hits2, semanticNone, writing, vectorless, status, fill, backfill, stop, tidyStop };
    })()`, { timeoutMs: 30000 });
    assert(r.empty && r.empty.success === false && r.empty.error === 'KNOWLEDGE_BASE_TEXT_EMPTY', '空文本应报 KNOWLEDGE_BASE_TEXT_EMPTY', r.empty);
    assert(r.a1.success === true && r.a1.chunkCount === 1 && /^[0-9a-f-]{36}$/.test(r.a1.docId), 'A1 导入异常', r.a1);
    assert(r.a2.success === true && r.a2.chunkCount === 1, 'A2 导入异常', r.a2);
    assert(r.plan.success === true && r.plan.chunkCount === 1, 'planning 导入异常', r.plan);
    assert(r.docs.length === 3, '文档数应为 3', r.docs.length);
    const d1 = r.docs.find((d) => d.id === r.a1.docId);
    const d2 = r.docs.find((d) => d.id === r.a2.docId);
    const dp = r.docs.find((d) => d.id === r.plan.docId);
    assert(d1.fileName === '第1章 渡口 正文.md' && d1.role === 'finalized-chapter' && d1.chapterNumber === 1 && d1.chapterTitle === '渡口', 'A1 文档元数据异常', d1);
    assert(d2.chapterNumber === 2 && d2.role === 'finalized-chapter', 'A2 文档元数据异常', d2);
    assert(dp.fileName === '人物小传.md' && dp.materialRole === 'author-material' && dp.role === 'author-material', 'planning 文档元数据异常', dp);
    assert(r.stats.documentCount === 3 && r.stats.totalChunks === 3 && r.stats.vectorDimension === 0, 'kb:stats 异常', r.stats);
    assert(r.copy.available === true && r.copy.content === A1_TEXT && r.copy.contentHash === sha(A1_TEXT) && r.copy.indexStatus === 'current', 'kb:read-document-copy 异常', r.copy);
    assert(r.hits.length === 1 && r.hits[0].docId === r.a1.docId && r.hits[0].score === 0.5 && r.hits[0].matchedBy === 'words' && r.hits[0].role === 'finalized-chapter' && r.hits[0].text.includes('渡口') && r.hits[0].text.includes('账本'), 'kb:search 全文降级异常', r.hits);
    assert(r.hits2.length === 1 && r.hits2[0].docId === r.a2.docId && r.hits2[0].score === 0.5, 'kb:search 中文部分词（渡船）异常', r.hits2);
    assert(Array.isArray(r.semanticNone) && r.semanticNone.length === 0, '无向量时语义查询“账银”应无命中', r.semanticNone);
    assert(r.writing.length === 1 && r.writing[0].docId === r.plan.docId, 'kb:search-writing-context 异常', r.writing);
    assert(r.vectorless.success === false && r.vectorless.errorCode === 'EMBEDDING_MODEL_NOT_CONFIGURED', '未配置 embedding 时 vectorless 应报错', r.vectorless);
    assert(r.status.embeddingConfigured === false && r.status.canRebuild === false && r.status.totalChunks === 0, '未配置 embedding 状态异常', r.status);
    assert(r.fill.success === true, '未配置时 fill 应为 no-op success', r.fill);
    assert(r.backfill.success === false && r.backfill.errorCode === 'EMBEDDING_MODEL_NOT_CONFIGURED', '未配置时 backfill 应报错', r.backfill);
    assert(r.stop.success === true && r.tidyStop.success === true, 'stop 通道异常', { stop: r.stop, tidyStop: r.tidyStop });
    results.state.kb = { docA1: r.a1.docId, docA2: r.a2.docId, docPlan: r.plan.docId };
    results.state.searchMs0 = r.searchMs0;
    return {
      docs: r.docs.map((d) => ({ id: d.id, fileName: d.fileName, role: d.role, chunkCount: d.chunkCount, chapterNumber: d.chapterNumber })),
      stats: r.stats, search: { ms: r.searchMs0, hits: r.hits.length, top: { docId: r.hits[0].docId, score: r.hits[0].score, matchedBy: r.hits[0].matchedBy, role: r.hits[0].role } },
      hits2: r.hits2.map((h) => ({ docId: h.docId, score: h.score })), semanticNone: r.semanticNone.length,
      writing: r.writing.map((h) => ({ docId: h.docId, score: h.score })), vectorless: r.vectorless.errorCode, status: r.status, backfill: r.backfill.errorCode,
    };
  });

  // ---------------- 4. 配置 mock 嵌入模型 ----------------
  await step('embed.config', 'llm:save-model + set-default-embedding-model（mock baseUrl 经 adb reverse）→ kb:get-vector-rebuild-status embeddingConfigured=true / vectorlessCount=3', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${ppJson}, ctx = ${ctxJson};
      const saved = await __ok('llm:save-model', ${JSON.stringify(embedModel)});
      const setDefault = await __ok('llm:set-default-embedding-model', ${JSON.stringify(embedModel.id)});
      const getDefault = await __ok('llm:get-default-embedding-model');
      const vectorless = await __ok('kb:get-vectorless-count', pp, ctx);
      const status = await __ok('kb:get-vector-rebuild-status', pp, ctx);
      return { saved, setDefault, getDefault, vectorless, status };
    })()`, { timeoutMs: 20000 });
    assert(r.saved && r.saved.success === true, 'llm:save-model 失败', r.saved);
    assert(r.setDefault && r.setDefault.success === true && r.getDefault === embedModel.id, 'set-default-embedding-model 失败', r);
    assert(Array.isArray(r.vectorless) === false && r.vectorless.count === 3 && r.vectorless.resumable === undefined, 'vectorless 应为 3', r.vectorless);
    assert(r.status.embeddingConfigured === true && r.status.canRebuild === true && r.status.totalChunks === 3 && r.status.vectorlessCount === 3 && r.status.activeVectorDimension === 0 && r.status.resumable === undefined, 'rebuild status 异常', r.status);
    return { saved: r.saved, setDefault: r.setDefault, getDefault: r.getDefault, vectorless: r.vectorless, status: r.status };
  });

  // ---------------- 5. 回填向量 ----------------
  await step('kb.backfill', 'kb:backfill-vectors 经 adb reverse 调宿主 mock /v1/embeddings（Bearer + model + 批次）→ vectorless=0 / activeVectorDimension=64 / stats.vectorDimension=64', async () => {
    mock.reset();
    const t0 = Date.now();
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${ppJson}, ctx = ${ctxJson};
      const t0 = performance.now();
      const backfill = await __ok('kb:backfill-vectors', pp, ctx);
      const backfillMs = Math.round((performance.now() - t0) * 10) / 10;
      const status = await __ok('kb:get-vector-rebuild-status', pp, ctx);
      const vectorless = await __ok('kb:get-vectorless-count', pp, ctx);
      const stats = await __ok('kb:stats', pp, ctx);
      return { backfill, backfillMs, status, vectorless, stats };
    })()`, { timeoutMs: 30000 });
    const requests = mock.requests.slice();
    assert(r.backfill.success === true && r.backfill.processed === 3 && r.backfill.failed === 0 && r.backfill.stopped === undefined, 'kb:backfill-vectors 异常', r.backfill);
    assert(requests.length >= 2, 'mock embedding 应收到多个请求', requests);
    assert(requests.every((q) => q.method === 'POST' && q.path === '/v1/embeddings'), 'mock embedding 请求路径异常', requests);
    assert(requests.every((q) => q.authorization === 'Bearer sk-mock-embed-key'), 'mock embedding Authorization 头异常', requests[0] && requests[0].authorization);
    assert(requests.every((q) => q.model === 'mock-embed-small'), 'mock embedding model 名异常', requests[0] && requests[0].model);
    const inputs = requests.reduce((sum, q) => sum + q.inputCount, 0);
    assert(inputs === 3, 'mock embedding 输入段数应为 3（探针复用，不重复嵌入）', inputs);
    assert(r.status.embeddingConfigured === true && r.status.vectorlessCount === 0 && r.status.activeVectorDimension === 64 && r.status.totalChunks === 3 && r.status.canRebuild === true && r.status.resumable === undefined && r.status.rebuilding === undefined, '回填后 rebuild status 异常', r.status);
    assert(r.vectorless.count === 0, '回填后 vectorless 应为 0', r.vectorless);
    assert(r.stats.documentCount === 3 && r.stats.totalChunks === 3 && r.stats.vectorDimension === 64, '回填后 stats 异常', r.stats);
    results.state.backfillMs = r.backfillMs;
    return { backfill: r.backfill, backfillMs: r.backfillMs, wallMs: Date.now() - t0, mockRequests: requests, inputs, status: r.status, stats: r.stats };
  });

  // ---------------- 6. 语义检索 + 副本编辑补向量 ----------------
  await step('kb.semantic', '“账银”纯语义命中（无 bigram 词命中）top=A2 score>0.5 matchedBy=meaning；save-document-copy 编辑 → fill-document-vectors → 语义仍命中', async () => {
    mock.reset();
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${ppJson}, ctx = ${ctxJson};
      const t0 = performance.now();
      const semantic = await __ok('kb:search', '账银', 5, pp, ctx);
      const semanticMs = Math.round((performance.now() - t0) * 10) / 10;
      const hybrid = await __ok('kb:search', '渡口账本', 5, pp, ctx);
      const copy = await __ok('kb:read-document-copy', ${JSON.stringify(results.state.kb.docA2)}, pp, ctx);
      const bad = await __ok('kb:save-document-copy', ${JSON.stringify(results.state.kb.docA2)}, '坏内容', ${JSON.stringify(sha('wrong'))}, pp, ctx);
      const edited = ${JSON.stringify(A2_TEXT + '\n\n补记：三更时分，银两清点完毕，渡船离港。')};
      const saved = await __ok('kb:save-document-copy', ${JSON.stringify(results.state.kb.docA2)}, edited, copy.contentHash, pp, ctx);
      const vectorlessPending = await __ok('kb:get-vectorless-count', pp, ctx);
      const t1 = performance.now();
      const fill = await __ok('kb:fill-document-vectors', ${JSON.stringify(results.state.kb.docA2)}, pp, ctx);
      const fillMs = Math.round((performance.now() - t1) * 10) / 10;
      const vectorlessAfter = await __ok('kb:get-vectorless-count', pp, ctx);
      const semantic2 = await __ok('kb:search', '账银', 5, pp, ctx);
      return { semantic, semanticMs, hybrid, copy, bad, saved, edited, vectorlessPending, fill, fillMs, vectorlessAfter, semantic2 };
    })()`, { timeoutMs: 30000 });
    assert(r.semantic.length >= 1, '语义检索应有命中', r.semantic);
    assert(r.semantic[0].docId === results.state.kb.docA2, '语义检索 top 应为 A2', r.semantic[0]);
    assert(r.semantic[0].score > 0.5 && r.semantic[0].similarity > 0, '语义命中分数应 >0.5', { score: r.semantic[0].score, similarity: r.semantic[0].similarity });
    assert(r.semantic[0].matchedBy === 'meaning' && r.semantic[0].ranking === 'vector' && r.semantic[0].role === 'finalized-chapter', '语义命中标记异常', r.semantic[0]);
    assert(r.hybrid.length >= 1 && r.hybrid.some((h) => h.docId === results.state.kb.docA1), '混合检索应包含 A1', r.hybrid.map((h) => ({ docId: h.docId, score: h.score, matchedBy: h.matchedBy })));
    assert(r.bad.success === false && r.bad.error === 'KNOWLEDGE_BASE_COPY_CHANGED', '错误 hash 应拒绝', r.bad);
    assert(r.saved.success === true && r.saved.copy.edited === true && r.saved.copy.indexStatus === 'current' && r.saved.copy.contentHash === sha(r.edited), 'save-document-copy 异常', r.saved);
    assert(r.vectorlessPending.count === 1, '编辑后应有 1 段待补向量', r.vectorlessPending);
    assert(r.fill.success === true, 'fill-document-vectors 异常', r.fill);
    assert(r.vectorlessAfter.count === 0, '补向量后 vectorless 应为 0', r.vectorlessAfter);
    assert(r.semantic2.length >= 1 && r.semantic2[0].docId === results.state.kb.docA2 && r.semantic2[0].score > 0.5, '编辑补向量后语义检索异常', r.semantic2[0]);
    const fillRequests = mock.requests.slice();
    assert(fillRequests.length >= 1 && fillRequests.every((q) => q.path === '/v1/embeddings'), 'fill-document-vectors 应调用 embedding mock', fillRequests);
    results.state.kb.textA1 = A1_TEXT;
    results.state.kb.textA2Edited = r.edited;
    results.state.semanticMs = r.semanticMs;
    return {
      semanticMs: r.semanticMs, top: { docId: r.semantic[0].docId, score: r.semantic[0].score, similarity: r.semantic[0].similarity, matchedBy: r.semantic[0].matchedBy, ranking: r.semantic[0].ranking },
      hybrid: r.hybrid.map((h) => ({ docId: h.docId, score: h.score, matchedBy: h.matchedBy })),
      saved: { success: r.saved.success, edited: r.saved.copy.edited, indexStatus: r.saved.copy.indexStatus }, vectorlessPending: r.vectorlessPending, fillMs: r.fillMs,
      vectorlessAfter: r.vectorlessAfter, semantic2: { docId: r.semantic2[0].docId, score: r.semantic2[0].score, matchedBy: r.semantic2[0].matchedBy }, mockFillRequests: fillRequests.length,
    };
  });

  // ---------------- 7. 生成取料（captureKnowledge / generation-knowledge-source） ----------------
  await step('generation.prepare', 'generation:prepare-draft-context 捕获 v2 知识快照：outcome=searched、history 0 / author 1 文档、planning passage（matchedBy=words/both）经 guardKnowledge 复核', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${ppJson}, ctx = ${ctxJson};
      const savedModel = await __ok('llm:save-model', ${JSON.stringify(genModel)});
      const t0 = performance.now();
      const prepared = await __ok('generation:prepare-draft-context', {
        chapterNumber: 1, modelId: ${JSON.stringify(genModel.id)}, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
        authorInputs: ${JSON.stringify(AUTHOR_INPUTS)}, query: ${JSON.stringify(KB_QUERY)}, selectedDraftIds: [],
      }, ctx);
      const prepareMs = Math.round((performance.now() - t0) * 10) / 10;
      return { savedModel, preparationId: prepared.preparationId, snapshot: prepared.knowledgeSnapshot, prepareMs, materialBudget: prepared.materialBudget };
    })()`, { timeoutMs: 30000 });
    assert(r.savedModel && r.savedModel.success === true, 'llm:save-model(gen) 失败', r.savedModel);
    const snap = r.snapshot;
    assert(snap && snap.version === 2 && snap.outcome && snap.outcome.kind === 'searched', '知识快照 version/outcome 异常', snap && { version: snap.version, outcome: snap.outcome });
    assert(snap.purpose === 'chapter-draft' && snap.chapterNumber === 1, '快照 purpose/chapter 异常', { purpose: snap.purpose, chapterNumber: snap.chapterNumber });
    const author = snap.lanes.find((l) => l.lane === 'author');
    const history = snap.lanes.find((l) => l.lane === 'history');
    assert(author && author.documents === 1 && author.staleDocuments === 0, 'author 通道应 1 文档', snap.lanes);
    assert(history && history.documents === 0 && history.staleDocuments === 0, 'history 通道应 0 文档', snap.lanes);
    assert(Array.isArray(snap.passages) && snap.passages.length >= 1, '应有知识 passage', snap.passages);
    const passage = snap.passages.find((p) => p.documentId === results.state.kb.docPlan);
    // With an active embedding space the planning passage matches both the word path and the vector path.
    assert(passage && passage.lane === 'author' && passage.fileName === '人物小传.md' && (passage.matchedBy === 'words' || passage.matchedBy === 'both') && passage.text.includes('沈青'), 'planning passage 异常', passage);
    assert(passage.contentHash === sha(passage.text) && passage.documentChunkCount === 1 && passage.documentChunkSetHash === sha(JSON.stringify([passage.text])), 'passage 哈希字段异常', passage);
    assert(Array.isArray(snap.passages) && snap.passages.every((p) => p.lane === 'author'), 'passages 应全部属于 author 通道', snap.passages);
    assert(snap.ranking && snap.ranking.method === 'original' && snap.ranking.candidateCount === snap.passages.length, 'ranking 应回退 original（未配置 rerank）', snap.ranking);
    results.state.prepareMs = r.prepareMs;
    return { prepareMs: r.prepareMs, prepareIds: r.preparationId, outcome: snap.outcome.kind, lanes: snap.lanes, passages: snap.passages.map((p) => ({ lane: p.lane, documentId: p.documentId, fileName: p.fileName, matchedBy: p.matchedBy, score: p.score, rank: p.rank })), ranking: snap.ranking };
  });

  // ---------------- 8. force-stop 重启持久化 ----------------
  await step('restart.persist', 'force-stop 重启（新 Node 进程）：328 通道、project:open、kb 文档/副本/向量仍持久在 .ai-novel/knowledge.db、再检索经 mock 语义命中', async () => {
    await sleep(500);
    const relaunch = await restartApp();
    assert(relaunch.pidGone === '' && relaunch.newPid !== relaunch.beforePid, 'force-stop 重启异常', relaunch);
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const info = await __ok('host:runtime-info');
      const t0 = performance.now();
      const opened = await __ok('project:open', ${ppJson}, 'req-p27b-open-B');
      const openMs = Math.round((performance.now() - t0) * 10) / 10;
      const ctx2 = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
      const pp = opened.project.path;
      const stats = await __ok('kb:stats', pp, ctx2);
      const docs = await __ok('kb:list-documents', pp, ctx2);
      const copyA2 = await __ok('kb:read-document-copy', ${JSON.stringify(results.state.kb.docA2)}, pp, ctx2);
      const copyA1 = await __ok('kb:read-document-copy', ${JSON.stringify(results.state.kb.docA1)}, pp, ctx2);
      const status = await __ok('kb:get-vector-rebuild-status', pp, ctx2);
      const vectorless = await __ok('kb:get-vectorless-count', pp, ctx2);
      const semantic = await __ok('kb:search', '账银', 5, pp, ctx2);
      const fts = await __ok('kb:search', '渡口', 5, pp, ctx2);
      return { info, openMs, opened: { success: opened.success, id: opened.project.id, path: opened.project.path, lease: opened.project.sessionLease }, ctx2, stats, docs, copyA2, copyA1, status, vectorless, semantic, fts };
    })()`, { timeoutMs: 30000 });
    const requests = mock.requests.slice();
    assert(r.info.channels.total === 328 && r.info.channels.upstream === 305 && r.info.channels.test === 23 && r.info.blockedCode === null, '重启后通道数异常', r.info.channels);
    assert(r.info.globalGeneration === results.state.globalGeneration, '重启后 globalGeneration 变化', { before: results.state.globalGeneration, after: r.info.globalGeneration });
    assert(r.opened.success === true && r.opened.id === results.state.project.id && r.opened.path === pp && typeof r.opened.lease === 'string' && r.opened.lease !== ctx.leaseId, '重启后 project:open 异常', r.opened);
    assert(r.stats.documentCount === 3 && r.stats.totalChunks === 3 && r.stats.vectorDimension === 64, '重启后 kb:stats 丢失', r.stats);
    assert(r.docs.length === 3, '重启后 kb:list-documents 异常', r.docs.length);
    assert(r.copyA2.available === true && r.copyA2.content === results.state.kb.textA2Edited && r.copyA2.edited === true && r.copyA2.indexStatus === 'current', '重启后 A2 副本异常', r.copyA2);
    assert(r.copyA1.available === true && r.copyA1.content === A1_TEXT && r.copyA1.indexStatus === 'current', '重启后 A1 副本异常', r.copyA1);
    assert(r.status.embeddingConfigured === true && r.status.totalChunks === 3 && r.status.vectorlessCount === 0 && r.status.activeVectorDimension === 64 && r.status.canRebuild === true, '重启后 rebuild status 异常', r.status);
    assert(r.vectorless.count === 0, '重启后 vectorless 应为 0', r.vectorless);
    assert(requests.length >= 1 && requests.some((q) => q.path === '/v1/embeddings'), '重启后查询 embedding 应调用 mock（defaultEmbeddingModelId 持久化）', requests);
    assert(r.semantic.length >= 1 && r.semantic[0].docId === results.state.kb.docA2 && r.semantic[0].score > 0.5 && r.semantic[0].matchedBy === 'meaning', '重启后语义检索异常', r.semantic[0]);
    assert(r.fts.some((h) => h.docId === results.state.kb.docA1), '重启后全文检索异常', r.fts.map((h) => h.docId));
    const ls = runAsSh('ls -la files/projects/' + projectName + '/.ai-novel');
    assert(/project\.db/.test(ls) && /knowledge\.db/.test(ls) && /project\.json/.test(ls), '磁盘缺少 project.db / knowledge.db / project.json', ls.split(/\r?\n/));
    results.state.restart = { beforePid: relaunch.beforePid, newPid: relaunch.newPid, launch: { totalTimeMs: relaunch.launch.totalTimeMs, waitTimeMs: relaunch.launch.waitTimeMs }, openMs: r.openMs, newLease: r.opened.lease };
    results.state.ctx2 = r.ctx2;
    return {
      relaunch: { beforePid: relaunch.beforePid, newPid: relaunch.newPid, amStart: { totalTimeMs: relaunch.launch.totalTimeMs, waitTimeMs: relaunch.launch.waitTimeMs } },
      openMs: r.openMs, channels: { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test },
      stats: r.stats, docs: r.docs.map((d) => ({ id: d.id, fileName: d.fileName, role: d.role, chunkCount: d.chunkCount })),
      copyA2: { contentLength: r.copyA2.content.length, edited: r.copyA2.edited, indexStatus: r.copyA2.indexStatus },
      status: r.status, semantic: { docId: r.semantic[0].docId, score: r.semantic[0].score, similarity: r.semantic[0].similarity, matchedBy: r.semantic[0].matchedBy },
      mockRequests: requests.length, disk: ls.split(/\r?\n/),
    };
  });

  // ---------------- 9. 清空知识库 ----------------
  await step('kb.clear', 'kb:clear-all → stats=0 / list=[] / search=[] / rebuild-status 不可重建；generation 快照 author 0、history 0、passages=[]', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const ctx2 = ${JSON.stringify(results.state.ctx2 || ctx)};
      const pp = ctx2.projectPath;
      const cleared = await __ok('kb:clear-all', pp, ctx2);
      const stats = await __ok('kb:stats', pp, ctx2);
      const docs = await __ok('kb:list-documents', pp, ctx2);
      const search = await __ok('kb:search', '渡口', 5, pp, ctx2);
      const vectorless = await __ok('kb:get-vectorless-count', pp, ctx2);
      const status = await __ok('kb:get-vector-rebuild-status', pp, ctx2);
      const prepared = await __ok('generation:prepare-draft-context', {
        chapterNumber: 1, modelId: ${JSON.stringify(genModel.id)}, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
        authorInputs: ${JSON.stringify(AUTHOR_INPUTS)}, query: ${JSON.stringify(KB_QUERY)}, selectedDraftIds: [],
      }, ctx2);
      const again = await __ok('kb:import-text', '新的开始：渡口重新开张，账本焕然一新。', '第1章 重开 正文.md', pp, ctx2);
      const stats2 = await __ok('kb:stats', pp, ctx2);
      const cleared2 = await __ok('kb:clear-all', pp, ctx2);
      const stats3 = await __ok('kb:stats', pp, ctx2);
      // Cleanup global model config so other device e2e suites (generation-e2e expects no embedding model) see a neutral state.
      const unsetEmbedding = await __ok('llm:set-default-embedding-model', null);
      const deletedEmbed = await __ok('llm:delete-model', ${JSON.stringify(embedModel.id)});
      const deletedGen = await __ok('llm:delete-model', ${JSON.stringify(genModel.id)});
      const getDefaultAfter = await __ok('llm:get-default-embedding-model');
      return { cleared, stats, docs, search, vectorless, status, prepared: prepared.knowledgeSnapshot, again, stats2, cleared2, stats3, unsetEmbedding, deletedEmbed, deletedGen, getDefaultAfter };
    })()`, { timeoutMs: 30000 });
    assert(r.cleared && r.cleared.success === true, 'kb:clear-all 失败', r.cleared);
    assert(r.stats.documentCount === 0 && r.stats.totalChunks === 0 && r.stats.vectorDimension === 0, '清空后 stats 异常', r.stats);
    assert(Array.isArray(r.docs) && r.docs.length === 0, '清空后 list-documents 应为空', r.docs);
    assert(Array.isArray(r.search) && r.search.length === 0, '清空后 search 应为空', r.search);
    assert(r.vectorless.count === 0, '清空后 vectorless 应为 0', r.vectorless);
    assert(r.status.embeddingConfigured === true && r.status.canRebuild === false && r.status.totalChunks === 0 && r.status.vectorlessCount === 0 && r.status.activeVectorDimension === 0, '清空后 rebuild status 异常', r.status);
    const snap = r.prepared;
    assert(snap && snap.outcome && snap.outcome.kind === 'searched', '清空后快照 outcome 异常', snap && snap.outcome);
    assert(Array.isArray(snap.lanes) && snap.lanes.length === 2 && snap.lanes.every((l) => l.documents === 0 && l.staleDocuments === 0), '清空后快照 lanes 应为空', snap.lanes);
    assert(Array.isArray(snap.passages) && snap.passages.length === 0, '清空后快照 passages 应为空', snap.passages);
    assert(r.again && r.again.success === true && r.again.chunkCount === 1, '清空后重新导入失败', r.again);
    assert(r.stats2.documentCount === 1 && r.stats2.totalChunks === 1 && r.stats2.vectorDimension === 64, '清空后重导入应自动嵌入', r.stats2);
    assert(r.cleared2.success === true && r.stats3.documentCount === 0, '二次清空失败', { cleared2: r.cleared2, stats3: r.stats3 });
    assert(r.unsetEmbedding && r.unsetEmbedding.success === true && r.getDefaultAfter === null, '清理默认 embedding 模型失败', { unsetEmbedding: r.unsetEmbedding, getDefaultAfter: r.getDefaultAfter });
    return {
      cleared: r.cleared, stats: r.stats, docs: r.docs.length, search: r.search.length, vectorless: r.vectorless, status: r.status,
      snapshot: { outcome: snap.outcome.kind, lanes: snap.lanes, passages: snap.passages.length, ranking: snap.ranking },
      reimport: { success: r.again.success, chunkCount: r.again.chunkCount, stats: r.stats2 }, finalStats: r.stats3,
      cleanup: { defaultEmbeddingModelId: r.getDefaultAfter, deletedEmbed: r.deletedEmbed, deletedGen: r.deletedGen },
    };
  });

  // ---------------- 10. 日志健康 ----------------
  await step('log.health', 'logcat 健康：2 次启动（328 通道）/ 无 FATAL / 无 hostBootFailed / 无未捕获异常 / 无非预期 NodejsPlugin error', async () => {
    const raw = appTagLogcat();
    const health = logcatHealth(raw);
    const startup = parseHostStartup(raw);
    assert(health.startupCount >= 2, 'logcat 缺少两次 host 启动日志', { startupCount: health.startupCount });
    assert(health.hostErrors.length === 0, 'logcat 出现 host 未捕获错误', health.hostErrors.slice(0, 5));
    assert(health.unexpectedNodeErrors.length === 0, 'logcat 出现非预期 NodejsPlugin error', health.unexpectedNodeErrors.slice(0, 8));
    assert(health.fatal.length === 0, 'logcat 出现 FATAL/崩溃', health.fatal.slice(0, 5));
    assert(startup && startup.channels && startup.channels.total === 328 && startup.channels.upstream === 305 && startup.channels.test === 23, '重启后启动日志缺少/通道数异常', startup && startup.channels);
    const bridgeErrors = await cdp.evalJson('(() => ({ nodeErrors: (window.__pkBridge.getNodeErrors && window.__pkBridge.getNodeErrors()) || null, bridgeErrors: window.__pkBridge.info().nodeErrors || null }))()').catch(() => null);
    results.environment.logcat = health;
    return { health, startupChannels: startup && startup.channels, bridgeErrors };
  });

  // ---------------- summary ----------------
  const passed = results.tests.filter((t) => t.pass).length;
  const failed = results.tests.filter((t) => !t.pass).length;
  results.meta.finishedAt = nowIso();
  results.summary = {
    total: results.tests.length,
    passed,
    failed,
    allPassed: failed === 0,
    failedIds: results.tests.filter((t) => !t.pass).map((t) => t.id),
    totalMs: new Date(results.meta.finishedAt).getTime() - new Date(results.meta.startedAt).getTime(),
    channels: EXPECTED_CHANNELS,
    mock: { port: mockPort, origin: mock.origin, reverse: mockReversed, dim: EMBED_DIM, modelName: embedModel.modelName },
    project: results.state.project ? { id: results.state.project.id, name: results.state.project.name, path: results.state.project.path } : null,
    metrics: {
      searchMs0: results.state.searchMs0,
      backfillMs: results.state.backfillMs,
      semanticMs: results.state.semanticMs,
      prepareMs: results.state.prepareMs,
      restart: results.state.restart || null,
    },
    resultsFile: OUT_FILE,
  };
  save();
  console.log('\n===== SUMMARY =====');
  console.log(JSON.stringify(results.summary, null, 1));
  console.log('\n===== TESTS =====');
  for (const t of results.tests) console.log((t.pass ? 'PASS ' : 'FAIL ') + t.id + ' (' + t.ms + 'ms)' + (t.pass ? '' : ' — ' + (t.error || '').split(/\r?\n/)[0]));
  return results.summary.allPassed ? 0 : 1;
}

function cleanupReverse() {
  if (mockReversed && mockPort) {
    try { adb('reverse', '--remove', 'tcp:' + mockPort); } catch (_) {}
    mockReversed = false;
  }
}

main().then(async (code) => {
  try { if (cdp) cdp.close(); } catch (_) {}
  cleanupReverse();
  try { if (mock) await mock.close(); } catch (_) {}
  process.exit(code);
}).catch(async (e) => {
  console.error('FATAL', e && e.stack || e);
  results.summary = { total: results.tests.length, passed: results.tests.filter((t) => t.pass).length, failed: results.tests.filter((t) => !t.pass).length, allPassed: false, fatal: String(e && e.stack || e).slice(0, 2000) };
  try { save(); } catch (_) {}
  try { if (cdp) cdp.close(); } catch (_) {}
  cleanupReverse();
  try { if (mock) await mock.close(); } catch (_) {}
  process.exit(2);
});
