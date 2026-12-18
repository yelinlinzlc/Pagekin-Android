'use strict';

/*
 * 书童 Pagekin 开发壳 — 真实宿主 Node 启动入口（P2-2b）
 * 运行于 @capawesome/capacitor-nodejs 0.4.0（Node 24.5.0-capawesome.1）。
 *
 * 层次：
 *   WebView bridge-shim.js（window.aiNovelAPI，P1-2 线协议）
 *     ⇄ Capacitor Nodejs 插件 channel.on / channel.post
 *     ⇄ 本文件（require('bridge') + 真实宿主 runtime.handleMessage）
 *     ⇄ ./pagekin-host.mjs（单文件 ESM：createHostRuntime + 上游 electron/ controllers/repositories
 *        + electron-shim 内联 + host/sqlite 适配层经 node_modules/better-sqlite3 自包含 shim 加载）
 *     ⇄ 上游 SQLite 项目库 / 全局数据目录（app.datadir()）
 *
 * 协议（与 app/www/bridge-shim.js 对应，P1-2 不变）：
 *   Web → Node（channel.on）
 *     ipc:invoke    (id, channel, args)   交给 runtime.handleMessage({eventName:'ipc:invoke', args:[id, channel, args]})
 *     ipc:send      (channel, args)       交给 runtime.handleMessage({eventName:'ipc:send', args:[channel, args]})
 *     ipc:handshake (clientInfo)          重新发送 bridge:ready（reason:'handshake'）
 *     saf:response  (payload)             P2-11 SAF 请求响应：{requestId, ok, result|error} → runtime.handleMessage
 *   Node → Web（channel.post）
 *     ipc:result    ({ id, value } | { id, error: { message, code, data? } })
 *     ipc:event     ({ channel, payload }) 含 host:saf-request（P2-11：宿主 dialog 钩子 → WebView → 原生 SAF）
 *   transport：{ postMessage: (eventName, payload) => channel.post(eventName, payload) }，
 *   host-runtime 的 deliverEvent/deliverResult 直接走原始 channel.post 线格式。
 *   P2-11：createHostRuntime({ saf: { enabled: true } }) 打开真实 SAF 钩子（预设队列仍优先，便于 e2e 预置）。
 *
 * Keystore（P2-12 T1/T3）：
 *   bridge-shim 在启动 Node 前调用 PagekinPlatform.prepareMasterKeyForNode()：Java 把 AndroidKeyStore
 *   AES-256-GCM 包装的 32 字节主密钥写入应用私有一次性文件 filesDir/.pk-boot/master.key（0600），
 *   主密钥原始字节不再经过 WebView JS / 环境变量。本文件启动时立刻读取该文件、覆写并删除，随后用
 *   createAesGcmKeystore(key, 'android_keystore_cached_aes256gcm') 注入同步 safeStorage 钩子。
 *   T1 fail-closed：主密钥缺失/非法时不注入任何 keystore（safeStorage.available=false，凭据仅会话内存），
 *   仅当显式设置 PAGEKIN_ALLOW_TEST_KEYSTORE=1（本地测试/冒烟）时才允许确定性测试 keystore。
 */

const fs = require('node:fs');
const path = require('node:path');

const BOOT_AT = Date.now();
const warnings = [];
process.on('warning', (w) => {
  try {
    warnings.push({ name: w.name || 'Warning', code: w.code || null, message: String(w.message || w).slice(0, 300), at: Date.now() });
    if (warnings.length > 50) warnings.shift();
  } catch (_) { /* ignore */ }
});

function errInfo(e) {
  if (!e) return { message: String(e) };
  if (typeof e !== 'object') return { message: String(e).slice(0, 600) };
  return {
    name: e.name || null,
    code: e.code !== undefined ? e.code : null,
    message: String(e.message || e).slice(0, 600),
    stack: e.stack ? String(e.stack).split('\n').slice(0, 6).join(' | ').slice(0, 1000) : null,
  };
}
function log(...args) {
  try { console.log('[host]', ...args); } catch (_) { /* ignore */ }
}
function logErr(...args) {
  try { console.error('[host]', ...args); } catch (_) { /* ignore */ }
}
function memSnapshot() {
  const m = process.memoryUsage();
  return {
    rssMB: Math.round((m.rss / 1048576) * 10) / 10,
    heapUsedMB: Math.round((m.heapUsed / 1048576) * 10) / 10,
    heapTotalMB: Math.round((m.heapTotal / 1048576) * 10) / 10,
    externalMB: Math.round((m.external / 1048576) * 10) / 10,
  };
}

