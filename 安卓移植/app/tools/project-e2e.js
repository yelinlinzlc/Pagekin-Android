'use strict';

/*
 * 书童 Pagekin — P2-5a 设备端验收：上游「作品生命周期 + 项目数据」垂直链路
 * 设备：MEmu 127.0.0.1:21503（Android 9 / x86_64 / Node 24.5）；通过 CDP 驱动 WebView 的 window.aiNovelAPI.invoke。
 *
 * 覆盖（全部为真实上游 controller 注册通道，328 = 305 上游 + 23 host:*）：
 *   1) host.boot            真实 pagekin-host 运行时：328 通道（305 上游 + 23 host:*）/ 真实 Keystore / 路径
 *   2) dialog.preset        host:dialog-queue 预设目录 → dialog:select-folder('project-create') 发放目录授权
 *   3) project.create       上游 project:create（真实 project-access + 0→13 迁移 + ProjectCore）→ 回到中性状态 + 最近列表
 *   4) project.open         上游 project:open（recent 字符串）→ 真实 session lease；overview-current / peek-overview
 *   5) db.project_core      db:project-core-get / update（真实 ProjectCoreRepository）；只读字段拒绝；过期 lease 拒绝
 *   6) db.blueprint         db:blueprint-upsert / get / get-all / upsert-many / commit-range（含幂等重放）/ delete
 *   7) db.draft             db:draft-create / update-content / get-full / get-latest / get-meta / list / update-status
 *   8) db.review            db:review-create（带 expectedSource）/ get-latest / list / next-index
 *   9) db.character         db:character-roster-commit（真实写入）→ db:character-get-all / roster-read / continuity-timeline
 *  10) db.misc              narrative-thread-list / plot-tree-read / consistency-exemption-* / revision-list / get-llm-stats
 *  11) project.save_config  project:save / project:update-config（带 session lease）落库并刷新最近列表
 *  12) fs.boundary          fs:mkdir / write-json / read-json / write-file / read-file / list-dir / check-exists；越界与缺会话拒绝
 *  13) unsaved_edits        unsaved-edits:write 落盘 VELA_HOME/unsaved-edits/<projectId>.json；同 sender read=null（claims 语义）
 *  14) project.switch       项目 B create（A 仍开 → trusted 回滚）→ 授权打开 B → A lease 过期 → project:delete B → 重开 A 数据仍在
 *  15) restart.persist      force-stop 重启（新 Node 进程）：recent 持久、unsaved-edits 新 sender 可读、
 *                           project:open 新 lease、project-core / blueprint / draft / review / character / fs 数据仍在
 *  16) log.health           logcat：无 FATAL / 无 hostBootFailed / 无未捕获异常 / 无 bridge:node-error / 无意外 NodejsPlugin error
 *
 * 结果写入 app/build-output/project-e2e-results.json（含 summary）。
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build-output');
const OUT_FILE = process.env.PK_RESULTS_FILE ? path.resolve(process.env.PK_RESULTS_FILE) : path.join(OUT_DIR, 'project-e2e-results.json');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const SERIAL = process.env.PK_SERIAL || '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const ACTIVITY = PKG + '/.MainActivity';
const CDP_PORT = Number(process.env.CDP_PORT || 9227);
const HOST_DATA_DIR = '/data/data/' + PKG + '/files';
const EXPECTED_KEYSTORE_BACKEND = 'android_keystore_cached_aes256gcm';
const EXPECTED_TEST_KEYSTORE_BACKEND = 'test_keystore_aes256gcm_deterministic_v1';
const EXPECTED_CHANNELS = { total: 328, upstream: 305, test: 23 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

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

const PAGE_HELPERS = `
  const __call = async (ch, ...args) => { try { return { ok: true, value: await window.aiNovelAPI.invoke(ch, ...args) }; } catch (e) { return { ok: false, error: { code: (e && e.code) || null, message: (e && e.message) || String(e) } }; } };
  const __ok = async (ch, ...args) => { const r = await __call(ch, ...args); if (!r.ok) throw new Error(ch + ': ' + JSON.stringify(r.error)); return r.value; };
  const __ctx = (p) => ({ projectId: p.id, leaseId: p.sessionLease, projectPath: p.path });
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
  // 预期噪声：Node SQLite ExperimentalWarning、慢调用日志，以及负向用例故意触发的上游错误日志（含 stack 续行）。
  // 负向用例故意触发：只读字段写入失败（db:project-core-update 失败）、缺会话 fs 调用、非法 dialog preset kind、非法 unsaved-edits projectId。
  const ALLOWED = /ExperimentalWarning: SQLite|trace-warnings|\[ipc-slow\]|\[event-loop-lag\]|\[AI Novel IPC\] (db:project-core-update 失败|fs:\w+ 抛出未登记的错误|host:dialog-queue 抛出未登记的错误|unsaved-edits:write 抛出未登记的错误)|\[ai-novel\]/;
  const CONTINUATION = /E NodejsPlugin:\s+(at |code:|note:|\}|\)|\]|Error:)/;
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
    hostErrors,
    fatal,
  };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const nonce = 'p25a-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
  const projectName = 'P25a作品甲-' + nonce;
  const projectNameB = 'P25a作品乙-' + nonce;
  results.state = { nonce, projectName, projectNameB };
  save();

  // 确保 projects 父目录存在（新装设备 host:create-project 才会建；project:create 需要已存在且经 dialog 授权的目录）。
  runAsSh('mkdir -p files/projects');

  const cold = await coldStart();
  results.environment.coldStart = { pid: cold.pid, amStart: cold.launch, target: cold.target };
  results.meta.pid = cold.pid;
  results.environment.bridgeInfo = await cdp.evalJson('(() => window.__pkBridge.info())()');

  let dataDir = HOST_DATA_DIR;
  let generation = null;

  // ---------------- 1. 宿主启动信息 ----------------
  await step('host.boot', '真实 pagekin-host：328 通道 = 305 上游 + 23 host:* / Node 24.5 / 真机 Keystore / 路径关系', async () => {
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
    for (const c of ['project:create', 'project:open', 'project:save', 'project:update-config', 'project:overview-current', 'project:get-runtime-context', 'project:recent-list', 'project:recent-remove', 'project:delete', 'project:peek-overview',
      'db:project-core-get', 'db:project-core-update', 'db:blueprint-get-all', 'db:blueprint-upsert', 'db:blueprint-commit-range', 'db:character-get-all', 'db:character-roster-commit', 'db:draft-create', 'db:draft-update-content', 'db:draft-get-full', 'db:review-create', 'db:revision-list', 'db:narrative-thread-list',
      'fs:read-json', 'fs:write-json', 'fs:read-file', 'fs:write-file', 'fs:check-exists', 'fs:mkdir', 'dialog:select-folder', 'unsaved-edits:read', 'unsaved-edits:write', 'unsaved-edits:set-aside',
      'generation:prepare-draft-context', 'generation:begin', 'generation:execute', 'generation:cancel', 'generation:commit-draft', 'generation:list', 'generation:compose-visible', 'generation:read', 'llm:save-model', 'llm:set-default-model', 'llm:test-connection', 'llm:discover-models']) {
      assert(ch.upstreamChannels.includes(c), '缺少上游通道 ' + c, ch.upstreamChannels.length);
    }
    for (const h of ['host:create-project', 'host:open-project', 'host:echo', 'host:dialog-queue']) {
      assert(ch.testChannels.includes(h), '缺少 host:* 通道 ' + h, ch.testChannels.length);
    }
    assert(r.info.ok === true && r.info.protocol === 1 && r.info.version === '0.2.0' && r.info.schemaVersion === 13 && r.info.blockedCode === null, 'runtime-info 头部异常', { ok: r.info.ok, version: r.info.version, schemaVersion: r.info.schemaVersion, blocked: r.info.blockedCode });
    assert(typeof r.info.globalGeneration === 'string' && /^[a-f0-9-]{36}$/.test(r.info.globalGeneration), 'globalGeneration 异常', r.info.globalGeneration);
    assert(r.info.paths.userData === HOST_DATA_DIR + '/ai-novel-writer' && r.info.paths.projectsDir === HOST_DATA_DIR + '/projects', '路径关系异常', r.info.paths);
    assert(r.info.paths.velaHome === HOST_DATA_DIR + '/ai-novel-writer-data/generations/' + r.info.globalGeneration, 'VELA_HOME 关系异常', r.info.paths.velaHome);
    assert(r.diag.started === true && r.diag.closed === false && r.diag.windowCount === 1 && r.diag.httpProxyCompat === 'polyfilled', '诊断状态异常', r.diag);
    assert(r.diag.safeStorage.available === true && r.diag.safeStorage.backend === EXPECTED_KEYSTORE_BACKEND && r.diag.safeStorage.backend !== EXPECTED_TEST_KEYSTORE_BACKEND, 'Keystore backend 异常', r.diag.safeStorage);
    assert(Array.isArray(r.diag.hostErrors) && r.diag.hostErrors.length === 0 && Array.isArray(r.diag.transportErrors) && r.diag.transportErrors.length === 0, 'host/transport 错误非空', { host: r.diag.hostErrors, transport: r.diag.transportErrors });
    assert(Array.isArray(r.warnings) && r.warnings.length === 0, 'shim warnings 非空', r.warnings);
    assert(r.pb && r.pb.node && r.pb.node.host === 'pagekin-host-entry' && r.pb.node.channels === 328 && r.pb.node.schemaVersion === 13, '__pkBridge nodeInfo 异常', r.pb && r.pb.node);
    const logRaw = appTagLogcat();
    const startup = parseHostStartup(logRaw);
    assert(startup && startup.channels && startup.channels.total === 328 && startup.channels.upstream === 305 && startup.channels.test === 23, '启动日志通道数异常或缺失', startup && startup.channels);
    assert(startup.tmpDir === HOST_DATA_DIR + '/tmp' && startup.safeStorage && startup.safeStorage.backend === EXPECTED_KEYSTORE_BACKEND, '启动日志 tmpDir/Keystore 异常', { tmpDir: startup.tmpDir, safe: startup.safeStorage });
    dataDir = r.info.paths.dataDir;
    generation = r.info.globalGeneration;
    results.state.globalGeneration = generation;
    results.state.dataDir = dataDir;
    results.environment.hostBoot = { channels: { total: ch.total, upstream: ch.upstream, test: ch.test }, timings: r.info.timings, startup, safeStorage: r.diag.safeStorage, paths: r.info.paths };
    return { ping: r.ping, channels: { total: ch.total, upstream: ch.upstream, test: ch.test }, startup, paths: r.info.paths };
  });
  assert(generation, 'host.boot 失败，后续步骤无法继续');

  // ---------------- 2. dialog 预设队列 + 目录授权 ----------------
  await step('dialog.preset', 'host:dialog-queue(pickDirectory) → dialog:select-folder(project-create) 发放真实 external-file-grant', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const queued = await __ok('host:dialog-queue', { kind: 'pickDirectory', value: ${JSON.stringify(HOST_DATA_DIR + '/projects')} });
      const grant = await __ok('dialog:select-folder', 'project-create');
      const badKind = await __call('host:dialog-queue', { kind: 'not-a-kind', value: 'x' });
      return { queued, grant, badKind };
    })()`);
    assert(r.queued && r.queued.success === true && r.queued.kind === 'pickDirectory', 'host:dialog-queue 失败', r.queued);
    assert(r.grant && typeof r.grant.grantId === 'string' && r.grant.grantId.length > 0 && r.grant.displayName === 'projects', 'dialog:select-folder 未返回目录授权', r.grant);
    assert(r.badKind && r.badKind.ok === false, '非法 dialog preset kind 应被拒绝', r.badKind);
    results.state.createGrantId = r.grant.grantId;
    return r;
  });

  // ---------------- 3. project:create ----------------
  await step('project.create', '上游 project:create：真实 project-access 清单 + 0→13 迁移 + ProjectCore 初始化；新作品回到中性状态并进入最近列表', async () => {
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const bad = await __ok('project:create', { name: '坏授权', parentGrantId: 'no-such-grant', genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' }, 'req-bad');
      const created = await __ok('project:create', { name: ${JSON.stringify(projectName)}, parentGrantId: ${JSON.stringify(results.state.createGrantId)}, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' }, 'req-create-A');
      const ctx = await __ok('project:get-runtime-context');
      const recent = await __ok('project:recent-list');
      const dbinfo = await __ok('host:db-info').catch(() => null);
      return { bad, created, ctx, recent, dbinfo };
    })()`, { timeoutMs: 60000 });
    assert(r.bad && r.bad.success === false && r.bad.failure && r.bad.failure.code === 'EXTERNAL_FILE_GRANT_NOT_FOUND', '无效授权应结构化失败', r.bad && r.bad.failure);
    assert(r.created && r.created.success === true && /^[0-9a-f-]{36}$/.test(r.created.projectId), 'project:create 失败', r.created);
    assert(r.created.projectPath === HOST_DATA_DIR + '/projects/' + projectName, 'projectPath 异常: ' + r.created.projectPath, r.created.projectPath);
    assert(r.created.requestToken === 'req-create-A' && r.created.dbReady === true && r.created.databaseRestored === true && r.created.activeProjectPath === null, 'project:create 返回状态异常', r.created);
    assert(r.ctx && r.ctx.activeProjectPath === null && r.ctx.dbReady === true, 'project:create 后应回到中性状态', r.ctx);
    const entry = (r.recent || []).find((p) => p.path === r.created.projectPath);
    assert(entry && entry.projectId === r.created.projectId && typeof entry.previewCapabilityId === 'string' && entry.name === projectName, '最近列表缺少新作品', r.recent);
    const ls = runAsSh('ls -la files/projects/' + projectName + '/.ai-novel');
    assert(/project\.json/.test(ls) && /project\.db/.test(ls) && /prompts/.test(ls), '磁盘缺少项目清单/数据库/prompts', ls.split(/\r?\n/));
    results.state.project = { id: r.created.projectId, name: projectName, path: r.created.projectPath };
    results.state.previewCapabilityId = entry.previewCapabilityId;
    return { created: r.created, recentEntry: entry, runtimeContextAfterCreate: r.ctx, disk: ls.split(/\r?\n/) };
  });
  assert(results.state.project, 'project.create 失败，后续步骤无法继续');

  // ---------------- 4. project:open + 概览 ----------------
  await step('project.open', '上游 project:open（recent 路径）→ 真实 session lease；get-runtime-context / overview-current / peek-overview / peek 无效 capability', async () => {
    const projectPath = results.state.project.path;
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const t0 = performance.now();
      const opened = await __ok('project:open', ${JSON.stringify(projectPath)}, 'req-open-A');
      const openMs = Math.round((performance.now() - t0) * 10) / 10;
      const ctx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
      const runtimeCtx = await __ok('project:get-runtime-context');
      const overview = await __ok('project:overview-current', ctx);
      const recent = await __ok('project:recent-list');
      const entry = recent.find((x) => x.path === opened.project.path) || {};
      const peek = await __ok('project:peek-overview', entry.previewCapabilityId || 'none');
      const peekBad = await __ok('project:peek-overview', 'bogus-capability');
      return { opened: { success: opened.success, project: { id: opened.project.id, name: opened.project.name, path: opened.project.path, sessionLease: opened.project.sessionLease, novelConfig: opened.project.novelConfig }, dbReady: opened.dbReady, databaseRestored: opened.databaseRestored, requestToken: opened.requestToken }, openMs, ctx, runtimeCtx, overview, peek, peekBad };
    })()`, { timeoutMs: 60000 });
    assert(r.opened.success === true && r.opened.dbReady === true && r.opened.databaseRestored === true, 'project:open 失败', r.opened);
    assert(r.opened.project.id === results.state.project.id && r.opened.project.name === projectName && r.opened.project.path === projectPath, 'project:open 返回项目身份异常', r.opened.project);
    assert(/^[0-9a-f-]{36}$/.test(r.opened.project.sessionLease), 'sessionLease 异常', r.opened.project.sessionLease);
    if (r.opened.project.novelConfig.genre !== '仙侠' || r.opened.project.novelConfig.writingLanguage !== 'zh-CN') {
      // 注意：首次打开时 ProjectCore 初始化在 project:create 已完成
      throw new Error('project:open novelConfig 异常: ' + JSON.stringify(r.opened.project.novelConfig));
    }
    assert(r.runtimeCtx && r.runtimeCtx.activeProjectPath === projectPath && r.runtimeCtx.dbReady === true, 'get-runtime-context 异常', r.runtimeCtx);
    assert(r.overview && r.overview.state === 'ready' && r.overview.projectId === results.state.project.id && r.overview.name === projectName, 'overview-current 异常', r.overview && { state: r.overview.state, projectId: r.overview.projectId, name: r.overview.name });
    assert(r.peek && r.peek.state === 'ready' && r.peek.projectId === results.state.project.id, 'peek-overview 异常', r.peek);
    assert(r.peekBad && r.peekBad.state === 'unavailable', '无效 capability 应 unavailable', r.peekBad);
    results.state.project.sessionLease = r.opened.project.sessionLease;
    results.state.project.ctx = r.ctx;
    results.state.openMs = r.openMs;
    return { openMs: r.openMs, project: r.opened.project, runtimeCtx: r.runtimeCtx, overview: { state: r.overview.state, projectId: r.overview.projectId, name: r.overview.name, revision: r.overview.revision }, peek: { state: r.peek.state, projectId: r.peek.projectId, name: r.peek.name }, peekBad: r.peekBad };
  });

  // ---------------- 5. db:project-core ----------------
  await step('db.project_core', 'db:project-core-get / update 真实落库；只读字段写入返回失败封套；过期 lease 拒绝 PROJECT_SESSION_STALE', async () => {
    const pp = results.state.project.path;
    const ctx = results.state.project.ctx;
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${JSON.stringify(pp)};
      const ctx = ${JSON.stringify(ctx)};
      const initial = await __ok('db:project-core-get', pp, ctx);
      const updated = await __ok('db:project-core-update', { writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', synopsis: '一枚铜镜牵出二十年前的旧案。', totalChapters: 66, wordsPerChapter: 2800, narrativeThreadDormantChapterThreshold: 5 }, pp, ctx);
      const after = await __ok('db:project-core-get', pp, ctx);
      const readOnly = await __ok('db:project-core-update', { charactersArch: 'hack' }, pp, ctx);
      const afterReadOnly = await __ok('db:project-core-get', pp, ctx);
      const stale = await __call('db:project-core-get', pp, { ...ctx, leaseId: 'stale-lease' });
      const missing = await __call('db:project-core-get', pp);
      return { initial: { projectName: initial.projectName, genre: initial.genre, targetAudience: initial.targetAudience, writingLanguage: initial.writingLanguage, totalChapters: initial.totalChapters, charactersArch: initial.charactersArch }, updated, after: { writingStyle: after.writingStyle, coreOutline: after.coreOutline, synopsis: after.synopsis, totalChapters: after.totalChapters, wordsPerChapter: after.wordsPerChapter, narrativeThreadDormantChapterThreshold: after.narrativeThreadDormantChapterThreshold }, readOnly, afterReadOnlyCharactersArch: afterReadOnly.charactersArch, stale, missing };
    })()`, { timeoutMs: 30000 });
    assert(r.initial.projectName === projectName && r.initial.genre === '仙侠' && r.initial.targetAudience === '青年' && r.initial.totalChapters === 100, '初始 project-core 异常', r.initial);
    assert(deepEqual(r.updated, { success: true }), 'project-core-update 返回异常', r.updated);
    assert(r.after.writingStyle === '冷峻紧凑，白描为主' && r.after.coreOutline.includes('旧铜镜') && r.after.totalChapters === 66 && r.after.wordsPerChapter === 2800 && r.after.narrativeThreadDormantChapterThreshold === 5, 'project-core-get 未读到更新值', r.after);
    assert(r.readOnly && r.readOnly.success === false && r.readOnly.failure && r.readOnly.failure.code === 'PROJECT_CORE_WRITE_FAILED', '只读字段应失败', r.readOnly);
    assert(r.afterReadOnlyCharactersArch === '', 'charactersArch 被意外修改', r.afterReadOnlyCharactersArch);
    assert(r.stale && r.stale.ok === false && r.stale.error.code === 'PROJECT_SESSION_STALE', '过期 lease 应被拒绝', r.stale);
    assert(r.missing && r.missing.ok === false && r.missing.error.message === 'PROJECT_SESSION_REQUIRED', '缺会话应被拒绝', r.missing);
    return { initial: r.initial, after: r.after, readOnly: r.readOnly, stale: r.stale, missing: r.missing };
  });

  // ---------------- 6. db:blueprint ----------------
  await step('db.blueprint', 'db:blueprint-upsert / get / get-all / upsert-many / commit-range（含幂等重放）/ delete 真实读写落库', async () => {
    const pp = results.state.project.path;
    const ctx = results.state.project.ctx;
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${JSON.stringify(pp)};
      const ctx = ${JSON.stringify(ctx)};
      const bp = { chapterNumber: 1, title: '雪夜归人', role: '开篇', purpose: '引入主角', keyEvents: '雪夜拾得铜镜', characters: ['沈青'], suspenseHook: '镜中多了一道影子', userGuidance: '克制留白', notes: '', notesUpdatedAt: '', startState: '风雪夜归', endState: '得镜入局', mustAvoid: '', povCharacter: '沈青' };
      const bp2 = { ...bp, chapterNumber: 2, title: '第二章 铜镜微凉' };
      const bp3 = { ...bp, chapterNumber: 3, title: '第三章 旧案' };
      const up1 = await __ok('db:blueprint-upsert', bp, pp, ctx);
      const got1 = await __ok('db:blueprint-get', 1, pp, ctx);
      const all1 = await __ok('db:blueprint-get-all', pp, ctx);
      const upMany = await __ok('db:blueprint-upsert-many', [bp, bp2], pp, ctx);
      const all2 = await __ok('db:blueprint-get-all', pp, ctx);
      const rangeReq = { mode: 'full', operationId: 'op-device-range-1', startChapter: 1, endChapter: 3, blueprints: [bp, bp2, bp3] };
      const range = await __ok('db:blueprint-commit-range', rangeReq, pp, ctx);
      const rangeReplay = await __ok('db:blueprint-commit-range', rangeReq, pp, ctx);
      const del = await __ok('db:blueprint-delete', 3, pp, ctx);
      const got3 = await __ok('db:blueprint-get', 3, pp, ctx);
      const all3 = await __ok('db:blueprint-get-all', pp, ctx);
      return { up1, got1: { chapterNumber: got1.chapterNumber, title: got1.title, characters: got1.characters, startState: got1.startState, endState: got1.endState, povCharacter: got1.povCharacter }, all1Len: all1.length, upMany, all2Len: all2.length, range: { success: range.success, mode: range.receipt.mode, chapterNumbers: range.receipt.chapterNumbers, idempotent: range.receipt.idempotent }, rangeReplay: { success: rangeReplay.success, idempotent: rangeReplay.receipt.idempotent }, del, got3, all3: all3.map((b) => ({ chapterNumber: b.chapterNumber, title: b.title })) };
    })()`, { timeoutMs: 30000 });
    assert(r.up1 && r.up1.success === true && r.got1.title === '雪夜归人' && r.got1.characters[0] === '沈青' && r.got1.startState === '风雪夜归' && r.got1.endState === '得镜入局', 'blueprint upsert/get 异常', r.got1);
    assert(r.all1Len === 1 && r.upMany.success === true && r.all2Len === 2, 'blueprint upsert-many/get-all 异常', { all1Len: r.all1Len, all2Len: r.all2Len });
    assert(r.range.success === true && r.range.mode === 'full' && deepEqual(r.range.chapterNumbers, [1, 2, 3]) && r.range.idempotent === false, 'blueprint-commit-range 异常', r.range);
    assert(r.rangeReplay.success === true && r.rangeReplay.idempotent === true, 'blueprint-commit-range 幂等重放异常', r.rangeReplay);
    assert(r.del.success === true && r.got3 === null && r.all3.length === 2 && deepEqual(r.all3.map((b) => b.chapterNumber), [1, 2]), 'blueprint-delete 异常', { all3: r.all3 });
    results.state.blueprints = r.all3;
    return r;
  });

  // ---------------- 7. db:draft ----------------
  await step('db.draft', 'db:draft-create / update-content / get-full / get-latest / get-meta / list / list-all / update-status 真实落库', async () => {
    const pp = results.state.project.path;
    const ctx = results.state.project.ctx;
    const content1 = '第一章 雪夜归人 雪落了三日，青石镇的屋檐都压弯了。';
    const revised = '第一章 雪夜归人（修订） 雪停时，铜镜里多了一道影子。';
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${JSON.stringify(pp)};
      const ctx = ${JSON.stringify(ctx)};
      const content1 = ${JSON.stringify(content1)};
      const revised = ${JSON.stringify(revised)};
      const created = await __ok('db:draft-create', { chapterNumber: 1, version: 1, source: 'write', content: content1, wordCount: content1.length }, pp, ctx);
      const full0 = await __ok('db:draft-get-full', created.id, pp, ctx);
      const latest0 = await __ok('db:draft-get-latest', 1, pp, ctx);
      const meta0 = await __ok('db:draft-get-meta', created.id, pp, ctx);
      const updated = await __ok('db:draft-update-content', created.id, revised, revised.length, pp, ctx);
      const full1 = await __ok('db:draft-get-full', created.id, pp, ctx);
      const status = await __ok('db:draft-update-status', created.id, 'reviewed', revised.length, pp, ctx);
      const full2 = await __ok('db:draft-get-full', created.id, pp, ctx);
      const list = await __ok('db:draft-list', 1, pp, ctx);
      const listAll = await __ok('db:draft-list-all', pp, ctx);
      const nextVersion = await __ok('db:draft-next-version', 1, pp, ctx);
      const deleted = await __ok('db:draft-delete', created.id, pp, ctx);
      const fullAfterDelete = await __ok('db:draft-get-full', created.id, pp, ctx);
      return { created, full0: { content: full0.content, version: full0.version, status: full0.status, source: full0.source, chapterNumber: full0.chapterNumber }, latest0Id: latest0.id, meta0: { id: meta0.id, hasContent: typeof meta0.content !== 'undefined' }, updated, full1: { content: full1.content, wordCount: full1.wordCount }, status, full2Status: full2.status, listLen: list.length, listAllLen: listAll.length, listFirstHasContent: typeof list[0].content !== 'undefined', nextVersion, deleted, fullAfterDelete };
    })()`, { timeoutMs: 30000 });
    assert(r.created && r.created.success === true && typeof r.created.id === 'number', 'draft-create 失败', r.created);
    assert(r.full0.content === content1 && r.full0.version === 1 && r.full0.status === 'draft' && r.full0.source === 'write' && r.latest0Id === r.created.id && r.meta0.id === r.created.id && r.meta0.hasContent === false, 'draft 初始读取异常', r.full0);
    assert(r.updated && r.updated.success === true && r.full1.content === revised && r.full1.wordCount === revised.length, 'draft-update-content/get-full 异常', r.full1);
    assert(r.status && r.status.success === true && r.full2Status === 'reviewed', 'draft-update-status 异常', { status: r.status, full2Status: r.full2Status });
    assert(r.listLen === 1 && r.listAllLen === 1 && r.listFirstHasContent === false && r.nextVersion === 2, 'draft 列表/元数据异常', { listLen: r.listLen, listAllLen: r.listAllLen, nextVersion: r.nextVersion });
    assert(r.deleted.success === true && r.fullAfterDelete === null, 'draft-delete 异常', { deleted: r.deleted, fullAfterDelete: r.fullAfterDelete });
    // 重新创建一份 reviewed 草稿供 review / restart 步骤使用（固定 id 2）
    const created2 = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${JSON.stringify(pp)};
      const ctx = ${JSON.stringify(ctx)};
      const revised = ${JSON.stringify(revised)};
      const created = await __ok('db:draft-create', { chapterNumber: 1, version: 1, source: 'write', content: revised, wordCount: revised.length }, pp, ctx);
      const status = await __ok('db:draft-update-status', created.id, 'reviewed', revised.length, pp, ctx);
      const full = await __ok('db:draft-get-full', created.id, pp, ctx);
      return { created, status, full: { id: full.id, chapterNumber: full.chapterNumber, version: full.version, status: full.status, content: full.content } };
    })()`);
    assert(created2.created.success === true && created2.full.status === 'reviewed' && created2.full.content === revised, '重建 reviewed 草稿失败', created2);
    results.state.draft = { id: created2.created.id, content: revised };
    return { firstPass: r, kept: created2 };
  });

  // ---------------- 8. db:review ----------------
  await step('db.review', 'db:review-create（expectedSource 匹配）/ get-latest / list / get-full / next-index / cycle-get', async () => {
    const pp = results.state.project.path;
    const ctx = results.state.project.ctx;
    const draftId = results.state.draft.id;
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${JSON.stringify(pp)};
      const ctx = ${JSON.stringify(ctx)};
      const draft = await __ok('db:draft-get-full', ${JSON.stringify(draftId)}, pp, ctx);
      const expectedSource = { id: draft.id, chapterNumber: draft.chapterNumber, version: draft.version, status: draft.status, content: draft.content };
      const noSource = await __ok('db:review-create', { baseDraftId: draft.id, content: '审阅意见：缺 expectedSource' }, pp, ctx);
      const review = await __ok('db:review-create', { baseDraftId: draft.id, content: '审阅意见：开篇节奏可以再快一点。', expectedSource }, pp, ctx);
      const latest = await __ok('db:review-get-latest', draft.id, pp, ctx);
      const list = await __ok('db:review-list', draft.id, pp, ctx);
      const full = await __ok('db:review-get-full', review.id, pp, ctx);
      const nextIndex = await __ok('db:review-next-index', draft.id, pp, ctx);
      const cycle = await __ok('db:review-cycle-get', review.id, pp, ctx);
      return { noSource, review, latest: { id: latest.id, content: latest.content, sourceStatus: latest.sourceDraft && latest.sourceDraft.status, sourceContent: latest.sourceDraft && latest.sourceDraft.content }, listLen: list.length, full: { id: full.id, content: full.content }, nextIndex, cycle };
    })()`, { timeoutMs: 30000 });
    assert(r.noSource && r.noSource.success === false && r.noSource.failure.code === 'SOURCE_DRAFT_CHANGED', '缺 expectedSource 应业务失败', r.noSource);
    assert(r.review && r.review.success === true && typeof r.review.id === 'number' && r.review.reviewIndex === 1, 'review-create 失败', r.review);
    assert(r.latest.id === r.review.id && r.latest.content === '审阅意见：开篇节奏可以再快一点。' && r.latest.sourceStatus === 'reviewed' && r.latest.sourceContent === results.state.draft.content, 'review-get-latest 异常', r.latest);
    assert(r.listLen === 1 && r.full.content === r.latest.content && r.nextIndex === 2 && r.cycle === null, 'review 读取/序号异常', { listLen: r.listLen, nextIndex: r.nextIndex, cycle: r.cycle });
    results.state.review = { id: r.review.id, content: r.latest.content };
    return { review: r.review, latest: r.latest, listLen: r.listLen, nextIndex: r.nextIndex };
  });

  // ---------------- 9. db:character ----------------
  await step('db.character', 'db:character-roster-commit 真实写入（manual_edit）→ db:character-get-all / roster-read / continuity-timeline', async () => {
    const pp = results.state.project.path;
    const ctx = results.state.project.ctx;
    const characterId = 'draft:11111111-1111-4111-8111-111111111111';
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${JSON.stringify(pp)};
      const ctx = ${JSON.stringify(ctx)};
      const before = await __ok('db:character-get-all', pp, ctx);
      const rosterBefore = await __ok('db:character-roster-read', pp, ctx);
      const committed = await __ok('db:character-roster-commit', { intent: 'manual_edit', schemaVersion: 1, operationId: 'op-device-char-1', expectedRevision: 0, expectedIdentityRevision: 0, entries: [{ characterId: ${JSON.stringify(characterId)}, name: '沈青', role: 'protagonist', gender: '男', age: '十七', appearance: '青衫', personality: '沉静', background: '药铺学徒', abilities: '', motivation: '查明旧案', relationships: [], arc: '', notes: '' }] }, pp, ctx);
      const after = await __ok('db:character-get-all', pp, ctx);
      const rosterAfter = await __ok('db:character-roster-read', pp, ctx);
      const timeline = await __ok('db:character-continuity-timeline', after[0].characterId, pp, ctx);
      const nodes = await __ok('db:character-continuity-nodes', [after[0].characterId], pp, ctx);
      return { beforeLen: before.length, rosterBefore: { schemaVersion: rosterBefore.schemaVersion, revision: rosterBefore.revision, status: rosterBefore.status, entries: rosterBefore.entries.length }, committed: { success: committed.success, revision: committed.receipt && committed.receipt.revision, idempotent: committed.receipt && committed.receipt.idempotent }, after: after.map((c) => ({ characterId: c.characterId, name: c.name, role: c.role, gender: c.gender })), rosterAfter: { revision: rosterAfter.revision, status: rosterAfter.status, entries: rosterAfter.entries.length, first: rosterAfter.entries[0] && rosterAfter.entries[0].name }, timeline: { nodes: timeline.nodes.length, relations: timeline.relations.length }, nodes };
    })()`, { timeoutMs: 30000 });
    assert(r.beforeLen === 0 && r.rosterBefore.schemaVersion === 1 && r.rosterBefore.revision === 0 && r.rosterBefore.status === 'empty' && r.rosterBefore.entries === 0, '初始角色名单异常', r.rosterBefore);
    assert(r.committed.success === true && r.committed.revision === 1 && r.committed.idempotent === false, 'character-roster-commit 失败', r.committed);
    assert(r.after.length === 1 && r.after[0].name === '沈青' && r.after[0].role === 'protagonist', 'character-get-all 未读到新角色', r.after);
    assert(r.rosterAfter.revision === 1 && r.rosterAfter.status === 'ready' && r.rosterAfter.entries === 1 && r.rosterAfter.first === '沈青', 'character-roster-read 异常', r.rosterAfter);
    assert(r.timeline.nodes === 0 && r.timeline.relations === 0, 'continuity-timeline 异常', r.timeline);
    results.state.character = { characterId: r.after[0].characterId, name: '沈青' };
    return r;
  });

  // ---------------- 10. db 其他核心读/写 ----------------
  await step('db.misc', 'db:narrative-thread-list / plot-tree-read / consistency-exemption-save+list+revoke / revision-list / get-llm-stats 真实调用', async () => {
    const pp = results.state.project.path;
    const ctx = results.state.project.ctx;
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${JSON.stringify(pp)};
      const ctx = ${JSON.stringify(ctx)};
      const threads = await __ok('db:narrative-thread-list', pp, ctx);
      const candidates = await __ok('db:narrative-thread-review-candidates', pp, ctx);
      const plotTree = await __ok('db:plot-tree-read', pp, ctx);
      const exSave = await __ok('db:consistency-exemption-save', 'fact:device-1', '作者确认', 1, pp, ctx);
      const exList = await __ok('db:consistency-exemption-list', pp, ctx);
      const exRevoke = await __ok('db:consistency-exemption-revoke', 'fact:device-1', 1, pp, ctx);
      const exListAfter = await __ok('db:consistency-exemption-list', pp, ctx);
      const revisions = await __ok('db:revision-list', ${JSON.stringify(results.state.draft.id)}, pp, ctx);
      const revisionPending = await __ok('db:revision-get-pending', ${JSON.stringify(results.state.draft.id)}, pp, ctx);
      const llmStats = await __ok('db:get-llm-stats', pp, ctx);
      return { threadsLen: threads.length, candidatesLen: candidates.length, plotTree: { writingLanguage: plotTree.writingLanguage, blueprintsLen: plotTree.blueprints.length }, exSave, exListLen: exList.length, exKey: exList[0] && exList[0].stableFactKey, exListRevokedBefore: exList[0] && exList[0].revoked, exRevoke, exListAfter: exListAfter.map((x) => ({ key: x.stableFactKey, revoked: x.revoked })), revisionsLen: revisions.length, revisionPendingLen: Array.isArray(revisionPending) ? revisionPending.length : -1, llmStats: { totalCalls: llmStats.totalCalls } };
    })()`, { timeoutMs: 30000 });
    assert(r.threadsLen === 0 && r.candidatesLen === 0 && r.plotTree.writingLanguage === 'zh-CN' && r.plotTree.blueprintsLen === 2, '线程/剧情树读取异常', r);
    // Upstream list() returns both active and revoked rows (revoked flag toggled by revoke()).
    assert(r.exSave.success === true && r.exListLen === 1 && r.exKey === 'fact:device-1' && r.exListRevokedBefore === false && r.exRevoke.success === true && r.exListAfter.length === 1 && r.exListAfter[0].key === 'fact:device-1' && r.exListAfter[0].revoked === true, 'consistency-exemption 读写异常', r);
    assert(r.revisionsLen === 0 && r.revisionPendingLen === 0 && r.llmStats.totalCalls === 0, 'revision/llm 统计异常', r);
    return r;
  });

  // ---------------- 11. project:save / update-config ----------------
  await step('project.save_config', 'project:save（完整 novelConfig + 改名）/ project:update-config 带 session lease 落库并刷新最近列表', async () => {
    const pp = results.state.project.path;
    const ctx = results.state.project.ctx;
    const pidv = results.state.project.id;
    const newName = projectName + '改名';
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${JSON.stringify(pp)};
      const ctx = ${JSON.stringify(ctx)};
      const core = await __ok('db:project-core-get', pp, ctx);
      const novelConfig = { writingLanguage: core.writingLanguage, genre: '武侠', subGenre: core.subGenre, targetAudience: '大众', totalChapters: 88, wordsPerChapter: 3100, creativeStrategy: core.creativeStrategy, narrativeThreadDormantChapterThreshold: core.narrativeThreadDormantChapterThreshold, plotStructure: core.plotStructure, narrativePOV: core.narrativePov, goldenFinger: core.goldenFinger, globalGuidance: core.globalGuidance, coreOutline: '改后大纲：铜镜映出旧案。', worldSetting: core.worldSetting, protagonistProfile: core.protagonistProfile, writingStyle: '克制冷峻', referenceWorks: core.referenceWorks };
      const saved = await __ok('project:save', ${JSON.stringify(pidv)}, { id: ${JSON.stringify(pidv)}, path: pp, name: ${JSON.stringify(newName)}, novelConfig, characterStates: core.characterStates }, pp, ctx);
      const updated = await __ok('project:update-config', ${JSON.stringify(pidv)}, { id: ${JSON.stringify(pidv)}, path: pp, novelConfig: { genre: '仙侠', targetAudience: '青年', totalChapters: 90, wordsPerChapter: 3200, writingStyle: '克制冷峻', coreOutline: '二次更新大纲' } }, pp, ctx);
      const after = await __ok('db:project-core-get', pp, ctx);
      const recent = await __ok('project:recent-list');
      const entry = recent.find((x) => x.path === pp) || {};
      const stale = await __ok('project:save', ${JSON.stringify(pidv)}, { id: ${JSON.stringify(pidv)}, path: pp }, pp, { ...ctx, leaseId: 'stale-lease' });
      return { saved, updated, after: { projectName: after.projectName, genre: after.genre, targetAudience: after.targetAudience, totalChapters: after.totalChapters, wordsPerChapter: after.wordsPerChapter, writingStyle: after.writingStyle, coreOutline: after.coreOutline }, recentName: entry.name, stale };
    })()`, { timeoutMs: 30000 });
    assert(r.saved && r.saved.success === true && r.saved.recentProjectUpdated === true, 'project:save 失败', r.saved);
    assert(deepEqual(r.updated, { success: true }), 'project:update-config 失败', r.updated);
    assert(r.after.projectName === newName && r.after.genre === '仙侠' && r.after.totalChapters === 90 && r.after.wordsPerChapter === 3200 && r.after.writingStyle === '克制冷峻' && r.after.coreOutline === '二次更新大纲', 'project:save/update-config 未落库', r.after);
    assert(r.recentName === newName, '最近列表名称未刷新', r.recentName);
    assert(r.stale && r.stale.success === false && r.stale.failure && r.stale.failure.code === 'PROJECT_SESSION_STALE', '过期 lease 的 project:save 应失败', r.stale);
    results.state.project.name = newName;
    return r;
  });

  // ---------------- 12. fs:* ----------------
  await step('fs.boundary', 'fs:mkdir / write-json / read-json / write-file / read-file / list-dir / check-exists；越界与缺会话被拒绝', async () => {
    const pp = results.state.project.path;
    const ctx = results.state.project.ctx;
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const pp = ${JSON.stringify(pp)};
      const ctx = ${JSON.stringify(ctx)};
      const outside = ${JSON.stringify(HOST_DATA_DIR + '/outside-p25a.txt')};
      const notesDir = pp + '/notes';
      const jsonPath = notesDir + '/state.json';
      const txtPath = notesDir + '/a.txt';
      const nestedTxt = notesDir + '/deep/b.txt';
      const mkdir = await __ok('fs:mkdir', notesDir, pp, ctx);
      const existsBefore = await __ok('fs:check-exists', jsonPath, pp, ctx);
      const writeJson = await __ok('fs:write-json', jsonPath, { 中文: '书童', n: 1, nested: [1, 2, 3] }, pp, ctx);
      const readJson = await __ok('fs:read-json', jsonPath, pp, ctx);
      const writeFile = await __ok('fs:write-file', txtPath, '你好，书童 🖋️', pp, ctx);
      const readFile = await __ok('fs:read-file', txtPath, pp, ctx);
      const writeNested = await __ok('fs:write-file', nestedTxt, '深层目录', pp, ctx);
      const readNested = await __ok('fs:read-file', nestedTxt, pp, ctx);
      const listDir = await __ok('fs:list-dir', notesDir, pp, ctx);
      const existsAfter = await __ok('fs:check-exists', jsonPath, pp, ctx);
      const outsideRead = await __ok('fs:read-file', outside, pp, ctx);
      const outsideWrite = await __ok('fs:write-file', outside, 'evil', pp, ctx);
      const missing = await __ok('fs:read-file', notesDir + '/missing.txt', pp, ctx);
      const noSession = await __call('fs:check-exists', txtPath, pp);
      const stale = await __ok('fs:read-file', txtPath, pp, { ...ctx, leaseId: 'stale-lease' });
      return { mkdir, existsBefore, writeJson, readJson, writeFile, readFile, writeNested, readNested, listDirNames: listDir.map((x) => x.name + (x.isDir ? '/' : '')), existsAfter, outsideRead, outsideWrite, missing, noSession, stale };
    })()`, { timeoutMs: 30000 });
    assert(r.mkdir.success === true && r.existsBefore === false && r.writeJson.success === true && deepEqual(r.readJson, { success: true, data: { 中文: '书童', n: 1, nested: [1, 2, 3] } }), 'fs json 读写异常', r);
    assert(deepEqual(r.writeFile, { success: true, commitState: 'committed' }) && deepEqual(r.readFile, { success: true, content: '你好，书童 🖋️' }), 'fs 文本读写异常', { writeFile: r.writeFile, readFile: r.readFile });
    assert(r.writeNested.success === true && r.readNested.content === '深层目录', 'fs 深层写入异常', { nested: r.readNested });
    assert(r.listDirNames.includes('a.txt') && r.listDirNames.includes('state.json') && r.listDirNames.includes('deep/') && r.existsAfter === true, 'fs:list-dir 异常', r.listDirNames);
    assert(r.outsideRead.success === false && r.outsideRead.failure.code === 'PROJECT_FILE_OUTSIDE_PROJECT', '越界读未拒绝', r.outsideRead);
    assert(r.outsideWrite.success === false && r.outsideWrite.commitState === 'not_committed' && r.outsideWrite.failure.code === 'PROJECT_FILE_OUTSIDE_PROJECT', '越界写未拒绝', r.outsideWrite);
    assert(r.missing.success === false && r.missing.failure.code === 'PROJECT_FILE_NOT_FOUND', '缺失文件错误码异常', r.missing);
    assert(r.noSession.ok === false && r.noSession.error.message === 'PROJECT_SESSION_REQUIRED', '缺会话应拒绝', r.noSession);
    assert(r.stale.success === false && r.stale.failure.code === 'PROJECT_SESSION_STALE', '过期 lease 应拒绝', r.stale);
    results.state.fs = { jsonPath: results.state.project.path + '/notes/state.json' };
    return r;
  });

  // ---------------- 13. unsaved-edits ----------------
  const unsavedPayload = { version: 1, savedAt: '2026-12-18T00:00:00.000Z', activeDraftId: results.state.draft.id, content: '未保存正文草稿（设备端）', chapterNumber: 1, updatedAt: '2026-12-18T00:00:00.000Z' };
  await step('unsaved_edits', 'unsaved-edits:write 持久化到 VELA_HOME/unsaved-edits/<projectId>.json；同 sender read=null（renderer claims 语义）', async () => {
    const projectId = results.state.project.id;
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const write = await __ok('unsaved-edits:write', ${JSON.stringify(projectId)}, ${JSON.stringify(unsavedPayload)});
      const readSameSender = await __ok('unsaved-edits:read', ${JSON.stringify(projectId)});
      const badId = await __call('unsaved-edits:write', 'not-a-uuid', { version: 1 });
      return { write, readSameSender, badId };
    })()`);
    assert(r.write && r.write.success === true && r.readSameSender === null, 'unsaved-edits write/read 异常', r);
    assert(r.badId && r.badId.ok === false, '非法 projectId 应被拒绝', r.badId);
    const ls = runAsSh('ls -la files/ai-novel-writer-data/generations/' + generation + '/unsaved-edits');
    assert(ls.includes(projectId + '.json'), '磁盘缺少 unsaved-edits 文件', ls.split(/\r?\n/));
    results.state.unsavedEdits = unsavedPayload;
    return { write: r.write, readSameSender: r.readSameSender, badId: r.badId, disk: ls.split(/\r?\n/) };
  });

  // ---------------- 14. 会话切换 + project:delete + 重开 A ----------------
  await step('project.switch', 'A 开着时 project:create B（trusted 回滚保留 A）→ 授权打开 B（A lease 过期）→ project:delete B → 重开 A 数据仍在', async () => {
    const ppA = results.state.project.path;
    const ctxA = results.state.project.ctx;
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const ppA = ${JSON.stringify(ppA)};
      const ctxA = ${JSON.stringify(ctxA)};
      await __ok('host:dialog-queue', { kind: 'pickDirectory', value: ${JSON.stringify(HOST_DATA_DIR + '/projects')} });
      const grantCreateB = await __ok('dialog:select-folder', 'project-create');
      const createdB = await __ok('project:create', { name: ${JSON.stringify(projectNameB)}, parentGrantId: grantCreateB.grantId, genre: '武侠', targetAudience: '大众', writingLanguage: 'zh-CN' }, 'req-create-B');
      const ctxAfterCreateB = await __ok('project:get-runtime-context');
      const coreAAfterCreateB = await __ok('db:project-core-get', ppA, ctxA);
      await __ok('host:dialog-queue', { kind: 'pickDirectory', value: createdB.projectPath });
      const grantOpenB = await __ok('dialog:select-folder', 'project-open');
      const openedB = await __ok('project:open', { grantId: grantOpenB.grantId }, 'req-open-B');
      const ctxB = { projectId: openedB.project.id, leaseId: openedB.project.sessionLease, projectPath: openedB.project.path };
      const ctxAfterOpenB = await __ok('project:get-runtime-context');
      const staleDb = await __call('db:project-core-get', ppA, ctxA);
      const staleFs = await __ok('fs:read-file', ppA + '/notes/a.txt', ppA, ctxA);
      const staleSave = await __ok('project:save', ${JSON.stringify(results.state.project.id)}, { id: ${JSON.stringify(results.state.project.id)}, path: ppA }, ppA, ctxA);
      const deletedB = await __ok('project:delete', createdB.projectPath, '', '', ctxB);
      const ctxAfterDeleteB = await __ok('project:get-runtime-context');
      const recentAfterDelete = await __ok('project:recent-list');
      const reopenedA = await __ok('project:open', ppA, 'req-open-A2');
      const ctxA2 = { projectId: reopenedA.project.id, leaseId: reopenedA.project.sessionLease, projectPath: reopenedA.project.path };
      const core = await __ok('db:project-core-get', ppA, ctxA2);
      const blueprints = await __ok('db:blueprint-get-all', ppA, ctxA2);
      const draft = await __ok('db:draft-get-full', ${JSON.stringify(results.state.draft.id)}, ppA, ctxA2);
      const review = await __ok('db:review-get-latest', ${JSON.stringify(results.state.draft.id)}, ppA, ctxA2);
      const chars = await __ok('db:character-get-all', ppA, ctxA2);
      const stateJson = await __ok('fs:read-json', ppA + '/notes/state.json', ppA, ctxA2);
      return { createdB: { success: createdB.success, projectId: createdB.projectId, projectPath: createdB.projectPath, activeProjectPath: createdB.activeProjectPath, dbReady: createdB.dbReady, databaseRestored: createdB.databaseRestored }, ctxAfterCreateB, coreNameAfterCreateB: coreAAfterCreateB.projectName, grantOpenBName: grantOpenB.displayName, openedB: { success: openedB.success, id: openedB.project.id, path: openedB.project.path, sessionLease: openedB.project.sessionLease }, ctxAfterOpenB, staleDb, staleFs, staleSave, deletedB, ctxAfterDeleteB, recentAfterDelete: recentAfterDelete.map((x) => x.name), reopenedA: { success: reopenedA.success, id: reopenedA.project.id, lease: reopenedA.project.sessionLease }, core: { projectName: core.projectName, totalChapters: core.totalChapters, coreOutline: core.coreOutline }, blueprints: blueprints.map((b) => b.title), draftContent: draft.content, reviewContent: review && review.content, charCount: chars.length, stateJson: stateJson.data, ctxA2 };
    })()`, { timeoutMs: 60000 });
    assert(r.createdB.success === true && r.createdB.projectPath === HOST_DATA_DIR + '/projects/' + projectNameB, '创建 B 失败', r.createdB);
    assert(r.createdB.activeProjectPath === ppA && r.createdB.dbReady === true && r.createdB.databaseRestored === true, '创建 B 后应回到 A（trusted 回滚）', r.createdB);
    assert(r.ctxAfterCreateB.activeProjectPath === ppA && r.coreNameAfterCreateB === results.state.project.name, '创建 B 后 A 未保持打开', { ctx: r.ctxAfterCreateB, name: r.coreNameAfterCreateB });
    assert(r.openedB.success === true && r.openedB.id === r.createdB.projectId && r.openedB.path === r.createdB.projectPath, '通过授权打开 B 失败', r.openedB);
    assert(r.ctxAfterOpenB.activeProjectPath === r.createdB.projectPath, '打开 B 后 runtime-context 异常', r.ctxAfterOpenB);
    assert(r.staleDb.ok === false && r.staleDb.error.code === 'PROJECT_SESSION_STALE', 'A 旧 lease 的 db 调用应过期', r.staleDb);
    assert(r.staleFs.success === false && r.staleFs.failure.code === 'PROJECT_SESSION_STALE', 'A 旧 lease 的 fs 调用应过期', r.staleFs);
    assert(r.staleSave.success === false && r.staleSave.failure && r.staleSave.failure.code === 'PROJECT_CONTEXT_CHANGED', 'A 旧 lease 的 project:save 应失败', r.staleSave);
    assert(r.deletedB.success === true && r.deletedB.directoryDeleted === true, 'project:delete B 失败', r.deletedB);
    const lsB = adb('shell', 'run-as', PKG, 'ls', 'files/projects/' + projectNameB).out;
    assert(/No such file|No such/.test(lsB) || lsB === '', 'B 目录删除后仍存在: ' + lsB, lsB);
    assert(r.ctxAfterDeleteB.activeProjectPath === null && r.ctxAfterDeleteB.dbReady === true && !r.recentAfterDelete.includes(projectNameB), '删除 B 后状态异常', { ctx: r.ctxAfterDeleteB, recent: r.recentAfterDelete });
    assert(r.reopenedA.success === true && r.reopenedA.id === results.state.project.id && r.reopenedA.lease && r.reopenedA.lease !== ctxA.leaseId, '重开 A 失败或 lease 未更新', r.reopenedA);
    assert(r.core.projectName === results.state.project.name && r.core.totalChapters === 90 && r.core.coreOutline === '二次更新大纲', '重开 A 后 project-core 异常', r.core);
    assert(deepEqual(r.blueprints, ['雪夜归人', '第二章 铜镜微凉']), '重开 A 后 blueprint 异常', r.blueprints);
    assert(r.draftContent === results.state.draft.content && r.reviewContent === results.state.review.content && r.charCount === 1, '重开 A 后 draft/review/character 异常', { draftContent: r.draftContent, reviewContent: r.reviewContent, charCount: r.charCount });
    assert(r.stateJson && r.stateJson.中文 === '书童' && r.stateJson.n === 1, '重开 A 后 fs:read-json 异常', r.stateJson);
    results.state.project.sessionLease = r.reopenedA.lease;
    results.state.project.ctx = r.ctxA2;
    return r;
  });

  // ---------------- 15. force-stop 重启持久化 ----------------
  await step('restart.persist', 'force-stop 重启（新 Node 进程）：recent 持久 / unsaved-edits 新 sender 可读 / project:open 新 lease / core+blueprint+draft+review+character+fs 数据仍在', async () => {
    const ppA = results.state.project.path;
    const prevLease = results.state.project.sessionLease;
    const relaunch = await restartApp();
    const r = await cdp.evalJson(`(async () => {
      ${PAGE_HELPERS}
      const info = await __ok('host:runtime-info');
      const diag = await __ok('host:diagnostics');
      const state = await __ok('startup:get-state');
      const recent = await __ok('project:recent-list');
      const ctxBeforeOpen = await __ok('project:get-runtime-context');
      const unsaved = await __ok('unsaved-edits:read', ${JSON.stringify(results.state.project.id)});
      const t0 = performance.now();
      const opened = await __ok('project:open', ${JSON.stringify(ppA)}, 'req-open-A3');
      const openMs = Math.round((performance.now() - t0) * 10) / 10;
      const ctx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
      const core = await __ok('db:project-core-get', ${JSON.stringify(ppA)}, ctx);
      const blueprints = await __ok('db:blueprint-get-all', ${JSON.stringify(ppA)}, ctx);
      const draft = await __ok('db:draft-get-full', ${JSON.stringify(results.state.draft.id)}, ${JSON.stringify(ppA)}, ctx);
      const review = await __ok('db:review-get-latest', ${JSON.stringify(results.state.draft.id)}, ${JSON.stringify(ppA)}, ctx);
      const chars = await __ok('db:character-get-all', ${JSON.stringify(ppA)}, ctx);
      const stateJson = await __ok('fs:read-json', ${JSON.stringify(results.state.fs.jsonPath)}, ${JSON.stringify(ppA)}, ctx);
      const overview = await __ok('project:overview-current', ctx);
      return { info: { channels: info.channels, globalGeneration: info.globalGeneration, blockedCode: info.blockedCode }, diag: { started: diag.started, windowCount: diag.windowCount, hostErrors: diag.hostErrors, transportErrors: diag.transportErrors, safeStorage: diag.safeStorage, httpProxyCompat: diag.httpProxyCompat }, state: { state: state.state, globalGeneration: state.globalGeneration }, recentNames: recent.map((x) => x.name), ctxBeforeOpen, unsaved, opened: { success: opened.success, id: opened.project.id, path: opened.project.path, lease: opened.project.sessionLease }, openMs, core: { projectName: core.projectName, genre: core.genre, totalChapters: core.totalChapters, wordsPerChapter: core.wordsPerChapter, writingStyle: core.writingStyle, coreOutline: core.coreOutline }, blueprints: blueprints.map((b) => ({ chapterNumber: b.chapterNumber, title: b.title })), draftContent: draft.content, draftStatus: draft.status, reviewContent: review && review.content, chars: chars.map((c) => ({ name: c.name, role: c.role })), stateJson: stateJson.data, overview: { state: overview.state, projectId: overview.projectId, name: overview.name } };
    })()`, { timeoutMs: 60000 });
    assert(relaunch.pidGone === '' && relaunch.newPid !== relaunch.beforePid, 'force-stop 重启异常', relaunch);
    assert(r.info.channels.total === 328 && r.info.channels.upstream === 305 && r.info.channels.test === 23 && r.info.blockedCode === null, '重启后通道数异常', r.info.channels);
    assert(r.info.globalGeneration === results.state.globalGeneration && r.state.state === 'ready' && r.state.globalGeneration === results.state.globalGeneration, '重启后 globalGeneration 变化', { info: r.info.globalGeneration, state: r.state.globalGeneration });
    assert(r.diag.started === true && r.diag.windowCount === 1 && r.diag.httpProxyCompat === 'polyfilled' && r.diag.safeStorage.backend === EXPECTED_KEYSTORE_BACKEND, '重启后诊断异常', r.diag);
    assert(Array.isArray(r.diag.hostErrors) && r.diag.hostErrors.length === 0 && Array.isArray(r.diag.transportErrors) && r.diag.transportErrors.length === 0, '重启后宿主/传输错误非空', r.diag);
    assert(r.ctxBeforeOpen.activeProjectPath === null && r.ctxBeforeOpen.dbReady === true, '重启后初始 runtime-context 应为中性', r.ctxBeforeOpen);
    assert(r.recentNames.includes(results.state.project.name), '重启后最近列表缺少项目', r.recentNames);
    assert(r.unsaved && r.unsaved.version === 1 && r.unsaved.content === unsavedPayload.content && r.unsaved.activeDraftId === results.state.draft.id, '重启后 unsaved-edits 未从磁盘读出', r.unsaved);
    assert(r.opened.success === true && r.opened.id === results.state.project.id && r.opened.path === ppA && r.opened.lease && r.opened.lease !== prevLease, '重启后 project:open 异常', r.opened);
    assert(r.core.projectName === results.state.project.name && r.core.genre === '仙侠' && r.core.totalChapters === 90 && r.core.wordsPerChapter === 3200 && r.core.writingStyle === '克制冷峻' && r.core.coreOutline === '二次更新大纲', '重启后 project-core 数据丢失', r.core);
    assert(r.blueprints.length === 2 && r.blueprints[0].title === '雪夜归人' && r.blueprints[1].title === '第二章 铜镜微凉', '重启后 blueprint 数据丢失', r.blueprints);
    assert(r.draftContent === results.state.draft.content && r.draftStatus === 'reviewed', '重启后 draft 数据丢失', { draftStatus: r.draftStatus, len: r.draftContent && r.draftContent.length });
    assert(r.reviewContent === results.state.review.content, '重启后 review 数据丢失', r.reviewContent);
    assert(r.chars.length === 1 && r.chars[0].name === '沈青' && r.chars[0].role === 'protagonist', '重启后 character 数据丢失', r.chars);
    assert(r.stateJson && r.stateJson.中文 === '书童' && r.stateJson.n === 1 && deepEqual(r.stateJson.nested, [1, 2, 3]), '重启后 fs json 丢失', r.stateJson);
    assert(r.overview.state === 'ready' && r.overview.projectId === results.state.project.id && r.overview.name === results.state.project.name, '重启后 overview-current 异常', r.overview);
    const lsDb = runAsSh('ls -la files/projects/' + projectName + '/.ai-novel');
    assert(/project\.db/.test(lsDb), '重启后磁盘数据库缺失', lsDb.split(/\r?\n/));
    results.state.restart = { beforePid: relaunch.beforePid, newPid: relaunch.newPid, launch: { totalTimeMs: relaunch.launch.totalTimeMs, waitTimeMs: relaunch.launch.waitTimeMs }, openMs: r.openMs };
    return { relaunch: { beforePid: relaunch.beforePid, newPid: relaunch.newPid, amStart: { totalTimeMs: relaunch.launch.totalTimeMs, waitTimeMs: relaunch.launch.waitTimeMs } }, openMs: r.openMs, info: { channels: { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test }, globalGeneration: r.info.globalGeneration }, unsaved: r.unsaved, opened: r.opened, core: r.core, blueprints: r.blueprints, draftStatus: r.draftStatus, draftLen: r.draftContent.length, reviewContent: r.reviewContent, chars: r.chars, stateJson: r.stateJson, overview: r.overview, disk: lsDb.split(/\r?\n/) };
  });

  // ---------------- 16. 日志健康 ----------------
  await step('log.health', 'logcat 健康：2 次启动 / 无 FATAL / 无 hostBootFailed / 无未捕获异常 / 无 bridge:node-error / 无非预期 NodejsPlugin error', async () => {
    const raw = appTagLogcat();
    const health = logcatHealth(raw);
    const startup = parseHostStartup(raw);
    assert(health.startupCount >= 2, 'logcat 缺少两次 host 启动日志', { startupCount: health.startupCount });
    assert(health.hostErrors.length === 0, 'logcat 出现 host 未捕获错误', health.hostErrors.slice(0, 5));
    assert(health.unexpectedNodeErrors.length === 0, 'logcat 出现非预期 NodejsPlugin error', health.unexpectedNodeErrors.slice(0, 8));
    assert(health.fatal.length === 0, 'logcat 出现 FATAL/崩溃', health.fatal.slice(0, 5));
    assert(startup && startup.channels && startup.channels.total === 328, '重启后启动日志缺失', startup && startup.channels);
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
    project: results.state.project ? { id: results.state.project.id, name: results.state.project.name, path: results.state.project.path } : null,
    resultsFile: OUT_FILE,
  };
  save();
  console.log('\n===== SUMMARY =====');
  console.log(JSON.stringify(results.summary, null, 1));
  console.log('\n===== TESTS =====');
  for (const t of results.tests) console.log((t.pass ? 'PASS ' : 'FAIL ') + t.id + ' (' + t.ms + 'ms)' + (t.pass ? '' : ' — ' + (t.error || '').split(/\r?\n/)[0]));
  return results.summary.allPassed ? 0 : 1;
}

main().then((code) => {
  try { if (cdp) cdp.close(); } catch (_) {}
  process.exit(code);
}).catch((e) => {
  console.error('FATAL', e && e.stack || e);
  results.summary = { total: results.tests.length, passed: results.tests.filter((t) => t.pass).length, failed: results.tests.filter((t) => !t.pass).length, allPassed: false, fatal: String(e && e.stack || e).slice(0, 2000) };
  try { save(); } catch (_) {}
  try { if (cdp) cdp.close(); } catch (_) {}
  process.exit(2);
});
