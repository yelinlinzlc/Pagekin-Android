'use strict';

/*
 * 书童 Pagekin — P2-6b 设备端验收：生成运行时垂直切片（LLM 协议层 + generation controller/owner）
 * 设备：MEmu 127.0.0.1:21503（Android 9 / x86_64 / Node 24.5）；通过 CDP 驱动 WebView 的 window.aiNovelAPI。
 *
 * 架构：设备上的真实 pagekin-host（328 通道 = 305 上游 controller + 23 host:*）通过 `adb reverse tcp:<port>`
 * 访问运行在 Windows 宿主 Node 上的本地 OpenAI 兼容 mock LLM（复用 host/llm/support/mock-server.mjs，
 * 仅 127.0.0.1 回环，不访问外网）：llm:test-connection / llm:discover-models 走 JSON 路由，
 * generation:execute 走 SSE 流式路由（10–20 个中文分片，约 1.2–1.9s 完成）。
 *
 * 覆盖步骤：
 *   1) host.boot            宿主启动：328 通道 = 305 上游 + 23 host:*；generation/llm 通道齐全；启动日志/Keystore
 *   2) llm.config           llm:save-model / set-default-model / set-stage-model / list-models → VELA_HOME/models.json 落盘
 *   3) llm.connect          llm:test-connection（成功 + 401 失败封套）、llm:discover-models（/v1/models）
 *   4) project.seed         dialog 预设 → dialog:select-folder → project:create → project:open（session lease）
 *                           → project_core / blueprint ch1+ch2 / character roster 写入
 *   5) generation.prepare   generation:prepare-draft-context（真实 owner 捕获 v2 知识快照/材料预算/preparationId）；缺会话拒绝
 *   6) generation.complete  generation:begin → generation:execute（mock SSE 12 分片）→ ipc:event 收 generation:snapshot
 *                           流式/完成事件；记录事件序列/首片/完成耗时；校验 mock 请求形状与流正常关闭
 *   7) generation.commit    generation:compose-visible → generation:commit-draft（幂等重放）→ db:draft-get-full/list/latest
 *                           校验正文/版本/来源绑定；generation:read-context / read-visible-composition / read / list；
 *                           db:get-llm-stats / get-llm-history
 *   8) generation.cancel    另起生成：收到含正文进度的 ≥3 条 snapshot 事件后 generation:cancel → SSE 流提前关闭、
 *                           事件停止、execute 返回 cancelled/incomplete、草稿未污染、恢复候选/read-context 语义
 *   9) generation.errors    负向：无会话 generation 调用被拒（GENERATION_PROJECT_SESSION_REQUIRED）；重复 cancel 幂等
 *  10) restart.persist      force-stop 重启（新 Node 进程）：通道 328、generation:list/read 持久化、
 *                           草稿内容/版本仍在、模型配置与默认/阶段模型仍在、LLM 统计历史仍在
 *  11) log.health           logcat：无 FATAL / 无 hostBootFailed / 无未捕获异常 / 无 bridge:node-error / 无意外 NodejsPlugin error
 *
 * 结果写入 app/build-output/generation-e2e-results.json（含 summary）。
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build-output');
const OUT_FILE = process.env.PK_RESULTS_FILE ? path.resolve(process.env.PK_RESULTS_FILE) : path.join(OUT_DIR, 'generation-e2e-results.json');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const SERIAL = process.env.PK_SERIAL || '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const CDP_PORT = Number(process.env.CDP_PORT || 9227);
const HOST_DATA_DIR = '/data/data/' + PKG + '/files';
const EXPECTED_KEYSTORE_BACKEND = 'android_keystore_cached_aes256gcm';
const EXPECTED_CHANNELS = { total: 328, upstream: 305, test: 23 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const sha = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// 测试数据（与 host/entry/test/07-generation-runtime.test.mjs 同一套中文草稿，303 个 Han 单位 / 342 code points）
// ---------------------------------------------------------------------------
const P1 = '雪落了三日，青石镇的屋檐都压弯了。沈青推开药铺的门，风卷着碎雪扑进来，灯影摇晃。柜台后那只旧铜镜安静地躺着，镜背的云纹上积了一层薄灰。他用袖口擦去灰尘，镜面映出灯火，也映出一张陌生的脸。那张脸并不属于他，眉眼却像极了他早逝的兄长。';
const P2 = '沈青屏住呼吸，听见巷口传来脚步声，一声比一声近。他合上药铺的门板，把铜镜揣进怀里，又从抽屉深处摸出师父留下的半张药方。药方背面写着四个小字：镜中有客。窗外风雪更急，远处传来更夫的梆子声。他吹灭油灯，在黑暗里握紧了那枚微凉的铜镜，心里默念着师父的叮嘱。';
const P3 = '夜色渐深，药铺后院的枯井里忽然传来水声。沈青推开窗，看见井沿上坐着一个穿白衣的人，正低头擦拭一面与他一模一样的铜镜。那人抬起头来，隔着漫天风雪朝他笑了一笑，嘴唇无声地动了动，像是在说：你终于来了。';
const DRAFT_TEXT = [P1, P2, P3].join('\n\n');
const DRAFT_TEXT_CANCELLED = DRAFT_TEXT.replace('雪落了三日', '雨落了三日');
const SYSTEM_PROMPT = '你是一位中文网络小说写作助手，只输出正文。';
const USER_PROMPT = [
  '【章节信息】第1章 雪夜归人：雪夜拾得铜镜；人物：沈青',
  '【作品设定】仙侠；冷峻紧凑，白描为主；少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。',
  '【要求】写约300字中文正文，分为三段，直接输出正文。',
].join('\n\n');
const AUTHOR_INPUTS = [
  { id: 'draft:chapter-info', text: JSON.stringify({ chapterNumber: 1, title: '雪夜归人', keyEvents: '雪夜拾得铜镜', characters: ['沈青'], povCharacter: '沈青' }) },
  { id: 'draft:author-config', text: JSON.stringify({ genre: '仙侠', writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', totalChapters: 60, wordsPerChapter: 2800 }) },
  { id: 'draft:target-units', text: '300' },
];
const KNOWLEDGE_QUERY = { version: 2, fields: [{ kind: 'title', text: '雪夜归人' }, { kind: 'events', text: '雪夜拾得铜镜' }, { kind: 'names', text: '沈青' }] };
const AUTHOR_UNITS = Buffer.byteLength('作者材料', 'utf8');
const MATERIAL_DECISION = {
  version: 1, verdict: 'admitted', promptHash: sha(USER_PROMPT),
  capacity: { maxInputUnits: 8 * 1024 * 1024, methodVersion: 'utf8-bytes-v1', admittedUnits: AUTHOR_UNITS },
  coverage: { required: 1, included: 1, complete: true },
  included: [{ sourceId: 'author:required', revision: 1, contentHash: sha('作者材料'), category: 'author', required: true, units: AUTHOR_UNITS }],
  omitted: [],
};
const BLUEPRINT_1 = {
  chapterNumber: 1, title: '雪夜归人', role: '开篇', purpose: '引入主角', keyEvents: '雪夜拾得铜镜', characters: ['沈青'],
  suspenseHook: '镜中多了一道影子', userGuidance: '克制留白', notes: '', notesUpdatedAt: '',
  startState: '风雪夜归', endState: '得镜入局', mustAvoid: '', povCharacter: '沈青',
};
const PREP_REQUEST = (modelId) => ({
  chapterNumber: 1, modelId, promptKeys: ['first_chapter_draft'], skillStages: ['drafting'],
  authorInputs: AUTHOR_INPUTS, query: KNOWLEDGE_QUERY, selectedDraftIds: [],
});
const EXEC_TASK = {
  purpose: 'chapter-draft', output: 'visible-text', reasoningStage: 'drafting',
  budgetDemand: { kind: 'draft-units', writingLanguage: 'zh-CN', requestedUnits: 300, segmentable: false },
  messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: USER_PROMPT }],
};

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
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP 连接已关闭'));
      }
      this.pending.clear();
    };
  }
  send(method, params = {}, timeoutMs = 60000) {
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
    }, opts.timeoutMs || 60000);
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
  // 预期噪声：Node SQLite ExperimentalWarning、慢调用/事件循环抖动诊断（上游 ipc-slow-call-log 非错误日志）、
  // 取消生成时上游 OpenAIProvider 对已中止流读取器的 console.warn（Error 多行 stack 续行）。
  const ALLOWED = /ExperimentalWarning: SQLite|trace-warnings|\[ipc-slow\]|\[event-loop-lag\]|\[ignored\] Failed to cancel .* stream reader|\[ai-novel\]/;
  const CONTINUATION = /E NodejsPlugin:\s+(at |code:|note:|\}|\)|\]|Error:|DOMException|GENERATION_STOPPED)/;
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
  const nonce = 'p26b-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
  const projectName = 'P26b作品-' + nonce;
  results.state = { nonce, projectName };
  save();

  // Local OpenAI-compatible mock on the Windows host, reachable from the device via `adb reverse`.
  const mockModule = await import(pathToFileURL(path.resolve(__dirname, '../../host/llm/support/mock-server.mjs')).href);
  mock = await mockModule.startMockServer();
  mockPort = mock.port;
  const model = {
    id: 'mock-local-writer-' + nonce,
    name: '本地 Mock 写作模型',
    provider: 'custom',
    protocol: 'openai',
    modelName: 'mock-writer',
    apiKey: 'sk-local-test-key-1234567890',
    baseUrl: 'http://127.0.0.1:' + mockPort + '/v1',
    temperature: 0.7,
    maxTokens: 4096,
    capabilities: { contextWindowTokens: 32768, maxOutputTokens: 4096, reasoning: false, structuredOutput: false, usage: false },
    purposes: ['generation'],
  };
  results.state.model = { id: model.id, modelName: model.modelName, baseUrl: model.baseUrl, maxTokens: model.maxTokens };
  const reverseOut = adbOk('reverse', 'tcp:' + mockPort, 'tcp:' + mockPort);
  mockReversed = true;
  const reverseList = adb('reverse', '--list').out;
  results.environment.mock = { port: mockPort, origin: mock.origin, reverse: 'tcp:' + mockPort + ' -> tcp:' + mockPort, reverseOut, reverseList, baseUrl: model.baseUrl };
  save();
  console.log('[mock] host loopback ' + mock.origin + ' reversed on device via adb reverse tcp:' + mockPort);

  runAsSh('mkdir -p files/projects');

  const cold = await coldStart();
  results.environment.coldStart = { pid: cold.pid, amStart: cold.launch, target: cold.target };
  results.meta.pid = cold.pid;
  results.environment.bridgeInfo = await cdp.evalJson('(() => window.__pkBridge.info())()');

  let dataDir = HOST_DATA_DIR;
  let globalGeneration = null;
  const ctxOf = (p) => ({ projectId: p.id, leaseId: p.sessionLease, projectPath: p.path });

  // ---------------- 1. 宿主启动信息 ----------------
  await step('host.boot', '真实 pagekin-host：328 通道 = 305 上游 + 23 host:*；generation/llm 通道齐全；真实 Keystore / 路径关系', async () => {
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
    const required = [
      'generation:prepare-draft-context', 'generation:begin', 'generation:execute', 'generation:cancel', 'generation:read',
      'generation:read-context', 'generation:list', 'generation:compose-visible', 'generation:commit-draft', 'generation:resume',
      'generation:restart', 'generation:discard-candidate', 'generation:read-visible-composition',
      'character-proposal:stage', 'character-identity:read', 'finalized-character:read-context', 'finalization-generation:begin',
      'graph-generation:begin', 'legacy-roster:begin', 'review-revision:prepare', 'import-generation:execute', 'editor-inline:begin',
      'llm:list-models', 'llm:save-model', 'llm:set-default-model', 'llm:get-default-model', 'llm:test-connection', 'llm:discover-models',
      'llm:set-stage-model', 'llm:get-stage-models', 'llm:delete-model',
      'project:create', 'project:open', 'db:project-core-update', 'db:blueprint-upsert', 'db:character-roster-commit',
      'db:draft-get-full', 'db:draft-list', 'db:draft-get-latest', 'db:get-llm-stats', 'db:get-llm-history',
      'dialog:select-folder', 'unsaved-edits:read',
    ];
    for (const c of required) assert(ch.upstreamChannels.includes(c), '缺少上游通道 ' + c, ch.upstreamChannels.length);
    const generationChannels = ch.upstreamChannels.filter((c) => c.startsWith('generation:'));
    assert(generationChannels.length === 24, 'generation:* 应为 24 条', generationChannels.length);
    const llmChannels = ch.upstreamChannels.filter((c) => c.startsWith('llm:'));
    assert(llmChannels.length === 14, 'llm:* 应为 14 条', llmChannels.length);
    for (const h of ['host:create-project', 'host:open-project', 'host:echo', 'host:dialog-queue']) {
      assert(ch.testChannels.includes(h), '缺少 host:* 通道 ' + h, ch.testChannels.length);
    }
    assert(r.info.ok === true && r.info.protocol === 1 && r.info.version === '0.2.0' && r.info.schemaVersion === 13 && r.info.blockedCode === null, 'runtime-info 头部异常', { ok: r.info.ok, version: r.info.version, schemaVersion: r.info.schemaVersion, blocked: r.info.blockedCode });
    assert(typeof r.info.globalGeneration === 'string' && /^[a-f0-9-]{36}$/.test(r.info.globalGeneration), 'globalGeneration 异常', r.info.globalGeneration);
    assert(r.info.paths.userData === HOST_DATA_DIR + '/ai-novel-writer' && r.info.paths.projectsDir === HOST_DATA_DIR + '/projects', '路径关系异常', r.info.paths);
    assert(r.info.paths.velaHome === HOST_DATA_DIR + '/ai-novel-writer-data/generations/' + r.info.globalGeneration, 'VELA_HOME 关系异常', r.info.paths.velaHome);
    assert(r.diag.started === true && r.diag.closed === false && r.diag.windowCount === 1 && r.diag.httpProxyCompat === 'polyfilled', '诊断状态异常', r.diag);
    assert(r.diag.safeStorage.available === true && r.diag.safeStorage.backend === EXPECTED_KEYSTORE_BACKEND, 'Keystore backend 异常', r.diag.safeStorage);
    assert(Array.isArray(r.diag.hostErrors) && r.diag.hostErrors.length === 0 && Array.isArray(r.diag.transportErrors) && r.diag.transportErrors.length === 0, 'host/transport 错误非空', { host: r.diag.hostErrors, transport: r.diag.transportErrors });
    assert(Array.isArray(r.warnings) && r.warnings.length === 0, 'shim warnings 非空', r.warnings);
    assert(r.pb && r.pb.node && r.pb.node.host === 'pagekin-host-entry' && r.pb.node.channels === 328 && r.pb.node.schemaVersion === 13, '__pkBridge nodeInfo 异常', r.pb && r.pb.node);
    const logRaw = appTagLogcat();
    const startup = parseHostStartup(logRaw);
    assert(startup && startup.channels && startup.channels.total === 328 && startup.channels.upstream === 305 && startup.channels.test === 23, '启动日志通道数异常或缺失', startup && startup.channels);
    assert(startup.tmpDir === HOST_DATA_DIR + '/tmp' && startup.safeStorage && startup.safeStorage.backend === EXPECTED_KEYSTORE_BACKEND, '启动日志 tmpDir/Keystore 异常', { tmpDir: startup.tmpDir, safe: startup.safeStorage });
    dataDir = r.info.paths.dataDir;
    globalGeneration = r.info.globalGeneration;
    results.state.globalGeneration = globalGeneration;
    results.state.dataDir = dataDir;
    results.state.velaHome = r.info.paths.velaHome;
    results.environment.hostBoot = { channels: { total: ch.total, upstream: ch.upstream, test: ch.test, generationPrefix: generationChannels.length, llmPrefix: llmChannels.length }, timings: r.info.timings, startup, safeStorage: r.diag.safeStorage, paths: r.info.paths };
    return { ping: r.ping, channels: { total: ch.total, upstream: ch.upstream, test: ch.test }, generationChannels: generationChannels.length, llmChannels: llmChannels.length, startup, paths: r.info.paths };
  });
  assert(globalGeneration, 'host.boot 失败，后续步骤无法继续');

  // ---------------- 2. 模型配置（llm:* 写通道） ----------------
  await step('llm.config', 'llm:save-model / set-default-model / set-stage-model / get-default-model / get-stage-models / list-models → VELA_HOME/models.json 落盘', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const model = ${JSON.stringify(model)};
      const saved = await __ok('llm:save-model', model);
      const setDefault = await __ok('llm:set-default-model', model.id);
      const setStage = await __ok('llm:set-stage-model', { stage: 'drafting', modelId: model.id });
      const getDefault = await __ok('llm:get-default-model');
      const getStage = await __ok('llm:get-stage-models');
      const listed = await __ok('llm:list-models');
      const badStage = await __ok('llm:set-stage-model', { stage: 'not-a-stage', modelId: model.id });
      return { saved, setDefault, setStage, getDefault, getStage, listed, badStage };
    })()`, { timeoutMs: 20000 });
    assert(r.saved && r.saved.success === true, 'llm:save-model 失败', r.saved);
    assert(r.setDefault && r.setDefault.success === true, 'llm:set-default-model 失败', r.setDefault);
    assert(r.setStage && r.setStage.success === true && r.setStage.stageModelIds && r.setStage.stageModelIds.drafting === model.id, 'llm:set-stage-model 失败', r.setStage);
    assert(r.getDefault === model.id, 'llm:get-default-model 不一致', r.getDefault);
    assert(r.getStage && r.getStage.drafting === model.id, 'llm:get-stage-models 缺少 drafting', r.getStage);
    assert(Array.isArray(r.listed) && r.listed.length >= 1 && r.listed.some((m) => m.id === model.id), 'llm:list-models 缺少新模型', r.listed);
    const savedModel = r.listed.find((m) => m.id === model.id);
    assert(savedModel.protocol === 'openai' && Array.isArray(savedModel.purposes) && savedModel.purposes.includes('generation') && savedModel.baseUrl === model.baseUrl, 'llm:list-models 归一化字段异常', savedModel);
    assert(r.badStage && r.badStage.success === false && r.badStage.failure && r.badStage.failure.code === 'LLM_STAGE_MODEL_REQUEST_INVALID', '非法 stage 应结构化失败', r.badStage);
    // 落盘校验：VELA_HOME/models.json + config.json
    const modelsJson = runAsSh('cat files/ai-novel-writer-data/generations/' + globalGeneration + '/models.json');
    const configJson = runAsSh('cat files/ai-novel-writer-data/generations/' + globalGeneration + '/config.json');
    const storedModels = JSON.parse(modelsJson);
    const storedConfig = JSON.parse(configJson);
    assert(Array.isArray(storedModels) && storedModels.some((m) => m.id === model.id && m.baseUrl === model.baseUrl && m.protocol === 'openai' && m.modelName === 'mock-writer'), 'models.json 内容异常', storedModels.map((m) => m.id));
    assert(storedConfig.defaultModelId === model.id && storedConfig.stageModelIds && storedConfig.stageModelIds.drafting === model.id, 'config.json 默认/阶段模型未落盘', { defaultModelId: storedConfig.defaultModelId, stageModelIds: storedConfig.stageModelIds });
    return { saved: r.saved, setDefault: r.setDefault, setStage: r.setStage.stageModelIds, getDefault: r.getDefault, listCount: r.listed.length, storedModel: { id: savedModel.id, protocol: savedModel.protocol, purposes: savedModel.purposes, baseUrl: savedModel.baseUrl, maxTokens: savedModel.maxTokens }, badStage: r.badStage.failure, modelsJsonBytes: modelsJson.length };
  });

  // ---------------- 3. LLM 连接测试 + 模型发现（真实 provider 走 adb reverse） ----------------
  await step('llm.connect', 'llm:test-connection（mock 正常 + 401 失败封套）与 llm:discover-models 经 adb reverse 访问宿主 loopback mock', async () => {
    mock.reset(); mock.setScenario('slow');
    const conn = await cdp.evalJson(`(async () => { ${PAGE_HELPERS} return await __ok('llm:test-connection', ${JSON.stringify(model)}); })()`, { timeoutMs: 20000 });
    const connReq = mock.lastRequest();
    assert(conn && conn.success === true, 'llm:test-connection 应成功', conn);
    assert(connReq && connReq.method === 'POST' && connReq.path === '/v1/chat/completions' && connReq.body && connReq.body.stream === false && connReq.body.model === 'mock-writer', '连接测试请求形状异常', connReq && { method: connReq.method, path: connReq.path, stream: connReq.body && connReq.body.stream, model: connReq.body && connReq.body.model });
    assert(connReq.headers.authorization === 'Bearer sk-local-test-key-1234567890', '连接测试 Authorization 头异常', connReq.headers.authorization);

    mock.reset(); mock.setScenario('slow');
    const discovery = await cdp.evalJson(`(async () => { ${PAGE_HELPERS} return await __ok('llm:discover-models', ${JSON.stringify(model)}); })()`, { timeoutMs: 20000 });
    assert(discovery && discovery.success === true, 'llm:discover-models 应成功', discovery);
    const ids = discovery.models.map((m) => m.id);
    assert(ids.includes('mock-gpt') && ids.includes('qwen3:14b'), 'llm:discover-models 返回列表异常', ids);
    const discoverReq = mock.lastRequest();

    mock.reset(); mock.setScenario('http-401');
    const failed = await cdp.evalJson(`(async () => { ${PAGE_HELPERS} return await __ok('llm:test-connection', ${JSON.stringify(model)}); })()`, { timeoutMs: 20000 });
    assert(failed && failed.success === false && failed.failure && typeof failed.failure.code === 'string' && failed.failure.code.length > 0, '401 连接测试应返回失败封套', failed);
    mock.reset();
    return { connection: conn, connectionRequest: { method: connReq.method, path: connReq.path, stream: connReq.body.stream, model: connReq.body.model }, discovery: { success: discovery.success, ids }, discoverPath: discoverReq && discoverReq.path, failed401: { success: failed.success, code: failed.failure.code } };
  });

  // ---------------- 4. 种子项目（真实 project/db 通道） ----------------
  await step('project.seed', 'dialog:select-folder → project:create → project:open（session lease）→ project_core / blueprint ch1+ch2 / character roster', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      await __ok('host:dialog-queue', { kind: 'pickDirectory', value: ${JSON.stringify(HOST_DATA_DIR + '/projects')} });
      const grant = await __ok('dialog:select-folder', 'project-create');
      const created = await __ok('project:create', { name: ${JSON.stringify(projectName)}, parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' }, 'req-p26b-create-A');
      const t0 = performance.now();
      const opened = await __ok('project:open', created.projectPath, 'req-p26b-open-A');
      const openMs = Math.round((performance.now() - t0) * 10) / 10;
      const ctx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
      const pp = opened.project.path;
      const coreUpdate = await __ok('db:project-core-update', { writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', synopsis: '一枚铜镜，一桩旧案，一个雪夜归人。', totalChapters: 60, wordsPerChapter: 2800 }, pp, ctx);
      const bp1 = await __ok('db:blueprint-upsert', ${JSON.stringify(BLUEPRINT_1)}, pp, ctx);
      const bp2 = await __ok('db:blueprint-upsert', { ...${JSON.stringify(BLUEPRINT_1)}, chapterNumber: 2, title: '第二章 铜镜微凉', keyEvents: '镜中多影' }, pp, ctx);
      const roster = await __ok('db:character-roster-commit', { intent: 'manual_edit', schemaVersion: 1, operationId: 'op-p26b-char-1', expectedRevision: 0, expectedIdentityRevision: 0, entries: [{ characterId: 'draft:11111111-1111-4111-8111-111111111111', name: '沈青', role: 'protagonist', gender: '男', age: '十七', appearance: '青衫', personality: '沉静', background: '药铺学徒', abilities: '', motivation: '查明旧案', relationships: [], arc: '', notes: '' }] }, pp, ctx);
      const core = await __ok('db:project-core-get', pp, ctx);
      const blueprints = await __ok('db:blueprint-get-all', pp, ctx);
      const characters = await __ok('db:character-get-all', pp, ctx);
      return { grant, created, opened: { success: opened.success, dbReady: opened.dbReady, id: opened.project.id, path: opened.project.path, lease: opened.project.sessionLease }, openMs, ctx, coreUpdate, bp1, bp2, roster, core: { projectName: core.projectName, genre: core.genre, writingStyle: core.writingStyle, totalChapters: core.totalChapters, wordsPerChapter: core.wordsPerChapter }, blueprints: blueprints.map((b) => ({ chapterNumber: b.chapterNumber, title: b.title })), characters: characters.map((c) => ({ characterId: c.characterId, name: c.name, role: c.role })) };
    })()`, { timeoutMs: 60000 });
    assert(r.created && r.created.success === true && /^[0-9a-f-]{36}$/.test(r.created.projectId), 'project:create 失败', r.created);
    assert(r.created.projectPath === HOST_DATA_DIR + '/projects/' + projectName, 'projectPath 异常', r.created.projectPath);
    assert(r.opened.success === true && r.opened.dbReady === true && /^[0-9a-f-]{36}$/.test(r.opened.lease), 'project:open 失败', r.opened);
    assert(r.coreUpdate && r.coreUpdate.success === true && r.bp1.success === true && r.bp2.success === true && r.roster.success === true && r.roster.receipt.revision === 1, '种子数据写入失败', { core: r.coreUpdate, bp1: r.bp1, bp2: r.bp2, roster: r.roster && r.roster.success });
    assert(r.core.projectName === projectName && r.core.genre === '仙侠' && r.core.totalChapters === 60 && r.core.wordsPerChapter === 2800, 'project-core 回读异常', r.core);
    assert(r.blueprints.length === 2 && r.blueprints[0].title === '雪夜归人' && r.blueprints[1].title === '第二章 铜镜微凉', 'blueprint 回读异常', r.blueprints);
    assert(r.characters.length === 1 && r.characters[0].name === '沈青' && r.characters[0].role === 'protagonist', 'character 回读异常', r.characters);
    results.state.project = { id: r.created.projectId, name: projectName, path: r.created.projectPath };
    results.state.ctx = r.ctx;
    return { created: { success: r.created.success, projectId: r.created.projectId, projectPath: r.created.projectPath }, opened: r.opened, openMs: r.openMs, core: r.core, blueprints: r.blueprints, characters: r.characters };
  });
  const pp = results.state.project ? results.state.project.path : null;
  const ctx = results.state.ctx || null;
  assert(pp && ctx, 'project.seed 失败，后续步骤无法继续');

  // ---------------- 5. 准备草稿上下文 ----------------
  await step('generation.prepare', 'generation:prepare-draft-context：真实 owner 捕获 v2 知识快照（absent KB → 空 lanes / searched）/ materialBudget / preparationId；缺会话拒绝', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const prepReq = ${JSON.stringify(PREP_REQUEST(model.id))};
      const ctx = ${JSON.stringify(ctx)};
      const t0 = performance.now();
      const prepared = await __ok('generation:prepare-draft-context', prepReq, ctx);
      const ms = Math.round((performance.now() - t0) * 10) / 10;
      const missingSession = await __call('generation:prepare-draft-context', prepReq);
      return { prepared, ms, missingSession };
    })()`, { timeoutMs: 30000 });
    const prep = r.prepared;
    assert(prep && /^[0-9a-f-]{36}$/.test(prep.preparationId), 'preparationId 异常', prep && prep.preparationId);
    assert(prep.knowledgeSnapshot && prep.knowledgeSnapshot.version === 2 && prep.knowledgeSnapshot.purpose === 'chapter-draft' && prep.knowledgeSnapshot.chapterNumber === 1, 'knowledgeSnapshot 版本/用途异常', prep.knowledgeSnapshot && { version: prep.knowledgeSnapshot.version, purpose: prep.knowledgeSnapshot.purpose, chapterNumber: prep.knowledgeSnapshot.chapterNumber });
    assert(deepEqual(prep.knowledgeSnapshot.query, KNOWLEDGE_QUERY), 'knowledgeSnapshot.query 不一致', prep.knowledgeSnapshot.query);
    assert(prep.knowledgeSnapshot.outcome && prep.knowledgeSnapshot.outcome.kind === 'searched', 'knowledgeSnapshot.outcome 应为 searched（空知识库）', prep.knowledgeSnapshot.outcome);
    assert(deepEqual(prep.knowledgeSnapshot.lanes, [{ lane: 'author', documents: 0, staleDocuments: 0 }, { lane: 'history', documents: 0, staleDocuments: 0 }]), 'knowledgeSnapshot.lanes 异常', prep.knowledgeSnapshot.lanes);
    assert(Array.isArray(prep.knowledgeSnapshot.passages) && prep.knowledgeSnapshot.passages.length === 0, 'passages 应为空', prep.knowledgeSnapshot.passages && prep.knowledgeSnapshot.passages.length);
    assert(deepEqual(prep.knowledgeSnapshot.ranking, { method: 'original', candidateCount: 0, reason: 'not-configured' }), 'ranking 异常', prep.knowledgeSnapshot.ranking);
    assert(deepEqual(prep.selectedDrafts, []), 'selectedDrafts 应为空', prep.selectedDrafts);
    assert(deepEqual(prep.materialBudget, { contextWindowTokens: 32768, contextWindowSource: 'manual', reservedOutputTokens: 4096, safetyMarginTokens: 512, inputTokens: 28160 }), 'materialBudget 异常', prep.materialBudget);
    assert(r.missingSession && r.missingSession.ok === false && r.missingSession.error && /GENERATION_PROJECT_SESSION_REQUIRED/.test(r.missingSession.error.message), '缺会话应被拒绝', r.missingSession);
    results.state.prepared = prep;
    return { ms: r.ms, preparationId: prep.preparationId, knowledge: { version: prep.knowledgeSnapshot.version, outcome: prep.knowledgeSnapshot.outcome, lanes: prep.knowledgeSnapshot.lanes, passages: prep.knowledgeSnapshot.passages.length, ranking: prep.knowledgeSnapshot.ranking }, materialBudget: prep.materialBudget, selectedDrafts: prep.selectedDrafts.length, missingSession: r.missingSession.error };
  });
  assert(results.state.prepared, 'generation.prepare 失败，后续步骤无法继续');

  // ---------------- 6. 完整生成：begin → execute（mock SSE 12 分片）→ generation:snapshot 事件 ----------------
  let view1 = null;
  let receipt1 = null;
  await step('generation.complete', 'generation:begin → generation:execute：mock SSE 12 分片流式生成中文草稿（约 1.2s）；ipc:event 收集 generation:snapshot 序列/首片/完成耗时', async () => {
    const chunks = splitChunks(DRAFT_TEXT, 12);
    mock.reset();
    mock.setRawChunks(openAiFrames(chunks, chunks.map(() => 100)));
    const beginReq = {
      operation: 'chapter-draft', uiActionNonce: 'p26b-nonce-1', modelId: model.id, chapterNumber: 1,
      selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
      promptKeys: ['first_chapter_draft'], skillStages: ['drafting'], authorInputs: AUTHOR_INPUTS,
      output: 'visible-text', preparationId: results.state.prepared.preparationId, materialDecision: MATERIAL_DECISION,
    };
    // handle 在 begin 之后才能确定：在页面内组装 execute 请求。
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const ctx = ${JSON.stringify(ctx)};
      const beginReq = ${JSON.stringify(beginReq)};
      const task = ${JSON.stringify(EXEC_TASK)};
      const snapshots = [];
      let t0 = performance.now();
      const mark = (s) => ({
        atMs: Math.round((performance.now() - t0) * 10) / 10,
        text: s.text, textHash: s.textHash, status: s.status, revision: s.revision, durableRevision: s.durableRevision,
        artifactId: s.artifactId, attemptId: s.attemptId, runId: s.runId, rootActionId: s.rootActionId, epoch: s.epoch, projectId: s.projectId,
        diagnostics: s.diagnostics ? { elapsedMs: s.diagnostics.elapsedMs, endReason: s.diagnostics.endReason || null } : null,
      });
      const off = window.aiNovelAPI.on('generation:snapshot', (s) => { snapshots.push(mark(s)); });
      t0 = performance.now();
      const begin = await __ok('generation:begin', beginReq, ctx);
      const beginMs = Math.round((performance.now() - t0) * 10) / 10;
      const tExec = performance.now();
      const receipt = await __ok('generation:execute', { handle: begin.handle, invocationNonce: 'p26b-exec-1', task }, ctx);
      const execMs = Math.round((performance.now() - tExec) * 10) / 10;
      await new Promise((resolve) => setTimeout(resolve, 100));
      off();
      return { begin, beginMs, execMs, receipt, snapshots };
    })()`, { timeoutMs: 30000 });
    view1 = r.begin;
    receipt1 = r.receipt;
    assert(view1 && view1.status === 'running' && view1.operation === 'chapter-draft' && view1.nonReplayable === false, 'generation:begin 返回异常', view1 && { status: view1.status, operation: view1.operation, nonReplayable: view1.nonReplayable });
    assert(deepEqual(Object.keys(view1.handle).sort(), ['epoch', 'projectId', 'rootActionId', 'runId']), 'handle 字段异常', view1.handle);
    assert(view1.handle.projectId === ctx.projectId && view1.handle.epoch === ctx.leaseId, 'handle 身份异常', view1.handle);
    assert(Array.isArray(view1.artifacts) && view1.artifacts.length === 0 && view1.ledger && view1.ledger.physicalRequests === 0 && view1.ledger.blockedCode === null, 'begin 账本/产物初值异常', view1.ledger);
    assert(view1.ledger.policy.maxOutputPerRequest === 4096 && view1.ledger.policy.maxPhysicalRequests === 32, 'owner policy 预算异常', view1.ledger.policy);

    const outcome = receipt1.outcome;
    assert(outcome.status === 'completed' && outcome.finishReason === 'stop', 'execute outcome 应为 completed/stop', { status: outcome.status, finishReason: outcome.finishReason });
    assert(outcome.content === DRAFT_TEXT, 'execute 正文与 mock 草稿不一致', { len: outcome.content.length, expected: DRAFT_TEXT.length });
    assert(outcome.receipt.purpose === 'chapter-draft' && outcome.receipt.finishReason === 'stop' && outcome.receipt.failureCode === undefined, 'outcome.receipt 异常', { purpose: outcome.receipt.purpose, finishReason: outcome.receipt.finishReason, failureCode: outcome.receipt.failureCode });
    assert(outcome.receipt.model.id === model.id && outcome.receipt.capabilities.contextWindowTokens === 32768 && outcome.receipt.capabilities.maxOutputTokens === 4096, 'outcome.receipt 模型能力异常', outcome.receipt.capabilities);
    assert(outcome.receipt.budget.attempt === 1 && outcome.receipt.budget.maxAttempts === 32, 'outcome.receipt 预算位置异常', outcome.receipt.budget);
    assert(receipt1.run.handle.runId === view1.handle.runId && receipt1.run.artifacts.length === 1 && receipt1.run.artifacts[0].status === 'completed' && receipt1.run.artifacts[0].text === DRAFT_TEXT, 'execute 返回的 run view 异常', { artifacts: receipt1.run.artifacts.length, status: receipt1.run.artifacts[0] && receipt1.run.artifacts[0].status });

    const snaps = r.snapshots;
    assert(Array.isArray(snaps) && snaps.length >= 3, 'generation:snapshot 事件过少', snaps && snaps.length);
    const artifactId = outcome.receipt.visibleArtifact.artifactId;
    const attemptId = outcome.receipt.visibleArtifact.attemptId;
    let lastText = null;
    let firstTextSnap = null;
    for (const s of snaps) {
      assert(s.projectId === ctx.projectId && s.epoch === ctx.leaseId && s.runId === view1.handle.runId && s.rootActionId === view1.handle.rootActionId, 'snapshot 身份字段异常', { runId: s.runId });
      assert(s.artifactId === artifactId && s.attemptId === attemptId, 'snapshot artifactId/attemptId 异常', { artifactId: s.artifactId, attemptId: s.attemptId });
      assert(sha(s.text) === s.textHash, 'snapshot textHash 校验失败', { len: s.text.length });
      assert(Number.isSafeInteger(s.revision) && s.revision >= 0 && Number.isSafeInteger(s.durableRevision) && s.durableRevision <= s.revision && s.durableRevision >= 0, 'snapshot revision 异常', { revision: s.revision, durableRevision: s.durableRevision });
      assert(s.status === 'running' || s.status === 'completed', 'snapshot status 异常: ' + s.status);
      if (lastText !== null) assert(s.text.startsWith(lastText), 'snapshot 文本非追加式', { prev: lastText.length, next: s.text.length });
      lastText = s.text;
      if (!firstTextSnap && s.text.length > 0) firstTextSnap = s;
    }
    const completedSnap = snaps.find((s) => s.status === 'completed');
    assert(completedSnap && completedSnap.text === DRAFT_TEXT && completedSnap.textHash === sha(DRAFT_TEXT), '缺少 completed snapshot 或正文不一致', completedSnap && { len: completedSnap.text.length });
    assert(snaps.some((s) => s.status === 'running'), '缺少 running snapshot');
    const distinctLens = [...new Set(snaps.map((s) => s.text.length))];
    assert(distinctLens.length >= 2, 'snapshot 未体现正文进度', distinctLens);

    // mock 请求形状 + 正常流关闭
    assert(mock.requests.length === 1, 'mock 应收到 1 个流式请求', mock.requests.length);
    const req = mock.lastRequest();
    assert(req.method === 'POST' && req.path === '/v1/chat/completions' && req.body && req.body.stream === true && req.body.model === 'mock-writer', 'mock 流式请求形状异常', { method: req.method, path: req.path, stream: req.body && req.body.stream, model: req.body && req.body.model });
    assert(Array.isArray(req.body.messages) && req.body.messages.length === 2 && req.body.messages[0].role === 'system' && req.body.messages[0].content === SYSTEM_PROMPT && req.body.messages[1].role === 'user' && req.body.messages[1].content === USER_PROMPT, 'mock 请求消息体异常', req.body.messages && req.body.messages.map((m) => ({ role: m.role, len: m.content.length })));
    assert(typeof req.body.max_tokens === 'number' || typeof req.body.max_completion_tokens === 'number', 'mock 请求缺 max tokens 参数', { max_tokens: req.body.max_tokens, max_completion_tokens: req.body.max_completion_tokens });
    assert(req.headers.authorization === 'Bearer sk-local-test-key-1234567890', 'mock 请求 Authorization 异常', req.headers.authorization);
    assert(req.clientClosedEarly === false && req.destroyedByServer === false && req.chunksWritten === chunks.length + 4, 'mock 流未正常完整关闭', { chunksWritten: req.chunksWritten, total: chunks.length + 4, closedEarly: req.clientClosedEarly });
    assert(mock.requests.length === 1, 'mock 只应收到本次生成请求');

    results.state.view1 = view1;
    results.state.committedArtifactId = artifactId;
    results.state.run1Metrics = {
      beginMs: r.beginMs,
      execMs: r.execMs,
      totalMs: r.beginMs + r.execMs,
      snapshots: snaps.length,
      statuses: [...new Set(snaps.map((s) => s.status))],
      distinctTextLengths: distinctLens,
      firstSnapshotMs: snaps[0].atMs,
      firstTextSnapshotMs: firstTextSnap ? firstTextSnap.atMs : null,
      completedSnapshotMs: completedSnap.atMs,
      mockChunksWritten: req.chunksWritten,
      mockChunkCount: chunks.length,
      mockClientClosedEarly: req.clientClosedEarly,
    };
    return {
      handle: view1.handle,
      beginMs: r.beginMs,
      execMs: r.execMs,
      outcome: { status: outcome.status, finishReason: outcome.finishReason, contentLength: outcome.content.length, artifactId, attemptId, finishReasonReceipt: outcome.receipt.finishReason, budget: outcome.receipt.budget, capabilities: outcome.receipt.capabilities },
      events: {
        total: snaps.length,
        channels: ['generation:snapshot'],
        statuses: [...new Set(snaps.map((s) => s.status))],
        distinctTextLengths: distinctLens,
        firstSnapshotMs: snaps[0].atMs,
        firstTextSnapshotMs: firstTextSnap ? firstTextSnap.atMs : null,
        completedSnapshotMs: completedSnap.atMs,
        sequence: snaps.map((s) => ({ atMs: s.atMs, status: s.status, len: s.text.length, revision: s.revision, durableRevision: s.durableRevision })),
      },
      mockRequest: { method: req.method, path: req.path, stream: req.body.stream, model: req.body.model, messageRoles: req.body.messages.map((m) => m.role), chunksWritten: req.chunksWritten, totalFrames: chunks.length + 4, closedEarly: req.clientClosedEarly },
    };
  });
  assert(view1 && receipt1, 'generation.complete 失败，后续步骤无法继续');

  // ---------------- 7. 组装可见稿 → 提交草稿 → 校验落库/来源绑定/统计 ----------------
  let committed = null;
  await step('generation.commit', 'generation:compose-visible → generation:commit-draft（幂等重放）→ db:draft-get-full/list/latest 校验正文与来源绑定；stats/history；read-context/read/list', async () => {
    const artifactId = results.state.committedArtifactId;
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const ctx = ${JSON.stringify(ctx)};
      const pp = ${JSON.stringify(pp)};
      const handle = ${JSON.stringify(view1.handle)};
      const artifactId = ${JSON.stringify(artifactId)};
      const textHash = ${JSON.stringify(sha(DRAFT_TEXT))};
      const composition = await __ok('generation:compose-visible', handle, [artifactId], textHash, 'draft-visible-v3', ctx);
      const committed = await __ok('generation:commit-draft', { handle, chapterNumber: 1, source: 'write', expectedCompositionHash: textHash }, ctx);
      const replay = await __ok('generation:commit-draft', { handle, chapterNumber: 1, source: 'write', expectedCompositionHash: textHash }, ctx);
      const full = await __ok('db:draft-get-full', committed.id, pp, ctx);
      const latest = await __ok('db:draft-get-latest', 1, pp, ctx);
      const list = await __ok('db:draft-list', 1, pp, ctx);
      const readContext = await __ok('generation:read-context', { handle }, ctx);
      const visibleComposition = await __ok('generation:read-visible-composition', handle, ctx);
      const readView = await __ok('generation:read', handle, ctx);
      const runs = await __ok('generation:list', ['chapter-draft'], ctx);
      const stats = await __ok('db:get-llm-stats', pp, ctx);
      const history = await __ok('db:get-llm-history', 10, pp, ctx);
      return { composition, committed, replay, full, latest, list, readContext, visibleComposition, readView, runs, stats, history };
    })()`, { timeoutMs: 30000 });
    committed = r.committed;
    assert(r.composition.algorithm === 'draft-visible-v3' && r.composition.text === DRAFT_TEXT && r.composition.textHash === sha(DRAFT_TEXT), 'compose-visible 回执异常', { algorithm: r.composition.algorithm, textLen: r.composition.text.length, hash: r.composition.textHash });
    assert(deepEqual(r.composition.artifactIds, [artifactId]) && r.composition.sources.length === 1 && r.composition.sources[0].artifactId === artifactId && r.composition.sources[0].textHash === sha(DRAFT_TEXT), 'compose-visible 来源异常', r.composition.sources);
    assert(r.committed.success === true && typeof r.committed.id === 'number' && r.committed.version === 1 && r.committed.content === DRAFT_TEXT && r.committed.contentHash === sha(DRAFT_TEXT), 'commit-draft 回执异常', { id: r.committed.id, version: r.committed.version, hash: r.committed.contentHash });
    const replaySame = Boolean(r.replay && r.replay.success === true && r.replay.id === r.committed.id && r.replay.version === r.committed.version && r.replay.content === r.committed.content && r.replay.contentHash === r.committed.contentHash);
    assert(replaySame, 'commit-draft 重放应幂等返回同一回执', { first: { id: r.committed.id, version: r.committed.version }, replay: r.replay && { id: r.replay.id, version: r.replay.version, success: r.replay.success } });
    assert(r.full.id === r.committed.id && r.full.chapterNumber === 1 && r.full.version === 1 && r.full.status === 'draft' && r.full.source === 'write' && r.full.content === DRAFT_TEXT && r.full.wordCount === 303, 'db:draft-get-full 异常', { id: r.full.id, version: r.full.version, status: r.full.status, content: r.full.content === DRAFT_TEXT, wordCount: r.full.wordCount });
    assert(Array.isArray(r.full.sourceDependencies) && r.full.sourceDependencies.length === 0, 'sourceDependencies 应为空（无前稿/定稿依赖）', r.full.sourceDependencies);
    assert(r.latest && r.latest.id === r.committed.id && r.latest.version === 1 && r.latest.source === 'write' && !('content' in r.latest), 'db:draft-get-latest 元数据异常', r.latest && { id: r.latest.id, version: r.latest.version, keys: Object.keys(r.latest) });
    assert(Array.isArray(r.list) && r.list.length === 1 && r.list[0].id === r.committed.id && !('content' in r.list[0]), 'db:draft-list 异常', r.list && r.list.length);
    const rc = r.readContext;
    assert(rc.operation === 'chapter-draft' && rc.chapterNumber === 1 && rc.draftSave.kind === 'current' && deepEqual(rc.draftSave.receipt, { success: true, id: r.committed.id, version: 1, content: DRAFT_TEXT, contentHash: sha(DRAFT_TEXT) }), 'read-context draftSave 异常', { kind: rc.draftSave.kind, receipt: rc.draftSave.receipt && { id: rc.draftSave.receipt.id, version: rc.draftSave.receipt.version } });
    assert(rc.composition && rc.composition.algorithm === 'draft-visible-v3' && rc.composition.textHash === sha(DRAFT_TEXT) && rc.lastCompositionFinishReason === 'stop' && deepEqual(rc.attemptedPurposes, ['chapter-draft']), 'read-context composition 异常', { comp: rc.composition && rc.composition.textHash, finish: rc.lastCompositionFinishReason, attempted: rc.attemptedPurposes });
    assert(r.visibleComposition && r.visibleComposition.text === DRAFT_TEXT && r.visibleComposition.textHash === sha(DRAFT_TEXT), 'read-visible-composition 异常', r.visibleComposition && { hash: r.visibleComposition.textHash });
    const rv = r.readView;
    assert(rv.artifacts.length === 1 && rv.artifacts[0].status === 'completed' && rv.artifacts[0].text === DRAFT_TEXT && rv.artifacts[0].textHash === sha(DRAFT_TEXT), 'generation:read view 异常', { artifacts: rv.artifacts.length, status: rv.artifacts[0] && rv.artifacts[0].status });
    assert(['paused', 'completed'].includes(rv.status), 'commit 后 run status 异常: ' + rv.status);
    assert(rv.ledger.physicalRequests === 1 && rv.ledger.tokenLiability > 0 && rv.ledger.blockedCode === null, 'ledger 异常', rv.ledger);
    assert(rv.budgetDiagnostics.length === 1 && rv.budgetDiagnostics[0].finishReason === 'stop' && rv.budgetDiagnostics[0].actualState === 'settled' && rv.budgetDiagnostics[0].actual && rv.budgetDiagnostics[0].actual.input === 120 && rv.budgetDiagnostics[0].actual.completion === 180, 'budgetDiagnostics 异常', rv.budgetDiagnostics && rv.budgetDiagnostics[0]);
    assert(Array.isArray(r.runs) && r.runs.length === 1 && r.runs[0].handle.runId === view1.handle.runId && r.runs[0].operation === 'chapter-draft' && r.runs[0].status === rv.status, 'generation:list 异常', r.runs);
    assert(r.stats.totalCalls === 1 && r.stats.successfulCalls === 1 && r.stats.failedCalls === 0 && r.stats.knownUsageCalls === 1 && r.stats.totalPromptTokens === 120 && r.stats.totalCompletionTokens === 180 && r.stats.totalTokens === 300, 'db:get-llm-stats 异常', r.stats);
    assert(Array.isArray(r.history) && r.history.length === 1 && r.history[0].purpose === 'chapter-draft' && r.history[0].modelId === model.id && r.history[0].modelName === '本地 Mock 写作模型' && r.history[0].success === 1 && r.history[0].finishReason === 'stop' && r.history[0].totalTokens === 300, 'db:get-llm-history 异常', r.history && r.history[0]);
    results.state.committed = { id: r.committed.id, version: r.committed.version, contentHash: r.committed.contentHash };
    results.state.run1Status = rv.status;
    results.state.run1 = r.runs[0];
    return {
      composition: { algorithm: r.composition.algorithm, textLength: r.composition.text.length, textHash: r.composition.textHash, artifactIds: r.composition.artifactIds, sources: r.composition.sources },
      committed: { success: r.committed.success, id: r.committed.id, version: r.committed.version, contentLength: r.committed.content.length, contentHash: r.committed.contentHash, replayIdempotent: replaySame, replay: { success: r.replay.success, id: r.replay.id, version: r.replay.version } },
      draft: { full: { id: r.full.id, chapterNumber: r.full.chapterNumber, version: r.full.version, status: r.full.status, source: r.full.source, wordCount: r.full.wordCount, contentLength: r.full.content.length, sourceDependencies: r.full.sourceDependencies }, latest: { id: r.latest.id, version: r.latest.version, source: r.latest.source, hasContent: 'content' in r.latest }, listLength: r.list.length },
      readContext: { operation: rc.operation, draftSaveKind: rc.draftSave.kind, receipt: rc.draftSave.receipt && { id: rc.draftSave.receipt.id, version: rc.draftSave.receipt.version, contentHash: rc.draftSave.receipt.contentHash }, compositionHash: rc.composition && rc.composition.textHash, lastFinishReason: rc.lastCompositionFinishReason, attemptedPurposes: rc.attemptedPurposes },
      readView: { status: rv.status, artifacts: rv.artifacts.map((a) => ({ status: a.status, textLength: a.text.length, revision: a.revision })), ledger: rv.ledger, budget: rv.budgetDiagnostics },
      generationList: r.runs.map((x) => ({ runId: x.handle.runId, status: x.status, operation: x.operation })),
      llmStats: r.stats,
      llmHistory: r.history.map((h) => ({ modelId: h.modelId, modelName: h.modelName, purpose: h.purpose, success: h.success, finishReason: h.finishReason, totalTokens: h.totalTokens, promptTokens: h.promptTokens, completionTokens: h.completionTokens })),
    };
  });
  assert(committed, 'generation.commit 失败，后续步骤无法继续');

  // ---------------- 8. 取消：流式中途 generation:cancel ----------------
  let view2 = null;
  await step('generation.cancel', '另起生成：收到含正文进度的 ≥3 条 generation:snapshot 后 generation:cancel → SSE 流提前关闭 / 事件停止 / 草稿未污染 / 恢复候选与 read-context 语义', async () => {
    mock.reset();
    const chunks2 = splitChunks(DRAFT_TEXT_CANCELLED, 16);
    mock.setRawChunks(openAiFrames(chunks2, chunks2.map(() => 120)));
    const prep2 = await cdp.evalJson(`(async () => { ${PAGE_HELPERS} return await __ok('generation:prepare-draft-context', ${JSON.stringify(PREP_REQUEST(model.id))}, ${JSON.stringify(ctx)}); })()`, { timeoutMs: 20000 });
    const beginReq2 = {
      operation: 'chapter-draft', uiActionNonce: 'p26b-nonce-2', modelId: model.id, chapterNumber: 1,
      selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [1, 2, 3, 4, 5, 6],
      promptKeys: ['first_chapter_draft'], skillStages: ['drafting'], authorInputs: AUTHOR_INPUTS,
      output: 'visible-text', preparationId: prep2.preparationId, materialDecision: MATERIAL_DECISION,
    };
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const ctx = ${JSON.stringify(ctx)};
      const pp = ${JSON.stringify(pp)};
      const beginReq2 = ${JSON.stringify(beginReq2)};
      const task = ${JSON.stringify(EXEC_TASK)};
      const events = [];
      let t0 = performance.now();
      const b2 = await __ok('generation:begin', beginReq2, ctx);
      t0 = performance.now();
      const off = window.aiNovelAPI.on('generation:snapshot', (s) => {
        events.push({ atMs: Math.round((performance.now() - t0) * 10) / 10, text: s.text, textHash: s.textHash, status: s.status, revision: s.revision, durableRevision: s.durableRevision, artifactId: s.artifactId, attemptId: s.attemptId, runId: s.runId, rootActionId: s.rootActionId, epoch: s.epoch, projectId: s.projectId });
      });
      const execP = __call('generation:execute', { handle: b2.handle, invocationNonce: 'p26b-exec-2', task }, ctx);
      const waitStart = performance.now();
      while (performance.now() - waitStart < 8000) {
        const hasText = events.some((e) => e.text && e.text.length > 0);
        if (events.length >= 3 && hasText) break;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const waitToCancelMs = Math.round((performance.now() - t0) * 10) / 10;
      const snapshotsBeforeCancel = events.length;
      const textsBeforeCancel = events.filter((e) => e.text && e.text.length > 0).length;
      const cancelT0 = performance.now();
      const cancelledView = await __ok('generation:cancel', b2.handle, ctx);
      const cancelCallMs = Math.round((performance.now() - cancelT0) * 10) / 10;
      const cancelReturnedAt = Math.round((performance.now() - t0) * 10) / 10;
      const execResult = await execP;
      await new Promise((resolve) => setTimeout(resolve, 700));
      off();
      const eventsAtCancelReturn = events.filter((e) => e.atMs <= cancelReturnedAt + 1).length;
      const lateEvents = events.filter((e) => e.atMs > cancelReturnedAt + 80);
      const latest = await __ok('db:draft-get-latest', 1, pp, ctx);
      const list = await __ok('db:draft-list', 1, pp, ctx);
      const full = await __ok('db:draft-get-full', latest.id, pp, ctx);
      const readContext2 = await __ok('generation:read-context', { handle: b2.handle }, ctx);
      const read2 = await __ok('generation:read', b2.handle, ctx);
      const runs = await __ok('generation:list', ['chapter-draft'], ctx);
      const stats = await __ok('db:get-llm-stats', pp, ctx);
      const cancelAgain = await __ok('generation:cancel', b2.handle, ctx);
      const runsAfterAgain = await __ok('generation:list', ['chapter-draft'], ctx);
      return { b2, events, snapshotsBeforeCancel, textsBeforeCancel, waitToCancelMs, cancelCallMs, cancelReturnedAt, cancelView: cancelledView, execResult, eventsAtCancelReturn, lateEvents, latest, list, full, readContext2, read2, runs, stats, cancelAgain, runsAfterAgain };
    })()`, { timeoutMs: 30000 });
    view2 = r.b2;
    const ev = r.events;
    const cancelReturnedAt = r.cancelReturnedAt;
    assert(view2 && view2.status === 'running' && view2.handle.runId !== view1.handle.runId, 'run2 begin 异常', view2 && view2.handle);
    assert(ev.length >= 3 && r.snapshotsBeforeCancel >= 3 && r.textsBeforeCancel >= 1, '取消前未收到含正文进度的 ≥3 条 snapshot 事件', { total: ev.length, beforeCancel: r.snapshotsBeforeCancel, texts: r.textsBeforeCancel });
    for (const e of ev) {
      assert(e.runId === view2.handle.runId && e.rootActionId === view2.handle.rootActionId && e.epoch === ctx.leaseId && e.projectId === ctx.projectId, 'cancel run snapshot 身份异常', { runId: e.runId });
      assert(sha(e.text) === e.textHash, 'cancel run snapshot textHash 校验失败', { len: e.text.length });
      assert(e.status === 'running' || e.status === 'failed', 'cancel run snapshot status 异常: ' + e.status);
    }
    assert(r.cancelView && r.cancelView.status === 'cancelled' && r.cancelView.handle.runId === view2.handle.runId && r.cancelView.artifacts.length === 1, 'generation:cancel 返回 view 异常', r.cancelView && { status: r.cancelView.status, artifacts: r.cancelView.artifacts && r.cancelView.artifacts.length });
    assert(r.execResult && r.execResult.ok === true, 'execute(run2) 应 resolve 为 incomplete 回执', r.execResult && r.execResult.error);
    const out2 = r.execResult.value.outcome;
    assert(out2.status === 'incomplete' && out2.finishReason === 'error' && out2.receipt.finishReason === 'error', 'cancel 后 outcome 应为 incomplete/error', { status: out2.status, finishReason: out2.finishReason, receiptFinish: out2.receipt.finishReason });
    assert(r.execResult.value.run.status === 'cancelled' && r.execResult.value.run.handle.runId === view2.handle.runId, 'cancel 后 run view 应为 cancelled', r.execResult.value.run.status);

    // mock SSE 流提前关闭
    assert(mock.requests.length === 1, 'mock 应只收到 1 个取消流请求', mock.requests.length);
    const req2 = mock.lastRequest();
    const closeDeadline = Date.now() + 1500;
    while (Date.now() < closeDeadline && !req2.clientClosedEarly) await sleep(10);
    assert(req2.clientClosedEarly === true, 'mock SSE 流应被客户端取消提前关闭', { closedEarly: req2.clientClosedEarly, chunksWritten: req2.chunksWritten });
    assert(req2.destroyedByServer === false && req2.chunksWritten >= 1 && req2.chunksWritten < chunks2.length, 'mock 取消流写入分片数异常', { chunksWritten: req2.chunksWritten, total: chunks2.length });
    assert(req2.body && req2.body.stream === true && req2.body.model === 'mock-writer', 'cancel 请求形状异常', { stream: req2.body && req2.body.stream });

    // 事件停止：cancel 返回后 80ms 之后没有任何新 snapshot；事件时间线在取消后停止
    assert(r.lateEvents.length === 0, 'cancel 返回后仍有 generation:snapshot 事件', r.lateEvents.map((e) => ({ atMs: e.atMs, status: e.status, len: e.text.length })));
    const finalSnap = ev[ev.length - 1];
    assert(finalSnap.status === 'failed', '终止 snapshot 应为 failed', { status: finalSnap.status, len: finalSnap.text.length });
    assert(finalSnap.text.length < DRAFT_TEXT_CANCELLED.length, '取消草稿不应完整生成', { len: finalSnap.text.length, full: DRAFT_TEXT_CANCELLED.length });
    const cancelledSnaps = ev.filter((e) => e.atMs <= cancelReturnedAt + 80);
    assert(cancelledSnaps.length === ev.length, '存在取消返回后 >80ms 才到达的 snapshot', { total: ev.length, within: cancelledSnaps.length });

    // 草稿未污染
    assert(r.latest && r.latest.id === committed.id && r.latest.version === 1, '取消后最新草稿应保持不变', { latestId: r.latest && r.latest.id, version: r.latest && r.latest.version });
    assert(Array.isArray(r.list) && r.list.length === 1 && r.list[0].id === committed.id, '取消后草稿列表不应新增条目', r.list && r.list.length);
    assert(r.full && r.full.id === committed.id && r.full.content === DRAFT_TEXT && r.full.version === 1, '取消后草稿正文被污染', { id: r.full && r.full.id, contentEqual: r.full && r.full.content === DRAFT_TEXT });
    // read-context / read 恢复语义
    const rc2 = r.readContext2;
    assert(rc2.operation === 'chapter-draft' && rc2.chapterNumber === 1 && rc2.draftSave.kind === 'absent' && rc2.composition === null && deepEqual(rc2.attemptedPurposes, ['chapter-draft']), 'cancel 后 read-context 恢复语义异常', { operation: rc2.operation, draftSave: rc2.draftSave && rc2.draftSave.kind, composition: rc2.composition, attempted: rc2.attemptedPurposes });
    const read2 = r.read2;
    assert(read2.status === 'cancelled' && read2.artifacts.length === 1 && read2.artifacts[0].status === 'failed' && Array.isArray(read2.candidates) && read2.candidates.length === 1 && read2.candidates[0].status === 'failed', 'cancel 后 generation:read 异常', { status: read2.status, artifacts: read2.artifacts && read2.artifacts.map((a) => a.status), candidates: read2.candidates && read2.candidates.length });
    assert(read2.budgetDiagnostics && read2.budgetDiagnostics.length === 1 && read2.budgetDiagnostics[0].failureCode === 'GENERATION_CANCELLED' && read2.budgetDiagnostics[0].finishReason === null && read2.budgetDiagnostics[0].actual === null, 'cancel 后 budgetDiagnostics 异常', read2.budgetDiagnostics && read2.budgetDiagnostics[0]);
    assert(read2.ledger.physicalRequests === 1 && read2.ledger.blockedCode === null && read2.nonReplayable === true, 'cancel 后 ledger/nonReplayable 异常', { ledger: read2.ledger, nonReplayable: read2.nonReplayable });
    // 列表与统计
    assert(Array.isArray(r.runs) && r.runs.length === 2, 'generation:list 应含 2 条 run', r.runs && r.runs.length);
    const s2 = r.runs.find((x) => x.handle.runId === view2.handle.runId);
    const s1 = r.runs.find((x) => x.handle.runId === view1.handle.runId);
    assert(s2 && s2.status === 'cancelled' && s1 && s1.status === results.state.run1Status, 'generation:list 状态异常', { s1: s1 && s1.status, s2: s2 && s2.status });
    assert(r.stats.totalCalls === 2 && r.stats.successfulCalls === 1 && r.stats.failedCalls === 1 && r.stats.knownUsageCalls === 1 && r.stats.totalTokens === 300, '取消后 llm stats 异常', r.stats);
    // 重复 cancel 幂等
    assert(r.cancelAgain && r.cancelAgain.status === 'cancelled' && r.runsAfterAgain.length === 2 && r.runsAfterAgain.filter((x) => x.handle.runId === view2.handle.runId)[0].status === 'cancelled', '重复 cancel 应幂等', { status: r.cancelAgain && r.cancelAgain.status, runs: r.runsAfterAgain.length });

    results.state.view2 = view2;
    results.state.run2Metrics = {
      waitToCancelMs: r.waitToCancelMs,
      cancelCallMs: r.cancelCallMs,
      snapshotsBeforeCancel: r.snapshotsBeforeCancel,
      textsBeforeCancel: r.textsBeforeCancel,
      totalSnapshots: ev.length,
      statuses: [...new Set(ev.map((e) => e.status))],
      distinctTextLengths: [...new Set(ev.map((e) => e.text.length))],
      lateEventsAfterCancel: r.lateEvents.length,
      chunksWritten: req2.chunksWritten,
      chunkCount: chunks2.length,
      streamClosedEarly: req2.clientClosedEarly,
    };
    return {
      handle: view2.handle,
      cancel: { status: r.cancelView.status, callMs: r.cancelCallMs, waitToCancelMs: r.waitToCancelMs, repeatedStatus: r.cancelAgain.status },
      executeResult: { ok: r.execResult.ok, outcomeStatus: out2.status, finishReason: out2.finishReason, failureCodeInDiagnostics: read2.budgetDiagnostics[0].failureCode, contentLength: out2.content.length, runStatus: r.execResult.value.run.status },
      events: {
        total: ev.length,
        beforeCancel: r.snapshotsBeforeCancel,
        withTextBeforeCancel: r.textsBeforeCancel,
        statuses: [...new Set(ev.map((e) => e.status))],
        distinctTextLengths: [...new Set(ev.map((e) => e.text.length))],
        lateEventsAfterCancel: r.lateEvents.length,
        sequence: ev.map((e) => ({ atMs: e.atMs, status: e.status, len: e.text.length, revision: e.revision, durableRevision: e.durableRevision, afterCancel: e.atMs > cancelReturnedAt + 80 })),
      },
      mockStream: { method: req2.method, path: req2.path, stream: req2.body.stream, chunksWritten: req2.chunksWritten, totalChunks: chunks2.length, clientClosedEarly: req2.clientClosedEarly, destroyedByServer: req2.destroyedByServer, framesWrittenBeforeClose: req2.chunksWritten },
      draftUnchanged: { latestId: r.latest.id, latestVersion: r.latest.version, listLength: r.list.length, contentEqual: r.full.content === DRAFT_TEXT },
      recovery: { draftSave: rc2.draftSave.kind, composition: rc2.composition, attemptedPurposes: rc2.attemptedPurposes, artifactStatus: read2.artifacts[0].status, candidateCount: read2.candidates.length, candidateStatus: read2.candidates[0].status, candidateTextLength: read2.candidates[0].text.length, nonReplayable: read2.nonReplayable, ledger: read2.ledger, budgetDiagnostics: read2.budgetDiagnostics },
      generationList: r.runs.map((x) => ({ runId: x.handle.runId, status: x.status })),
      llmStats: r.stats,
    };
  });
  assert(view2, 'generation.cancel 失败，后续步骤继续（重启校验仍使用已完成 run 的草稿）');

  // ---------------- 9. 负向：无会话 generation 调用 ----------------
  await step('generation.errors', '负向：无会话上下文调用 generation 通道被拒（GENERATION_PROJECT_SESSION_REQUIRED）', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const handle = ${JSON.stringify(view1.handle)};
      const noSessionExecute = await __call('generation:execute', { handle, invocationNonce: 'x', task: ${JSON.stringify(EXEC_TASK)} });
      const noSessionCancel = await __call('generation:cancel', handle);
      const noSessionList = await __call('generation:list', ['chapter-draft']);
      const noSessionRead = await __call('generation:read', handle);
      return { noSessionExecute, noSessionCancel, noSessionList, noSessionRead };
    })()`, { timeoutMs: 15000 });
    for (const [name, v] of Object.entries({ noSessionExecute: r.noSessionExecute, noSessionCancel: r.noSessionCancel, noSessionList: r.noSessionList, noSessionRead: r.noSessionRead })) {
      assert(v && v.ok === false && v.error && /GENERATION_PROJECT_SESSION_REQUIRED/.test(v.error.message), name + ' 缺会话应被拒绝', v);
    }
    return { noSessionExecute: r.noSessionExecute.error, noSessionCancel: r.noSessionCancel.error, noSessionList: r.noSessionList.error, noSessionRead: r.noSessionRead.error };
  });

  // ---------------- 10. force-stop 重启持久化 ----------------
  await step('restart.persist', 'force-stop 重启（新 Node 进程）：通道 328、generation:list/read 持久化、草稿内容/版本仍在、模型配置与 LLM 统计历史仍在', async () => {
    await sleep(500);
    const relaunch = await restartApp();
    assert(relaunch.pidGone === '' && relaunch.newPid !== relaunch.beforePid, 'force-stop 重启异常', relaunch);
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const info = await __ok('host:runtime-info');
      const diag = await __ok('host:diagnostics');
      const state = await __ok('startup:get-state');
      const ctxBeforeOpen = await __ok('project:get-runtime-context');
      const prev = ${JSON.stringify(ctx)};
      const t0 = performance.now();
      const opened = await __ok('project:open', ${JSON.stringify(pp)}, 'req-p26b-open-B');
      const openMs = Math.round((performance.now() - t0) * 10) / 10;
      const ctx2 = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
      const handle1 = ${JSON.stringify(view1.handle)};
      const handle2 = ${JSON.stringify(view2 ? view2.handle : null)};
      const runs = await __ok('generation:list', ['chapter-draft'], ctx2);
      const view1r = await __ok('generation:read', handle1, ctx2);
      const readContext1 = await __ok('generation:read-context', { handle: handle1 }, ctx2);
      let view2r = null;
      if (handle2) view2r = await __ok('generation:read', handle2, ctx2);
      const full = await __ok('db:draft-get-full', ${JSON.stringify(committed.id)}, opened.project.path, ctx2);
      const list = await __ok('db:draft-list', 1, opened.project.path, ctx2);
      const latest = await __ok('db:draft-get-latest', 1, opened.project.path, ctx2);
      const models = await __ok('llm:list-models');
      const defaultModel = await __ok('llm:get-default-model');
      const stageModels = await __ok('llm:get-stage-models');
      const stats = await __ok('db:get-llm-stats', opened.project.path, ctx2);
      const history = await __ok('db:get-llm-history', 10, opened.project.path, ctx2);
      return { info, diag, state, ctxBeforeOpen, opened: { success: opened.success, id: opened.project.id, path: opened.project.path, lease: opened.project.sessionLease }, openMs, ctx2, sameLease: ctx2.leaseId === prev.leaseId, runs, view1r, view2r, readContext1, full, list, latest, models, defaultModel, stageModels, stats, history, pp: opened.project.path };
    })()`, { timeoutMs: 30000 });
    assert(r.info.channels.total === 328 && r.info.channels.upstream === 305 && r.info.channels.test === 23 && r.info.blockedCode === null, '重启后通道数异常', r.info.channels);
    assert(r.info.globalGeneration === results.state.globalGeneration && r.state && r.state.state === 'ready' && r.state.globalGeneration === results.state.globalGeneration, '重启后 globalGeneration 变化', { info: r.info.globalGeneration, state: r.state && r.state.globalGeneration });
    assert(r.diag.started === true && r.diag.windowCount === 1 && r.diag.httpProxyCompat === 'polyfilled' && r.diag.safeStorage.backend === EXPECTED_KEYSTORE_BACKEND, '重启后诊断异常', r.diag);
    assert(Array.isArray(r.diag.hostErrors) && r.diag.hostErrors.length === 0 && Array.isArray(r.diag.transportErrors) && r.diag.transportErrors.length === 0, '重启后宿主/传输错误非空', { host: r.diag.hostErrors, transport: r.diag.transportErrors });
    assert(r.ctxBeforeOpen.activeProjectPath === null && r.ctxBeforeOpen.dbReady === true, '重启后初始 runtime-context 应为中性', r.ctxBeforeOpen);
    assert(r.opened.success === true && r.opened.id === results.state.project.id && r.opened.path === pp && typeof r.opened.lease === 'string' && r.opened.lease !== ctx.leaseId, '重启后 project:open 异常', r.opened);
    const ctx2 = { projectId: r.opened.id, leaseId: r.opened.lease, projectPath: r.opened.path };
    assert(Array.isArray(r.runs) && r.runs.length === 2, '重启后 generation:list 应有 2 条 run', r.runs && r.runs.length);
    const s1 = r.runs.find((x) => x.handle.runId === view1.handle.runId);
    const s2 = r.runs.find((x) => x.handle.runId === (view2 && view2.handle.runId));
    assert(s1 && s1.status === results.state.run1Status, '重启后 run1 状态异常', s1);
    assert(s2 && s2.status === 'cancelled', '重启后 run2 状态异常', s2);
    assert(r.view1r.status === results.state.run1Status && r.view1r.artifacts.length === 1 && r.view1r.artifacts[0].status === 'completed' && r.view1r.artifacts[0].text === DRAFT_TEXT && r.view1r.artifacts[0].textHash === sha(DRAFT_TEXT), '重启后 generation:read(run1) 异常', { status: r.view1r.status, artifacts: r.view1r.artifacts && r.view1r.artifacts.length });
    assert(r.view1r.artifacts[0].epoch === ctx.leaseId && r.view1r.handle.runId === view1.handle.runId, '重启后 run1 历史 handle 身份异常', { epoch: r.view1r.artifacts[0].epoch });
    assert(r.readContext1 && r.readContext1.draftSave.kind === 'current' && r.readContext1.draftSave.receipt && r.readContext1.draftSave.receipt.id === committed.id && r.readContext1.draftSave.receipt.version === 1, '重启后 read-context 草稿恢复状态异常', r.readContext1 && r.readContext1.draftSave);
    if (view2) assert(r.view2r && r.view2r.status === 'cancelled' && r.view2r.artifacts.length === 1 && r.view2r.artifacts[0].status === 'failed', '重启后 run2 read 异常', r.view2r && { status: r.view2r.status, artifacts: r.view2r.artifacts && r.view2r.artifacts.map((a) => a.status) });
    assert(r.full && r.full.id === committed.id && r.full.version === 1 && r.full.status === 'draft' && r.full.source === 'write' && r.full.content === DRAFT_TEXT && r.full.wordCount === 303, '重启后草稿内容/版本丢失', { id: r.full && r.full.id, version: r.full && r.full.version, contentEqual: r.full && r.full.content === DRAFT_TEXT });
    assert(Array.isArray(r.list) && r.list.length === 1 && r.list[0].id === committed.id, '重启后 draft-list 异常', r.list && r.list.length);
    assert(r.latest && r.latest.id === committed.id && r.latest.version === 1 && !('content' in r.latest), '重启后 draft-get-latest 异常', r.latest && { id: r.latest.id, version: r.latest.version });
    assert(Array.isArray(r.models) && r.models.some((m) => m.id === model.id && m.baseUrl === model.baseUrl && m.modelName === 'mock-writer'), '重启后模型配置丢失', r.models && r.models.map((m) => m.id));
    assert(r.defaultModel === model.id && r.stageModels && r.stageModels.drafting === model.id, '重启后默认/阶段模型丢失', { defaultModel: r.defaultModel, stageModels: r.stageModels });
    assert(r.stats.totalCalls === 2 && r.stats.successfulCalls === 1 && r.stats.failedCalls === 1 && r.stats.knownUsageCalls === 1 && r.stats.totalTokens === 300, '重启后 LLM 统计异常', r.stats);
    assert(Array.isArray(r.history) && r.history.length === 2 && r.history.filter((h) => h.success === 1).length === 1 && r.history.every((h) => h.purpose === 'chapter-draft'), '重启后 LLM 历史异常', r.history && r.history.length);
    assert(r.history.some((h) => h.finishReason === 'cancelled') && r.history.find((h) => h.success === 1).finishReason === 'stop', '重启后 LLM 历史 finishReason 异常', r.history && r.history.map((h) => ({ success: h.success, finishReason: h.finishReason })));
    const ls = runAsSh('ls -la files/projects/' + projectName + '/.ai-novel');
    assert(/project\.db/.test(ls) && /project\.json/.test(ls), '重启后磁盘数据库/清单缺失', ls.split(/\r?\n/));
    results.state.restart = { beforePid: relaunch.beforePid, newPid: relaunch.newPid, launch: { totalTimeMs: relaunch.launch.totalTimeMs, waitTimeMs: relaunch.launch.waitTimeMs }, openMs: r.openMs, newLease: r.opened.lease };
    return { relaunch: { beforePid: relaunch.beforePid, newPid: relaunch.newPid, amStart: { totalTimeMs: relaunch.launch.totalTimeMs, waitTimeMs: relaunch.launch.waitTimeMs } }, openMs: r.openMs, newLease: r.opened.lease, channels: { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test }, globalGeneration: r.info.globalGeneration, ctxBeforeOpen: r.ctxBeforeOpen, runs: r.runs.map((x) => ({ runId: x.handle.runId, status: x.status, operation: x.operation })), view1: { status: r.view1r.status, artifacts: r.view1r.artifacts.map((a) => ({ status: a.status, epoch: a.epoch, textLength: a.text.length, revision: a.revision })) }, view2: r.view2r ? { status: r.view2r.status, artifacts: r.view2r.artifacts.map((a) => ({ status: a.status, epoch: a.epoch })) } : null, readContextDraftSave: { kind: r.readContext1.draftSave.kind, id: r.readContext1.draftSave.receipt.id, version: r.readContext1.draftSave.receipt.version }, draft: { id: r.full.id, version: r.full.version, status: r.full.status, source: r.full.source, wordCount: r.full.wordCount, contentLength: r.full.content.length, contentEqual: r.full.content === DRAFT_TEXT, listLength: r.list.length }, models: r.models.map((m) => ({ id: m.id, baseUrl: m.baseUrl, protocol: m.protocol })), defaultModel: r.defaultModel, stageModels: r.stageModels, stats: r.stats, history: r.history.map((h) => ({ purpose: h.purpose, success: h.success, finishReason: h.finishReason, totalTokens: h.totalTokens })), disk: ls.split(/\r?\n/) };
  });

  // ---------------- 11. 日志健康 ----------------
  await step('log.health', 'logcat 健康：2 次启动（328 通道）/ 无 FATAL / 无 hostBootFailed / 无未捕获异常 / 无 bridge:node-error / 无非预期 NodejsPlugin error', async () => {
    const raw = appTagLogcat();
    const health = logcatHealth(raw);
    const startup = parseHostStartup(raw);
    assert(health.startupCount >= 2, 'logcat 缺少两次 host 启动日志', { startupCount: health.startupCount });
    assert(health.hostErrors.length === 0, 'logcat 出现 host 未捕获错误', health.hostErrors.slice(0, 5));
    assert(health.unexpectedNodeErrors.length === 0, 'logcat 出现非预期 NodejsPlugin error', health.unexpectedNodeErrors.slice(0, 8));
    assert(health.fatal.length === 0, 'logcat 出现 FATAL/崩溃', health.fatal.slice(0, 5));
    assert(startup && startup.channels && startup.channels.total === 328 && startup.channels.upstream === 305 && startup.channels.test === 23, '重启后启动日志缺少/通道数异常', startup && startup.channels);
    const bridgeErrors = await cdp.evalJson('(() => ({ nodeErrors: (window.__pkBridge.getNodeErrors && window.__pkBridge.getNodeErrors()) || null, bridgeErrors: window.__pkBridge.info().nodeErrors || null, pending: window.__pkBridge.stats ? window.__pkBridge.stats().pendingCount : null }))()').catch(() => null);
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
    mock: { port: mockPort, baseUrl: model.baseUrl, reverse: mockReversed },
    project: results.state.project ? { id: results.state.project.id, name: results.state.project.name, path: results.state.project.path } : null,
    run1Metrics: results.state.run1Metrics || null,
    run2Metrics: results.state.run2Metrics || null,
    resultsFile: OUT_FILE,
  };
  save();
  console.log('\n===== SUMMARY =====');
  console.log(JSON.stringify(results.summary, null, 1));
  console.log('\n===== TESTS =====');
  for (const t of results.tests) console.log((t.pass ? 'PASS ' : 'FAIL ') + t.id + ' (' + t.ms + 'ms)' + (t.pass ? '' : ' — ' + (t.error || '').split(/\r?\n/)[0]));
  return results.summary.allPassed ? 0 : 1;
}

// ---------------------------------------------------------------------------
// SSE frame builders for the mock server `raw` scenario (OpenAI Chat Completions)
// ---------------------------------------------------------------------------
function sse(value) { return 'data: ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n\n'; }
function openAiFrames(chunks, delays = []) {
  const base = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1766000000, model: 'mock-writer' };
  const frames = [];
  frames.push({ delayMs: 0, data: sse({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }) });
  chunks.forEach((chunk, index) => frames.push({ delayMs: delays[index] === undefined ? 100 : delays[index], data: sse({ ...base, choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }] }) }));
  frames.push({ delayMs: 25, data: sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) });
  frames.push({ delayMs: 10, data: sse({ ...base, choices: [], usage: { prompt_tokens: 120, completion_tokens: 180, total_tokens: 300 } }) });
  frames.push({ delayMs: 0, data: 'data: [DONE]\n\n' });
  return frames;
}
function splitChunks(text, parts) {
  const chars = Array.from(text);
  const chunks = [];
  for (let i = 0; i < parts; i++) {
    const start = Math.floor(chars.length * i / parts);
    const end = Math.floor(chars.length * (i + 1) / parts);
    chunks.push(chars.slice(start, end).join(''));
  }
  return chunks;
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