// ---------------------------------------------------------------------------
// Bridge 引导（与 P1-2 相同）
// ---------------------------------------------------------------------------
const bridge = require('bridge');
const app = bridge.app;
const channel = bridge.channel;
const DATA_DIR = app.datadir();
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch (_) { /* ignore */ }
// P2-2b Android 适配：app.datadir() 在设备上是 /data/user/0/<pkg>/files，而 Android 上 /data/user/0 是指向
// /data/data 的符号链接；上游 global-data-migration 的 safeRoot() 会逐级 lstat 并要求所有祖先目录都不是符号链接，
// 否则返回 GLOBAL_ROOT_UNSAFE → GLOBAL_DATA_BLOCKED。这里把 dataDir 规范化到真实路径（/data/data/<pkg>/files）
// 再交给宿主运行时，存储位置不变。
let HOST_DATA_DIR = DATA_DIR;
try {
  const real = fs.realpathSync.native(DATA_DIR);
  if (typeof real === 'string' && real.length > 0) HOST_DATA_DIR = real;
} catch (_) { /* keep DATA_DIR */ }
// ARM64-01（P2-12）：上游 sqlite-project-migration / project-peek 使用
//   `process.env.LOCALAPPDATA || os.tmpdir()` 作为 SQLite 快照暂存根。
// Android 15 上 /tmp 存在但应用不可写（EACCES mkdir '/tmp/VibeCodingScratch/ai-novel-writer'），MEmu Android 9
// 恰好可写而漏检。这里在动态 import('./pagekin-host.mjs') 之前把 LOCALAPPDATA / TMPDIR / TEMP / TMP 全部指向
// 应用私有可写目录 `<filesDir>/tmp`（mkdir recursive）；host-runtime 启动时还会再次兜底校验/覆盖。
const HOST_TMP_DIR = path.join(HOST_DATA_DIR, 'tmp');
let tmpEnvChanged = [];
let tmpEnvError = null;
try {
  fs.mkdirSync(HOST_TMP_DIR, { recursive: true });
  for (const key of ['LOCALAPPDATA', 'TMPDIR', 'TEMP', 'TMP']) {
    if (process.env[key] !== HOST_TMP_DIR) { process.env[key] = HOST_TMP_DIR; tmpEnvChanged.push(key); }
  }
  // 可写自检：立即写探针文件，失败则启动日志明确暴露
  const probe = path.join(HOST_TMP_DIR, '.probe-' + process.pid);
  fs.writeFileSync(probe, 'ok');
  fs.unlinkSync(probe);
} catch (e) {
  tmpEnvError = (e && e.message) || String(e);
  try { logErr('初始化应用私有临时目录失败（ARM64-01）', JSON.stringify(errInfo(e))); } catch (_) { /* ignore */ }
}

function postMessage(eventName, ...args) {
  try {
    channel.post(eventName, ...args);
    return true;
  } catch (e) {
    logErr('channel.post 失败', eventName, errInfo(e));
    return false;
  }
}
function postEvent(ch, payload) {
  return postMessage('ipc:event', { channel: ch, payload });
}

process.on('uncaughtException', (err) => {
  logErr('uncaughtException', JSON.stringify(errInfo(err)));
  postEvent('bridge:node-error', { kind: 'uncaughtException', error: errInfo(err), source: 'pagekin-host', at: Date.now() });
});
process.on('unhandledRejection', (reason) => {
  logErr('unhandledRejection', JSON.stringify(errInfo(reason)));
  postEvent('bridge:node-error', { kind: 'unhandledRejection', error: errInfo(reason), source: 'pagekin-host', at: Date.now() });
});

// ---------------------------------------------------------------------------
// 生命周期（pause 必须立刻 release pauseLock，否则卡住插件握手）
// ---------------------------------------------------------------------------
const lifecycle = { pauses: 0, resumes: 0, lastPauseAt: null, lastResumeAt: null };
try {
  app.on('pause', (pauseLock) => {
    lifecycle.pauses += 1;
    lifecycle.lastPauseAt = Date.now();
    try { if (pauseLock && typeof pauseLock.release === 'function') pauseLock.release(); } catch (_) { /* ignore */ }
  });
  app.on('resume', () => {
    lifecycle.resumes += 1;
    lifecycle.lastResumeAt = Date.now();
    postEvent('app:lifecycle', {
      type: 'resume',
      at: Date.now(),
      pauseCount: lifecycle.pauses,
      resumeCount: lifecycle.resumes,
    });
  });
} catch (e) {
  logErr('lifecycle setup failed', errInfo(e));
}

// ---------------------------------------------------------------------------
// Keystore：P2-12 T3 一次性主密钥文件（Java prepareMasterKeyForNode 写入 filesDir/.pk-boot/master.key）
//   - 不再从 WebView JS / 环境变量接收主密钥原始字节（兼容旧 PK_MASTER_KEY 仅读后即删）。
//   - 读取后立刻覆写并 unlink，密钥只留在本进程内存中用于创建同步 AES-256-GCM keystore 钩子。
//   - T1 fail-closed：缺失/非法时不注入测试 keystore；仅 PAGEKIN_ALLOW_TEST_KEYSTORE=1 显式开启本地测试回退。
// ---------------------------------------------------------------------------
function readBootMasterKey() {
  const legacy = typeof process.env.PK_MASTER_KEY === 'string' ? process.env.PK_MASTER_KEY.trim() : '';
  try { delete process.env.PK_MASTER_KEY; } catch (_) { /* ignore */ }
  if (legacy) return { b64: legacy, source: 'pk_master_key_env' };
  const bootDir = path.join(DATA_DIR, '.pk-boot');
  const keyFile = path.join(bootDir, 'master.key');
  try {
    if (!fs.existsSync(keyFile)) return { b64: '', source: 'missing' };
    const stat = fs.statSync(keyFile);
    if (!stat.isFile() || stat.size > 256) {
      try { fs.unlinkSync(keyFile); } catch (_) {}
      return { b64: '', source: 'invalid_file' };
    }
    const raw = fs.readFileSync(keyFile, 'utf8').trim();
    try { fs.writeFileSync(keyFile, Buffer.alloc(Math.max(16, stat.size), 0x30)); } catch (_) {}
    try { fs.unlinkSync(keyFile); } catch (_) {}
    try { if (fs.readdirSync(bootDir).length === 0) fs.rmdirSync(bootDir); } catch (_) {}
    return { b64: raw, source: 'pk_master_key_file' };
  } catch (e) {
    logErr('读取一次性主密钥文件失败', JSON.stringify(errInfo(e)));
    return { b64: '', source: 'read_failed' };
  }
}
function resolveKeystore(host) {
  const { b64: rawEnv, source } = readBootMasterKey();
  if (rawEnv) {
    let key = null;
    try { key = Buffer.from(rawEnv, 'base64'); } catch (_) { key = null; }
    if (key && key.length === 32) {
      return {
        keystore: host.createAesGcmKeystore(key, 'android_keystore_cached_aes256gcm'),
        source,
        real: true,
      };
    }
    logErr('主密钥非法（需 base64 32 字节，实际长度 ' + (key ? key.length : 0) + '），fail-closed：不注入任何 keystore');
    try { if (key) key.fill(0); } catch (_) {}
  } else {
    logErr('未收到主密钥（' + source + '），fail-closed：safeStorage 不可用，凭据不会以测试/明文密钥落盘');
  }
  // T1: 仅显式本地测试开关允许公开种子确定性测试 keystore；Android 设备入口从不注入此开关。
  if (process.env.PAGEKIN_ALLOW_TEST_KEYSTORE === '1') {
    logErr('PAGEKIN_ALLOW_TEST_KEYSTORE=1：显式启用仅开发用确定性测试 keystore（不安全！）');
    return {
      keystore: host.createDeterministicTestKeystore(),
      source: 'deterministic_test_fallback',
      real: false,
    };
  }
  return { keystore: null, source: 'unavailable', real: false };
}

// ---------------------------------------------------------------------------
// 真实宿主启动
// ---------------------------------------------------------------------------
let runtime = null;
let runtimeStarted = false;
let keystoreInfo = { source: 'unknown', real: false };
let pendingHandshake = null;

function wireLogError(where, e) {
  logErr(where, JSON.stringify(errInfo(e)));
}

async function main() {
  log('加载真实宿主 pagekin-host.mjs…', 'pid=' + process.pid, 'node=' + process.version, 'platform=' + process.platform, 'arch=' + process.arch, 'appDataDir=' + DATA_DIR, 'hostDataDir=' + HOST_DATA_DIR);
  const tImport = Date.now();
  const host = await import('./pagekin-host.mjs');
  const importMs = Date.now() - tImport;
  log('pagekin-host.mjs 已加载', 'importMs=' + importMs, 'protocol=' + host.HOST_BRIDGE_PROTOCOL, 'version=' + host.HOST_BRIDGE_VERSION, 'schema=' + host.CURRENT_DESKTOP_SCHEMA_VERSION);

  const ks = resolveKeystore(host);
  keystoreInfo = { source: ks.source, real: ks.real, backend: ks.keystore ? (ks.keystore.backend || null) : null };
  log('keystore 已注入', 'source=' + ks.source, 'backend=' + keystoreInfo.backend, 'real=' + ks.real);

  // P2-13 G-12: real app identity from native getBootConfig (bridge-shim env) + app cache dir sibling of files/.
  const appVersionName = typeof process.env.PAGEKIN_APP_VERSION_NAME === 'string' && process.env.PAGEKIN_APP_VERSION_NAME ? process.env.PAGEKIN_APP_VERSION_NAME : null;
  const appVersionCodeRaw = typeof process.env.PAGEKIN_APP_VERSION_CODE === 'string' ? process.env.PAGEKIN_APP_VERSION_CODE : '';
  const appVersionCode = /^\d+$/.test(appVersionCodeRaw.trim()) ? Number(appVersionCodeRaw.trim()) : null;
  const appChannel = typeof process.env.PAGEKIN_APP_CHANNEL === 'string' && process.env.PAGEKIN_APP_CHANNEL ? process.env.PAGEKIN_APP_CHANNEL : null;
  const appInfo = (appVersionName || appVersionCode !== null || appChannel)
    ? {
        ...(appVersionName ? { versionName: appVersionName } : {}),
        ...(appVersionCode !== null ? { versionCode: appVersionCode } : {}),
        ...(appChannel ? { channel: appChannel } : {}),
      }
    : undefined;
  const appCacheDir = path.resolve(HOST_DATA_DIR, '..', 'cache');

  runtime = host.createHostRuntime({
    dataDir: HOST_DATA_DIR,
    ...(appInfo ? { appInfo } : {}),
    cacheDir: appCacheDir,
    transport: {
      // 原始 P1-2 线格式：ipc:result / ipc:event / bridge:ready 全部走 channel.post(eventName, payload)。
      postMessage: (eventName, payload) => {
        channel.post(eventName, payload);
      },
    },
    ...(ks.keystore
      ? { keystore: ks.keystore, keystoreSource: ks.source, keystoreReal: ks.real }
      : { keystoreSource: ks.source, keystoreReal: false }),
    consoleWarnings: false,
    // P2-11: 真实 SAF 文件/目录选择与导出回写（host:saf-request → bridge-shim → PagekinPlatform → saf:response）。
    saf: { enabled: true },
    // P2-12: 更新 6 通道经 host:update-request → bridge-shim → PagekinPlatform 原生更新（P1-7）。
    update: { enabled: true },
    // P2-13: 舞台通知经 host:notify-request → bridge-shim → PagekinPlatform.showStageNotification（原生日志/点击动作）。
    notify: { enabled: true },
    // 外部链接（官方主页 / GitHub Star / 模型服务商资源 / 问卷 / 文件助手引导）经 host:open-external-request → bridge-shim → PagekinPlatform.openExternalUrl 系统浏览器打开。
    externalLinks: { enabled: true },
    // P2-12 T3: host:* 测试/适配通道由 bridge-shim 依据原生 boot 配置（仅 debug 构建）经 env 开启；
    // host-runtime 读取 process.env.PAGEKIN_TEST_CHANNELS，生产 release 默认 0 条。
    onQuit: (code, kind) => {
      log('宿主请求退出', 'kind=' + kind, 'code=' + code);
      try {
        if (app && typeof app.exit === 'function') {
          app.exit(code);
        } else {
          log('app.exit 不可用，忽略退出请求（由壳返回键/Activity 生命周期决定）');
        }
      } catch (e) {
        wireLogError('onQuit.app.exit', e);
      }
    },
  });

  // 先挂桥接监听（bridge-shim 在收到 bridge:ready 前会 outbox 排队；早期 handshake 记录后等 start 完成）。
  channel.on('ipc:invoke', async (id, channelName, args) => {
    const t0 = Date.now();
    const argList = Array.isArray(args) ? args : [];
    try {
      await runtime.handleMessage({ eventName: 'ipc:invoke', args: [id, channelName, argList] });
      const ms = Date.now() - t0;
      if (channelName !== 'host:echo' || ms > 200) {
        const extra = channelName === 'host:diagnostics' ? ' mem=' + JSON.stringify(memSnapshot()) : '';
        log('invoke', String(channelName), 'id=' + id, 'ms=' + ms + extra);
      }
    } catch (e) {
      // handleMessage 设计上永不 reject；这里只防御性记录。
      wireLogError('ipc:invoke handler ' + String(channelName), e);
    }
  });

  channel.on('ipc:send', (channelName, args) => {
    const argList = Array.isArray(args) ? args : [];
    Promise.resolve(runtime.handleMessage({ eventName: 'ipc:send', args: [channelName, argList] })).catch((e) => {
      wireLogError('ipc:send handler ' + String(channelName), e);
    });
  });

  channel.on('ipc:handshake', (clientInfo) => {
    if (!runtimeStarted) {
      pendingHandshake = clientInfo === undefined ? null : clientInfo;
      log('收到早期 ipc:handshake，等待 runtime.start 完成（boot ready 随后发出）');
      return;
    }
    Promise.resolve(runtime.handleMessage({ eventName: 'ipc:handshake', args: [clientInfo === undefined ? null : clientInfo] })).catch((e) => {
      wireLogError('ipc:handshake handler', e);
    });
  });

  // P2-11：WebView 侧 bridge-shim 调用原生 SAF 插件后的响应（成功/取消/错误/超时后迟到都走这里）。
  channel.on('saf:response', (payload) => {
    Promise.resolve(runtime.handleMessage({ eventName: 'saf:response', args: [payload] })).then((res) => {
      if (res && res.matched === false) log('saf:response 未匹配（迟到或已超时）');
    }).catch((e) => {
      wireLogError('saf:response handler', e);
    });
  });

  // P2-12：WebView 侧 bridge-shim 调用 PagekinPlatform 更新方法后的响应（host:update-request → update:response）。
  channel.on('update:response', (payload) => {
    Promise.resolve(runtime.handleMessage({ eventName: 'update:response', args: [payload] })).then((res) => {
      if (res && res.matched === false) log('update:response 未匹配（迟到或已超时）');
    }).catch((e) => {
      wireLogError('update:response handler', e);
    });
  });
  channel.on('update:hello', (payload) => {
    Promise.resolve(runtime.handleMessage({ eventName: 'update:hello', args: [payload === undefined ? null : payload] })).catch((e) => {
      wireLogError('update:hello handler', e);
    });
  });

  // P2-13 F-02：WebView 侧 bridge-shim 调用 PagekinPlatform 通知方法后的响应（host:notify-request → notify:response）。
  channel.on('notify:response', (payload) => {
    Promise.resolve(runtime.handleMessage({ eventName: 'notify:response', args: [payload] })).then((res) => {
      if (res && res.matched === false) log('notify:response 未匹配（迟到或已超时）');
    }).catch((e) => {
      wireLogError('notify:response handler', e);
    });
  });
  // P2-13 F-02：原生通知点击/动作（{action:'click'|'stop', runId, route, ...}）→ 宿主 diagnostics.notifyActions。
  channel.on('notify:action', (payload) => {
    Promise.resolve(runtime.handleMessage({ eventName: 'notify:action', args: [payload] })).catch((e) => {
      wireLogError('notify:action handler', e);
    });
  });

  // 外部链接：WebView 侧 bridge-shim 调用 PagekinPlatform.openExternalUrl（系统浏览器）后的响应 → 宿主 openExternal 结果。
  channel.on('open-external:response', (payload) => {
    Promise.resolve(runtime.handleMessage({ eventName: 'open-external:response', args: [payload] })).then((res) => {
      if (res && res.matched === false) log('open-external:response 未匹配（迟到或已超时）');
    }).catch((e) => {
      wireLogError('open-external:response handler', e);
    });
  });

  const tStart = Date.now();
  const info = await runtime.start();
  runtimeStarted = true;
  const startMs = Date.now() - tStart;
  const diag = runtime.getDiagnostics();
  log('host runtime 启动完成', JSON.stringify({
    startMs,
    importMs,
    node: diag.node,
    sqliteVersion: diag.sqliteVersion,
    schemaVersion: info.schemaVersion,
    pid: process.pid,
    globalGeneration: diag.globalGeneration,
    blockedCode: diag.blockedCode,
    channels: { total: info.channels.total, upstream: info.channels.upstream, test: info.channels.test },
    keystore: keystoreInfo,
    safeStorage: diag.safeStorage,
    httpProxyCompat: diag.httpProxyCompat,
    timings: diag.timings,
    paths: diag.paths,
    tmpDir: process.env.TMPDIR || null,
    localAppData: process.env.LOCALAPPDATA || null,
    tempEnv: { changed: tmpEnvChanged, error: tmpEnvError },
    appInfo: appInfo || null,
    appCacheDir,
    memory: memSnapshot(),
    bootDelayMs: Date.now() - BOOT_AT,
    pendingHandshake: pendingHandshake !== null,
  }));
  pendingHandshake = null;
}

main().catch((e) => {
  logErr('宿主启动失败', (e && e.stack) || String(e));
  postEvent('bridge:node-error', { kind: 'hostBootFailed', error: errInfo(e), source: 'pagekin-host', at: Date.now() });
});
