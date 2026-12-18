/* 书童 Pagekin · Android 桥接垫片（window.aiNovelAPI ⇄ Capacitor Nodejs 插件 ⇄ Node router）
 *
 * 目标：在 Android WebView 中提供与上游 electron/preload.ts 同签名、同语义的 window.aiNovelAPI。
 * 传输层：@capawesome/capacitor-nodejs 0.4.0 的 message / ready 事件（startMode = "manual"）。
 *
 * 消息协议（v0.1.0 / protocol 1）
 *   Web → Node（Nodejs.send({ eventName, args })）
 *     ipc:invoke    args: [id, channel, args]   请求；id 为 Web 侧单调递增整数
 *     ipc:send      args: [channel, args]       单向消息（不等回执，不产生 ipc:result）
 *     ipc:handshake args: [clientInfo]          请求 Node 重发 bridge:ready（页面 reload / 重连）
 *   Node → Web（channel.post(...) → 页面 Nodejs 'message' 事件的 args[0]）
 *     ipc:result    args: [{ id, value }]       成功：原样 resolve(value)（含上游 {success:false,failure} 封套）
 *                   args: [{ id, error: { message, code?, data? } }]  失败：reject Error(message) 且带 .code
 *     ipc:event     args: [{ channel, payload }] 事件：分发给 aiNovelAPI.on(channel, cb) 的 cb(payload)
 *   握手
 *     Node 注册完全部通道后主动发 ipc:event(bridge:ready, { protocol, version, node, pid, datadir, ... })
 *     Web 收到后才置 ready、冲刷就绪前队列并 resolve window.__pkBridge.ready
 *
 * 启动竞态
 *   - 请求：Node 握手前 invoke/send 进入 outbox（保持顺序），握手完成后依次发送
 *   - 事件：Node 握手前到达的 ipc:event 暂存 preReadyEvents（上限 256），握手后补发；
 *           Capacitor 插件对 message 事件本身也启用了 retainUntilConsumed
 *   - 页面 reload：Node 已在运行时 start() 会以 NODE_ALREADY_RUNNING 拒绝，垫片改为发送 ipc:handshake 重新握手
 *
 * 超时
 *   默认 30s；可用 __pkBridge.setChannelTimeout(channel, ms)（精确通道优先于 'prefix*' 前缀；0 = 不超时，
 *   null/undefined = 清除该通道设置）、__pkBridge.setDefaultTimeout(ms)、
 *   __pkBridge.invokeWithTimeout(ms, channel, ...args)、
 *   __pkBridge.invoke(channel, argsArray, { timeoutMs }) 覆盖，超时 reject code = IPC_TIMEOUT
 *
 * 调试
 *   window.__pkBridge = { version, protocol, ready, isReady(), info(), getNodeInfo(), getStats(),
 *                         invoke(channel, args, options), invokeWithTimeout(timeoutMs, channel, ...args),
 *                         setChannelTimeout, getChannelTimeout, setDefaultTimeout, api }
 */
(function (win) {
  'use strict';

  var VERSION = '0.1.0';
  var PROTOCOL = 1;
  var DEFAULT_TIMEOUT_MS = 30000;
  var READY_TIMEOUT_MS = 30000;
  var PRE_READY_EVENT_LIMIT = 256;

  function nowPerf() {
    try {
      if (win.performance && typeof win.performance.now === 'function') return win.performance.now();
    } catch (_) {}
    return Date.now();
  }
  function round1(n) { return Math.round(n * 10) / 10; }
  function cloneJson(v) { try { return JSON.parse(JSON.stringify(v)); } catch (_) { return null; } }

  function makeError(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }

  // ---------------------------------------------------------------------------
  // 状态
  // ---------------------------------------------------------------------------
  var stats = {
    invokeCalls: 0,
    sendCalls: 0,
    resultsOk: 0,
    resultsError: 0,
    eventsIn: 0,
    eventsDispatched: 0,
    eventsDropped: 0,
    preReadyEventsBuffered: 0,
    outboxQueued: 0,
    outboxFlushed: 0,
    timeouts: 0,
    lateResults: 0,
    sendFailures: 0,
    handshakesReceived: 0,
    handshakesRequested: 0,
    listenerReattaches: 0
  };

  var timings = {
    shimLoadedPerfMs: round1(nowPerf()),
    shimLoadedEpoch: Date.now(),
    masterKeyFetchedPerfMs: null,
    startCalledPerfMs: null,
    startResolvedPerfMs: null,
    nativeReadyPerfMs: null,
    handshakeReceivedPerfMs: null,
    handshakeDelayFromShimMs: null,
    readyResolvedPerfMs: null
  };

  // P2-2b/P2-12: 真机 Keystore 主密钥同步（仅记录元数据，绝不保存/暴露密钥材料）。
  // P2-12 T3: 主密钥原始字节不再经 WebView JS/环境变量传递；由 PagekinPlatform.prepareMasterKeyForNode()
  // 写入应用私有一次性文件 filesDir/.pk-boot/master.key，Node 启动入口读取后立刻删除。
  var secureBoot = {
    masterKeyRequested: false,
    masterKeyDelivered: false,
    masterKeyCreated: null,
    masterKeyBytes: null,
    masterKeyElapsedMs: null,
    masterKeyError: null,
    masterKeySource: null,
    bootConfig: null
  };

  var nodejs = null;
  var messageHandle = null;
  var readyHandle = null;
  var active = false;
  var nodeReady = false;
  var nodeInfo = null;
  var handshakeRequestedAt = 0;
  var readySettled = false;
  var seq = 0;
  var zoomLevel = 0;

  // P2-13 F-02：原生通知点击/停止动作的桥接状态（Window.aiNovelAPI.on('notification:action') / __pkBridge.notifications）。
  var notificationActions = {
    received: 0,
    duplicates: 0,
    dispatched: 0,
    sentToNode: 0,
    lastAction: null,
    lastAt: 0,
    lastError: null,
    pending: [],
    unsentToNode: [],
    seenIds: [],
    seenMap: {},
    listenersAttached: false,
    polls: 0,
    lastPollError: null,
    pollTimer: null
  };
  var notifyPollBusy = false;
  var notifyBridgeStats = {
    requests: 0, ok: 0, errors: 0, responsesSent: 0, responseSendFailures: 0,
    invalidRequests: 0, lastAction: null, lastAt: 0, lastError: null
  };
  var NOTIFY_ACTIONS = ['show', 'cancel', 'get-status'];

  var pending = new Map();      // id -> { id, channel, resolve, reject, timer, queuedAt, sentPerfMs, timeoutMs }
  var outbox = [];              // { eventName, args, hooks }  Node 握手前的待发队列
  var listeners = new Map();    // channel -> [{ fn, once, removed }]
  var preReadyEvents = [];      // { channel, payload }  握手前到达的 ipc:event
  var retryTimers = [];

  var defaultTimeoutMs = DEFAULT_TIMEOUT_MS;
  var channelTimeouts = new Map();

  var readyResolve = null;
  var readyReject = null;
  var readyPromise = new Promise(function (resolve, reject) {
    readyResolve = resolve;
    readyReject = reject;
  });
  // 避免无人 await 时在浏览器/WebView 触发 unhandledrejection；等待方仍可正常 catch
  readyPromise.catch(function () {});

  // ---------------------------------------------------------------------------
  // 超时策略
  // ---------------------------------------------------------------------------
  function resolveTimeout(channel) {
    if (channelTimeouts.has(channel)) return channelTimeouts.get(channel);
    var foundKey = null;
    channelTimeouts.forEach(function (_ms, key) {
      if (key.length > 1 && key.charAt(key.length - 1) === '*' && channel.indexOf(key.slice(0, -1)) === 0) {
        if (foundKey === null || key.length > foundKey.length) foundKey = key;
      }
    });
    if (foundKey !== null) return channelTimeouts.get(foundKey);
    return defaultTimeoutMs;
  }
  function normalizeTimeoutMs(value, fallback) {
    if (value === undefined || value === null) return fallback;
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    return n < 0 ? 0 : n;
  }

  // ---------------------------------------------------------------------------
  // 出站发送
  // ---------------------------------------------------------------------------
  function transmit(item) {
    if (!active || !nodejs) {
      if (item.hooks && item.hooks.onError) item.hooks.onError(makeError('BRIDGE_UNAVAILABLE', 'Nodejs 插件不可用'));
      return;
    }
    var ret;
    try {
      ret = nodejs.send({ eventName: item.eventName, args: item.args });
    } catch (err) {
      stats.sendFailures++;
      if (item.hooks && item.hooks.onError) item.hooks.onError(err);
      return;
    }
    if (ret && typeof ret.then === 'function') {
      ret.then(function () {
        if (item.hooks && item.hooks.onSent) {
          try { item.hooks.onSent(); } catch (_) {}
        }
      }, function (err) {
        stats.sendFailures++;
        if (item.hooks && item.hooks.onError) item.hooks.onError(err);
      });
    } else if (item.hooks && item.hooks.onSent) {
      try { item.hooks.onSent(); } catch (_) {}
    }
  }

  function enqueue(eventName, args, hooks) {
    var item = { eventName: eventName, args: args, hooks: hooks || {} };
    if (!active) {
      if (item.hooks.onError) item.hooks.onError(makeError('BRIDGE_UNAVAILABLE', 'Nodejs 插件不可用（非 Android 原生环境）'));
      return;
    }
    if (!nodeReady) {
      stats.outboxQueued++;
      outbox.push(item);
      return;
    }
    transmit(item);
  }

  function flushOutbox() {
    if (!outbox.length) return;
    var items = outbox;
    outbox = [];
    stats.outboxFlushed += items.length;
    for (var i = 0; i < items.length; i++) transmit(items[i]);
  }

  function sendHandshake(reason) {
    if (!active || !nodejs) return;
    stats.handshakesRequested++;
    handshakeRequestedAt = Date.now();
    try {
      var ret = nodejs.send({
        eventName: 'ipc:handshake',
        args: [{ version: VERSION, protocol: PROTOCOL, reason: String(reason || 'manual'), at: Date.now() }]
      });
      if (ret && typeof ret.then === 'function') ret.catch(function () {});
    } catch (_) {}
  }

  function scheduleHandshakeRetries() {
    if (retryTimers.length) return;
    var delays = [800, 2500, 6000];
    for (var i = 0; i < delays.length; i++) {
      (function (delay) {
        retryTimers.push(setTimeout(function () {
          if (nodeReady || !active) return;
          // Capacitor 在页面 reload 的 onPageStarted 中会调用 bridge.reset() 清空所有原生插件监听；
          // 若新页面脚本在 reset 之前就注册了 addListener，监听会被清掉且收不到任何 Node 消息。
          // 因此重试时先重挂监听（remove 旧回调 → add 新回调，避免重复投递），再请求握手。
          attachNodeListeners('retry');
          sendHandshake('retry-' + delay);
        }, delay));
      })(delays[i]);
    }
  }

  // ---------------------------------------------------------------------------
  // 入站消息（Node → Web）
  // ---------------------------------------------------------------------------
  function onNodeMessage(ev) {
    if (!ev || !ev.eventName) return;
    var args = ev.args || [];
    var payload = args.length ? args[0] : undefined;
    try {
      if (ev.eventName === 'ipc:result') {
        handleResult(payload);
      } else if (ev.eventName === 'ipc:event') {
        handleIpcEvent(payload);
      }
      // 其它事件名保留给未来扩展（当前 Node router 只发送 ipc:result / ipc:event）
    } catch (err) {
      try { console.error('[pkBridge] 处理 Node 消息异常:', err && err.message || err); } catch (_) {}
    }
  }

  function handleResult(msg) {
    if (!msg || typeof msg !== 'object') return;
    var p = pending.get(msg.id);
    if (!p) {
      stats.lateResults++;
      return;
    }
    pending.delete(msg.id);
    if (p.timer !== null) {
      clearTimeout(p.timer);
      p.timer = null;
    }
    var hasError = msg.error !== undefined && msg.error !== null && msg.error !== false;
    if (hasError) {
      stats.resultsError++;
      var err;
      if (typeof msg.error === 'object') {
        err = new Error(msg.error.message ? String(msg.error.message) : ('IPC 调用失败: ' + p.channel));
        if (msg.error.code !== undefined && msg.error.code !== null) err.code = msg.error.code;
        if (msg.error.data !== undefined) err.data = msg.error.data;
        if (msg.error.remoteName) err.remoteName = msg.error.remoteName;
      } else {
        err = new Error(String(msg.error));
      }
      err.channel = p.channel;
      p.reject(err);
    } else {
      stats.resultsOk++;
      p.resolve(msg.value);
    }
  }

  function dispatchEvent(channel, payload) {
    var arr = listeners.get(channel);
    if (!arr || !arr.length) {
      if (channel === 'bridge:node-error') {
        try { console.error('[pkBridge] Node 错误事件:', payload); } catch (_) {}
      }
      return;
    }
    stats.eventsDispatched++;
    var snapshot = arr.slice();
    for (var i = 0; i < snapshot.length; i++) {
      var entry = snapshot[i];
      if (entry.removed) continue;
      if (entry.once) removeEntry(channel, entry);
      try {
        entry.fn(payload);
      } catch (err) {
        try { console.error('[pkBridge] 事件监听器异常 (' + channel + '):', err && err.message || err); } catch (_) {}
      }
    }
  }

  function handleIpcEvent(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.channel !== 'string') return;
    stats.eventsIn++;
    if (msg.channel === 'bridge:ready') {
      if (nodeReady) return; // 重复握手回执忽略
      nodeReady = true;
      nodeInfo = msg.payload || {};
      stats.handshakesReceived++;
      timings.handshakeReceivedPerfMs = round1(nowPerf());
      timings.handshakeDelayFromShimMs = round1(timings.handshakeReceivedPerfMs - timings.shimLoadedPerfMs);
      flushOutbox();
      try { sendUpdateHello(); } catch (_) {}
      try { flushUnsentNotificationActionsToNode(); } catch (_) {}
      if (!readySettled) {
        readySettled = true;
        timings.readyResolvedPerfMs = round1(nowPerf());
        readyResolve({
          protocol: PROTOCOL,
          version: VERSION,
          node: nodeInfo,
          timings: cloneJson(timings)
        });
      }
      dispatchEvent('bridge:ready', msg.payload);
      var early = preReadyEvents;
      preReadyEvents = [];
      for (var i = 0; i < early.length; i++) dispatchEvent(early[i].channel, early[i].payload);
      return;
    }
    if (!nodeReady) {
      if (preReadyEvents.length < PRE_READY_EVENT_LIMIT) {
        preReadyEvents.push({ channel: msg.channel, payload: msg.payload });
        stats.preReadyEventsBuffered++;
      } else {
        stats.eventsDropped++;
      }
      return;
    }
    dispatchEvent(msg.channel, msg.payload);
  }

  // ---------------------------------------------------------------------------
  // 事件监听
  // ---------------------------------------------------------------------------
  function removeEntry(channel, entry) {
    entry.removed = true;
    var arr = listeners.get(channel);
    if (!arr) return;
    var idx = arr.indexOf(entry);
    if (idx >= 0) arr.splice(idx, 1);
    if (arr.length === 0) listeners.delete(channel);
  }

  function addListener(channel, callback, once) {
    if (typeof channel !== 'string' || !channel) throw new TypeError('aiNovelAPI.on: channel 必须是非空字符串');
    if (typeof callback !== 'function') throw new TypeError('aiNovelAPI.on: callback 必须是函数');
    var arr = listeners.get(channel);
    if (!arr) {
      arr = [];
      listeners.set(channel, arr);
    }
    var entry = { fn: callback, once: !!once, removed: false };
    arr.push(entry);
    return function off() {
      if (entry.removed) return;
      removeEntry(channel, entry);
    };
  }

  // ---------------------------------------------------------------------------
  // invoke
  // ---------------------------------------------------------------------------
  function invokeInternal(timeoutOverride, channel, args) {
    return new Promise(function (resolve, reject) {
      if (typeof channel !== 'string' || !channel) {
        reject(makeError('INVALID_CHANNEL', 'invoke: channel 必须是非空字符串'));
        return;
      }
      if (!active || !nodejs) {
        reject(makeError('BRIDGE_UNAVAILABLE', 'Nodejs 插件不可用（非 Android 原生环境）'));
        return;
      }
      var argList = Array.isArray(args) ? args : [];
      var id = ++seq;
      var timeoutMs = normalizeTimeoutMs(timeoutOverride, resolveTimeout(channel));
      var entry = {
        id: id,
        channel: channel,
        resolve: resolve,
        reject: reject,
        timer: null,
        queuedAt: Date.now(),
        sentPerfMs: null,
        timeoutMs: timeoutMs
      };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(function () {
          if (!pending.has(id)) return;
          pending.delete(id);
          entry.timer = null;
          stats.timeouts++;
          reject(makeError('IPC_TIMEOUT', 'IPC 调用超时（' + timeoutMs + ' ms）：' + channel));
        }, timeoutMs);
      }
      pending.set(id, entry);
      stats.invokeCalls++;
      enqueue('ipc:invoke', [id, channel, argList], {
        onSent: function () {
          entry.sentPerfMs = round1(nowPerf());
        },
        onError: function (err) {
          if (!pending.has(id)) return;
          pending.delete(id);
          if (entry.timer !== null) {
            clearTimeout(entry.timer);
            entry.timer = null;
          }
          var detail = err && (err.code || err.message) ? (' [' + (err.code || '') + (err.code && err.message ? ' ' : '') + (err.message || '') + ']') : '';
          reject(makeError('BRIDGE_SEND_FAILED', '发送到 Node 失败：' + channel + detail));
        }
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 对外 API：window.aiNovelAPI（与 src/shared/desktop-api.ts 的 AiNovelAPI 对齐）
  // ---------------------------------------------------------------------------
  var api = {
    invoke: function (channel) {
      var args = Array.prototype.slice.call(arguments, 1);
      return invokeInternal(undefined, channel, args);
    },
    on: function (channel, callback) {
      return addListener(channel, callback, false);
    },
    once: function (channel, callback) {
      addListener(channel, callback, true);
    },
    send: function (channel) {
      var args = Array.prototype.slice.call(arguments, 1);
      if (typeof channel !== 'string' || !channel) {
        try { console.warn('[pkBridge] send: channel 必须是非空字符串'); } catch (_) {}
        return;
      }
      stats.sendCalls++;
      enqueue('ipc:send', [channel, args], {
        onError: function (err) {
          try { console.warn('[pkBridge] send 失败 (' + channel + '):', err && (err.message || err)); } catch (_) {}
        }
      });
    },
    setZoomLevel: function (level) {
      var n = Number(level);
      if (isFinite(n)) zoomLevel = n;
    },
    setZoomFactor: function (factor) {
      var f = Number(factor);
      if (isFinite(f) && f > 0) zoomLevel = Math.log(f) / Math.log(1.2);
    },
    getZoomLevel: function () {
      return zoomLevel;
    }
  };

  if (!win.aiNovelAPI) win.aiNovelAPI = api;

  // ---------------------------------------------------------------------------
  // 调试 / 测试入口：window.__pkBridge
  // ---------------------------------------------------------------------------
  function listenerSummary() {
    var out = {};
    listeners.forEach(function (arr, channel) { out[channel] = arr.length; });
    return out;
  }
  function channelTimeoutsSnapshot() {
    var out = {};
    channelTimeouts.forEach(function (ms, key) { out[key] = ms; });
    return out;
  }

  // ---------------------------------------------------------------------------
  // Android 平台壳（P1 平台壳生产化）
  //   返回键：@capacitor/app App.addListener('backButton') → __pkBack()（关抽屉 → 回上一屏 → 回书房）
  //           书房根页 / __pkBack 不可用 → App.exitApp() 结束 Activity 一次；
  //           冷启动 / reload 的未就绪窗口由 MainActivity 原生兜底回调直接 finish()（setBackHandlerReady 关闭兜底，
  //           页面 onPageStarted → bridge.reset() 后兜底重新启用，本垫片校验到未就绪会重挂监听）。
  //   通知权限：ensureNotificationPermission() Android 9 直接 granted:true 不弹窗；Android 13+ 才走系统运行时授权。
  //           startForegroundTask(opts) 先 ensureNotificationPermission 再起 FGS（保持 Android 9 无弹窗、行为不回归）。
  //   安全区：getDeviceInfo() → 仅当 WebView 真的铺到系统栏下方时注入 --pk-inset-top/--pk-inset-bottom 与 html.pk-e2e-*。
  //           非原生环境（桌面原型浏览器）全部跳过，不注册返回键、不注入 padding。
  // ---------------------------------------------------------------------------
  var BACK_STATS_KEY = 'pk-platform-back-stats';
  var backStats = {
    appPluginAvailable: false,
    listenerAttached: false,
    handlerReadyReported: false,
    nativeFallbackEnabled: null,
    received: 0,
    handledInApp: 0,
    exitRequested: 0,
    reattaches: 0,
    lastAction: null,
    lastAt: 0,
    actions: []
  };
  var safeArea = {
    ready: false,
    skipped: null,
    error: null,
    edgeToEdgeActive: false,
    appliedTop: false,
    appliedBottom: false,
    insetTopCssPx: 0,
    insetBottomCssPx: 0,
    raw: null,
    appliedAt: null
  };
  var safeAreaPromise = null;
  var insetsReadyResolve = null;
  var insetsReadyPromise = new Promise(function (resolve) { insetsReadyResolve = resolve; });
  var backVerifyTimers = [];
  var backReattachCount = 0;

  function round2(n) { return Math.round(n * 100) / 100; }

  function getCapPlugin(name) {
    try {
      var cap = win.Capacitor;
      if (cap && cap.Plugins && cap.Plugins[name]) return cap.Plugins[name];
    } catch (_) {}
    return null;
  }
  function getPlatformPlugin() { return getCapPlugin('PagekinPlatform'); }
  function getAppPlugin() { return getCapPlugin('App'); }
  function isNativeShell() {
    try {
      var cap = win.Capacitor;
      if (!cap) return false;
      if (typeof cap.isNativePlatform === 'function') {
        try { if (cap.isNativePlatform() === true) return true; } catch (_) {}
      }
      return !!(cap.Plugins && (cap.Plugins.PagekinPlatform || cap.Plugins.App));
    } catch (_) { return false; }
  }

  // ---- 返回键状态机 ----
  function snapshotPkUi() {
    var st = win.PK && win.PK.state;
    if (!st) return { available: false, screen: null, sheet: null, stackDepth: 0 };
    return {
      available: true,
      screen: st.screen || null,
      sheet: st.sheet || null,
      stackDepth: Array.isArray(st.stack) ? st.stack.length : 0
    };
  }
  function persistBackStats() {
    try {
      win.localStorage.setItem(BACK_STATS_KEY, JSON.stringify({
        received: backStats.received,
        handledInApp: backStats.handledInApp,
        exitRequested: backStats.exitRequested,
        reattaches: backStats.reattaches,
        lastAction: backStats.lastAction,
        lastAt: backStats.lastAt,
        updatedAt: Date.now(),
        actions: backStats.actions.slice(-20)
      }));
    } catch (_) {}
  }
  function loadBackStatsSnapshot() {
    try {
      var raw = win.localStorage.getItem(BACK_STATS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }
  function recordBackAction(action, source) {
    backStats.lastAction = action;
    backStats.lastAt = Date.now();
    backStats.actions.push({ action: action, source: source || 'backButton', at: backStats.lastAt });
    if (backStats.actions.length > 30) backStats.actions.shift();
    persistBackStats();
  }
  function exitAppViaPlugin(reason, source) {
    backStats.exitRequested++;
    recordBackAction('exit:' + reason, source);
    var app = getAppPlugin();
    if (app && typeof app.exitApp === 'function') {
      try {
        var ret = app.exitApp();
        if (ret && typeof ret.then === 'function') {
          ret.catch(function (err) { backStats.exitError = String((err && (err.message || err)) || err); });
        }
      } catch (err2) {
        backStats.exitError = String((err2 && (err2.message || err2)) || err2);
      }
    } else {
      backStats.exitError = 'App plugin unavailable';
    }
    return backStats.lastAction;
  }
  function handleBackPress(source) {
    backStats.received++;
    var before = snapshotPkUi();
    var handled = false;
    var errMsg = null;
    try {
      if (typeof win.__pkBack === 'function') {
        handled = win.__pkBack() === true;
      }
    } catch (err) {
      handled = false;
      errMsg = String((err && (err.message || err)) || err);
      backStats.lastError = errMsg;
    }
    var after = snapshotPkUi();
    if (!handled) {
      var reason;
      if (errMsg) reason = 'not-ready:error';
      else if (!before.available || typeof win.__pkBack !== 'function') reason = 'not-ready';
      else reason = 'root:' + before.screen;
      return exitAppViaPlugin(reason, source || 'backButton');
    }
    backStats.handledInApp++;
    var action;
    if (before.sheet && !after.sheet) action = 'close-sheet:' + before.sheet;
    else if (before.sheet && after.sheet && before.sheet !== after.sheet) action = 'sheet:' + before.sheet + '->' + after.sheet;
    else if (before.sheet) action = 'sheet-stays:' + before.sheet;
    else action = 'back:' + before.screen + '->' + after.screen;
    recordBackAction(action, source || 'backButton');
    return action;
  }
  function reportBackHandlerReady(attempt) {
    var P = getPlatformPlugin();
    if (!P || typeof P.setBackHandlerReady !== 'function') {
      if (attempt < 5) setTimeout(function () { reportBackHandlerReady(attempt + 1); }, 300);
      return;
    }
    var pr;
    try { pr = P.setBackHandlerReady({ ready: true }); } catch (err) { pr = null; }
    Promise.resolve(pr).then(function (res) {
      if (res && res.ok === true && res.fallbackEnabled === false) {
        if (res.appBackListenerPresent === false) {
          // addListener 原生注册先于 onPageStarted → bridge.reset() 清空了 App 原生监听：
          // 此时原生侧已无旧监听，直接重挂（不会重复触发）；随后再次上报 ready。
          if (backReattachCount < 5) {
            backReattachCount++;
            setTimeout(function () { attachBackListener('after-reset-' + attempt); }, 30);
          } else {
            // 兜底：重挂次数耗尽时重新启用原生兜底，保证返回键绝不无响应
            try {
              var fb = P.setBackHandlerReady({ ready: false });
              if (fb && typeof fb.catch === 'function') fb.catch(function () {});
            } catch (_) {}
            backStats.nativeFallbackEnabled = true;
            backStats.handlerReadyReported = false;
          }
          return;
        }
        backStats.handlerReadyReported = true;
        backStats.nativeFallbackEnabled = false;
        return;
      }
      if (attempt < 8) setTimeout(function () { reportBackHandlerReady(attempt + 1); }, 250);
    }, function () {
      if (attempt < 8) setTimeout(function () { reportBackHandlerReady(attempt + 1); }, 250);
    });
  }
  function attachBackListener(reason) {
    var app = getAppPlugin();
    if (!app || typeof app.addListener !== 'function') return;
    var attached = false;
    function onAttached() {
      if (attached) return;
      attached = true;
      backStats.listenerAttached = true;
      if (reason && reason !== 'init') backStats.reattaches++;
      reportBackHandlerReady(0);
    }
    try {
      var handle = app.addListener('backButton', function () {
        try { handleBackPress('app-backButton'); } catch (err) {
          backStats.lastError = String((err && (err.message || err)) || err);
        }
      });
      if (handle && typeof handle.then === 'function') {
        handle.then(onAttached, function (err) {
          backStats.listenerError = String((err && (err.message || err)) || err);
        });
      } else {
        onAttached();
      }
    } catch (err) {
      backStats.listenerError = String((err && (err.message || err)) || err);
    }
  }
  function verifyBackHandler(delay) {
    var P = getPlatformPlugin();
    if (!P || typeof P.getBackHandlerState !== 'function') return;
    var pr;
    try { pr = P.getBackHandlerState({}); } catch (_) { return; }
    Promise.resolve(pr).then(function (st) {
      if (!st || st.ok !== true) return;
      var listenerOk = st.appBackListenerPresent !== false;
      if (st.jsBackReady === true && st.fallbackEnabled === false && listenerOk) return;
      if (backReattachCount < 5) {
        backReattachCount++;
        if (listenerOk) {
          // 原生监听仍在，仅就绪标记/兜底被重置：重新上报 ready 即可
          reportBackHandlerReady(0);
        } else {
          // 原生 App backButton 监听已被 bridge.reset() 清空：重挂监听并重新上报就绪
          attachBackListener('reattach-' + delay);
        }
      } else {
        // 兜底：重挂次数耗尽时重新启用原生兜底，保证返回键绝不无响应
        try {
          var fb2 = P.setBackHandlerReady({ ready: false });
          if (fb2 && typeof fb2.catch === 'function') fb2.catch(function () {});
        } catch (_) {}
      }
    }, function () {});
  }
  function scheduleBackHandlerVerify() {
    var delays = [900, 2600, 6100];
    for (var i = 0; i < delays.length; i++) {
      (function (d) {
        backVerifyTimers.push(setTimeout(function () { verifyBackHandler(d); }, d));
      })(delays[i]);
    }
  }
  function registerBackHandler() {
    var app = getAppPlugin();
    backStats.appPluginAvailable = !!app;
    if (!app || typeof app.addListener !== 'function') {
      // 没有 @capacitor/app：不标记 ready，MainActivity 原生兜底保持启用（返回键直接 finish 一次）
      return;
    }
    attachBackListener('init');
    scheduleBackHandlerVerify();
  }

  // ---- edge-to-edge 安全区 ----
  function resolveSafeAreaWaiters() {
    if (insetsReadyResolve) {
      var fn = insetsReadyResolve;
      insetsReadyResolve = null;
      try { fn(cloneJson(safeArea)); } catch (_) {}
    }
  }
  function applySafeAreaInsets(info) {
    var root = win.document && win.document.documentElement;
    if (!root) return null;
    var density = Number(info && info.density) || Number(win.devicePixelRatio) || 1;
    if (!(density > 0)) density = 1;
    var insets = (info && info.insets) || {};
    var sdkInt = Number(info && info.sdkInt) || 0;
    var wv = (info && info.webView) || {};
    var geomKnown = typeof wv.overlapsTopInset === 'boolean' && typeof wv.overlapsBottomInset === 'boolean';
    var topPx = Number(insets.top) || 0;
    var bottomPx = Number(insets.bottom) || 0;
    var overlapsTop = false;
    var overlapsBottom = false;
    if (insets.available === true) {
      if (geomKnown) {
        overlapsTop = wv.overlapsTopInset === true;
        overlapsBottom = wv.overlapsBottomInset === true;
      } else if (sdkInt >= 35) {
        // 取不到 WebView 几何时的退化启发式：Android 15+ targetSdk 35+ 强制 edge-to-edge
        overlapsTop = topPx > 0;
        overlapsBottom = bottomPx > 0;
      }
    }
    var applyTop = overlapsTop && topPx > 0;
    var applyBottom = overlapsBottom && bottomPx > 0;
    var topCss = applyTop ? round2(topPx / density) : 0;
    var bottomCss = applyBottom ? round2(bottomPx / density) : 0;
    try {
      root.style.setProperty('--pk-inset-top', topCss + 'px');
      root.style.setProperty('--pk-inset-bottom', bottomCss + 'px');
      // P1-10: the upstream mobile shell (src/styles/mobile.css) reads --safe-top/right/bottom/left
      // (falling back to env(safe-area-inset-*), which is always 0 on Android WebView). Expose the
      // native geometry under those names so topbar/bottom-nav/sheets pad correctly on edge-to-edge devices.
      root.style.setProperty('--safe-top', topCss + 'px');
      root.style.setProperty('--safe-right', '0px');
      root.style.setProperty('--safe-bottom', bottomCss + 'px');
      root.style.setProperty('--safe-left', '0px');
      root.classList.toggle('pk-e2e-top', applyTop);
      root.classList.toggle('pk-e2e-bottom', applyBottom);
      root.classList.toggle('pk-edge-to-edge', applyTop || applyBottom);
    } catch (_) {}
    safeArea.ready = true;
    safeArea.skipped = null;
    safeArea.error = null;
    safeArea.edgeToEdgeActive = !!(applyTop || applyBottom);
    safeArea.appliedTop = applyTop;
    safeArea.appliedBottom = applyBottom;
    safeArea.insetTopCssPx = topCss;
    safeArea.insetBottomCssPx = bottomCss;
    safeArea.raw = {
      sdkInt: sdkInt,
      density: density,
      insets: cloneJson(insets),
      webView: cloneJson(wv),
      nativeEdgeToEdgeActive: info && info.edgeToEdgeActive === true,
      geometryKnown: geomKnown
    };
    safeArea.appliedAt = Date.now();
    resolveSafeAreaWaiters();
    return cloneJson(safeArea);
  }
  function skipSafeArea(reason) {
    safeArea.ready = true;
    safeArea.skipped = reason;
    resolveSafeAreaWaiters();
    return cloneJson(safeArea);
  }
  function initSafeArea() {
    if (!isNativeShell()) return Promise.resolve(skipSafeArea('non-native'));
    var P = getPlatformPlugin();
    if (!P || typeof P.getDeviceInfo !== 'function') {
      return Promise.resolve(skipSafeArea('platform-plugin-unavailable'));
    }
    if (safeAreaPromise) return safeAreaPromise;
    var call;
    try { call = P.getDeviceInfo({}); } catch (err) { call = Promise.reject(err); }
    safeAreaPromise = Promise.resolve(call).then(function (info) {
      return applySafeAreaInsets(info);
    }, function (err) {
      safeArea.ready = true;
      safeArea.error = String((err && (err.message || err)) || err);
      resolveSafeAreaWaiters();
      return cloneJson(safeArea);
    });
    return safeAreaPromise;
  }

  // ---- 通知权限 + 前台服务助手 ----
  function callPlatform(methodName, args) {
    return new Promise(function (resolve, reject) {
      var P = getPlatformPlugin();
      if (!P || typeof P[methodName] !== 'function') {
        reject(makeError('PLATFORM_UNAVAILABLE', 'PagekinPlatform 插件不可用（非 Android 原生环境）'));
        return;
      }
      try {
        resolve(P[methodName].apply(P, args || []));
      } catch (err) {
        reject(err);
      }
    });
  }
  function openNotificationSettingsBridge() {
    var P = getPlatformPlugin();
    if (!P || typeof P.openNotificationSettings !== 'function') {
      return Promise.resolve({ opened: false, reason: 'PLATFORM_UNAVAILABLE' });
    }
    var call;
    try { call = P.openNotificationSettings({}); } catch (err) {
      return Promise.resolve({ opened: false, reason: String((err && (err.message || err)) || 'OPEN_NOTIFICATION_SETTINGS_FAILED') });
    }
    return Promise.resolve(call).then(function (res) {
      if (res && typeof res === 'object') return res;
      return { opened: true };
    }, function (err) {
      var out = { opened: false, reason: String((err && (err.message || err)) || 'OPEN_NOTIFICATION_SETTINGS_FAILED') };
      if (err && typeof err.code === 'string' && err.code) out.code = err.code;
      return out;
    });
  }
  // ---------------------------------------------------------------------------
  // 状态栏与页面底色融合：浅色纸面 → 深色图标；深色主题 → 浅色图标；底色取页面顶部实际可见背景（elementFromPoint 向上回溯）
  // ---------------------------------------------------------------------------
  var systemBarsLastKey = '';
  var systemBarsScheduled = false;
  function resolveTopSurfaceColor(theme) {
    var color = '';
    try {
      var el = document.elementFromPoint(Math.round((window.innerWidth || 0) / 2), 2);
      while (el && el !== document.documentElement) {
        var bg = getComputedStyle(el).backgroundColor;
        if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') { color = bg; break; }
        el = el.parentElement;
      }
    } catch (_) {}
    if (!color) {
      try {
        var htmlBg = getComputedStyle(document.documentElement).backgroundColor;
        if (htmlBg && htmlBg !== 'transparent' && htmlBg !== 'rgba(0, 0, 0, 0)') color = htmlBg;
      } catch (_) {}
    }
    if (!color) color = theme === 'dark' ? 'rgb(17, 17, 19)' : 'rgb(247, 246, 242)';
    return color;
  }
  function resolveSystemBarsTheme() {
    var root = document.querySelector('.paper-ink');
    var theme = root && root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    return { theme: theme, color: resolveTopSurfaceColor(theme), lightIcons: theme !== 'dark' };
  }
  function syncSystemBarsTheme(force) {
    if (!isNativeShell()) return null;
    var P = getPlatformPlugin();
    if (!P || typeof P.setSystemBarsTheme !== 'function') return null;
    var s = resolveSystemBarsTheme();
    var key = s.theme + '|' + s.color;
    if (!force && key === systemBarsLastKey) return s;
    systemBarsLastKey = key;
    try {
      var call = P.setSystemBarsTheme({ statusBarColor: s.color, statusBarLightIcons: s.lightIcons });
      if (call && typeof call.then === 'function') call.catch(function () {});
    } catch (_) {}
    return s;
  }
  function scheduleSystemBarsTheme() {
    if (systemBarsScheduled) return;
    systemBarsScheduled = true;
    setTimeout(function () {
      systemBarsScheduled = false;
      try { syncSystemBarsTheme(false); } catch (_) {}
    }, 160);
  }
  function startSystemBarsThemeWatch() {
    var run = function () { try { syncSystemBarsTheme(true); } catch (_) {} };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
    else run();
    setTimeout(run, 500);
    setTimeout(run, 1500);
    setTimeout(run, 3000);
    try {
      new MutationObserver(function () { scheduleSystemBarsTheme(); }).observe(document.documentElement, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ['data-theme', 'class', 'style', 'data-mobile', 'data-mode']
      });
    } catch (_) {}
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { systemBarsLastKey = ''; run(); }
    });
    window.addEventListener('pageshow', function () { systemBarsLastKey = ''; run(); });
  }
  var platformApi = {
    version: '0.1.0',
    // 手动强制重新同步状态栏配色（通常由内部观察器自动完成）
    syncSystemBarsTheme: function () { systemBarsLastKey = ''; return syncSystemBarsTheme(true); },
    setSystemBarsTheme: function (options) {
      var P = getPlatformPlugin();
      if (!P || typeof P.setSystemBarsTheme !== 'function') return Promise.resolve({ ok: false, reason: 'PLATFORM_UNAVAILABLE' });
      var opts = options && typeof options === 'object' ? options : {};
      return Promise.resolve(P.setSystemBarsTheme(opts)).catch(function (err) {
        return { ok: false, reason: String((err && (err.message || err)) || 'SET_SYSTEM_BARS_FAILED') };
      });
    },
    insetsReady: insetsReadyPromise,
    isNativeShell: isNativeShell,
    getSafeAreaInfo: function () { return cloneJson(safeArea); },
    applySafeAreaInsets: function (info) {
      if (info && typeof info === 'object') return Promise.resolve(applySafeAreaInsets(info));
      return initSafeArea();
    },
    getDeviceInfo: function () { return callPlatform('getDeviceInfo', [{}]); },
    ensureNotificationPermission: function () { return callPlatform('ensureNotificationPermission', [{}]); },
    getNotificationStatus: function () { return callPlatform('getNotificationStatus', [{}]); },
    // H-02：打开系统通知设置页（原生不可用返回 {opened:false, reason}；openAppSettings 为 D3-4m 探测候选名别名）
    openNotificationSettings: openNotificationSettingsBridge,
    openAppSettings: openNotificationSettingsBridge,
    // 起前台服务前先确保通知权限：Android 9 直接 granted（无弹窗）；Android 13+ 未授权先弹系统授权框，拒绝则不启动并返回 needsPermission
    startForegroundTask: function (options) {
      return platformApi.ensureNotificationPermission().then(function (perm) {
        if (!perm || perm.granted !== true) {
          return { started: false, needsPermission: true, permissionGranted: false, permission: perm || null, reason: '通知权限未授予，未启动前台服务' };
        }
        return callPlatform('startForegroundTask', [options || {}]).then(function (res) {
          if (res && typeof res === 'object' && res.needsPermission === undefined) res.needsPermission = false;
          return res;
        });
      });
    },
    getBackStats: function () { return cloneJson(backStats) || {}; },
    getPersistedBackStats: function () { return loadBackStatsSnapshot(); },
    getBackUi: function () { return snapshotPkUi(); },
    _handleBackPress: handleBackPress
  };
  win.__pkPlatform = platformApi;
  startSystemBarsThemeWatch();

  // ---------------------------------------------------------------------------
  // P2-11 真实 SAF 桥：Node 宿主 host:saf-request → Capacitor PagekinPlatform → saf:response
  //   宿主侧电子垫片的 dialog 钩子（pickFiles/pickDirectory/saveFile）与导出目录回写（writeTreeFile/
  //   createTreeDirectory）经 ipc:event(host:saf-request) 下发到这里；本垫片调用原生 SAF 插件，
  //   再用原始 Nodejs.send({eventName:'saf:response', args:[...]}) 把结果/错误/取消送回宿主。
  //   - 不占用 aiNovelAPI.invoke 的 pending id / 通道目录：请求可与其他 invoke 并发，响应不排队。
  //   - 取消：{ok:true, result:{canceled:true,...}}；原生异常：{ok:false, error:{code,message}}（宿主抛明确错误）。
  //   - 宿主侧有超时（默认 picker 180s / 回写 30s），页面重载或 WebView 不可达时由宿主超时并记诊断。
  // ---------------------------------------------------------------------------
  var SAF_ACTIONS = ['pickFiles', 'pickDirectory', 'saveFile', 'writeTreeFile', 'createTreeDirectory', 'writeUriFile', 'getSafState'];
  var safStats = {
    requests: 0,
    ok: 0,
    canceled: 0,
    errors: 0,
    responsesSent: 0,
    responseSendFailures: 0,
    invalidRequests: 0,
    lastAction: null,
    lastAt: 0,
    lastError: null
  };
  function safSendResponse(payload) {
    if (!active || !nodejs) {
      safStats.responseSendFailures++;
      return false;
    }
    try {
      var p = cloneJson(payload);
      if (!p) p = payload;
      var ret = nodejs.send({ eventName: 'saf:response', args: [p] });
      if (ret && typeof ret.then === 'function') {
        ret.then(function () {
          safStats.responsesSent++;
        }, function (err) {
          safStats.responseSendFailures++;
          safStats.lastError = String((err && (err.message || err)) || err);
        });
      } else {
        safStats.responsesSent++;
      }
      return true;
    } catch (err) {
      safStats.responseSendFailures++;
      safStats.lastError = String((err && (err.message || err)) || err);
      return false;
    }
  }
  function handleSafRequest(req) {
    if (!req || typeof req !== 'object' || typeof req.requestId !== 'string' || !req.requestId) {
      safStats.invalidRequests++;
      return;
    }
    var requestId = req.requestId;
    var action = typeof req.action === 'string' ? req.action : '';
    var params = (req.params && typeof req.params === 'object') ? req.params : {};
    safStats.requests++;
    safStats.lastAction = action || null;
    safStats.lastAt = Date.now();
    if (SAF_ACTIONS.indexOf(action) === -1) {
      safStats.errors++;
      safStats.lastError = 'invalid_action:' + action;
      safSendResponse({ requestId: requestId, ok: false, error: { code: 'SAF_ACTION_INVALID', message: '未知 SAF 动作: ' + action } });
      return;
    }
    var P = getPlatformPlugin();
    if (!P || typeof P[action] !== 'function') {
      safStats.errors++;
      safStats.lastError = 'platform_unavailable:' + action;
      safSendResponse({ requestId: requestId, ok: false, error: { code: 'PLATFORM_UNAVAILABLE', message: 'PagekinPlatform.' + action + ' 不可用' } });
      return;
    }
    var call;
    try {
      call = P[action](params);
    } catch (err) {
      safStats.errors++;
      safStats.lastError = String((err && (err.message || err)) || err);
      safSendResponse({ requestId: requestId, ok: false, error: { code: (err && err.code) || 'SAF_NATIVE_ERROR', message: safStats.lastError } });
      return;
    }
    Promise.resolve(call).then(function (res) {
      var r = cloneJson(res);
      if (!r || typeof r !== 'object') r = { value: r === undefined ? null : r };
      if (r.canceled === true) safStats.canceled++; else safStats.ok++;
      safSendResponse({ requestId: requestId, ok: true, result: r });
    }, function (err) {
      safStats.errors++;
      safStats.lastError = String((err && (err.message || err)) || err);
      safSendResponse({
        requestId: requestId,
        ok: false,
        error: {
          code: (err && typeof err.code === 'string' && err.code) ? err.code : 'SAF_NATIVE_ERROR',
          message: safStats.lastError
        }
      });
    });
  }
  api.on('host:saf-request', handleSafRequest);
  platformApi.saf = {
    stats: function () { return cloneJson(safStats) || {}; },
    actions: SAF_ACTIONS.slice()
  };

  // ---------------------------------------------------------------------------
  // P2-12 更新桥：Node 宿主 host:update-request → Capacitor PagekinPlatform 原生更新 → update:response
  //   - 仅转发白名单动作（get-state/check/download/install/open-release），参数为结构化对象。
  //   - open-release 用 window.open 打开 GitHub Release 页面（Capacitor 交系统浏览器）。
  // ---------------------------------------------------------------------------
  var UPDATE_ACTIONS = ['get-state', 'check', 'download', 'install', 'open-release'];
  var updateBridgeStats = {
    requests: 0, ok: 0, errors: 0, responsesSent: 0, responseSendFailures: 0,
    invalidRequests: 0, lastAction: null, lastAt: 0, lastError: null
  };
  function updateSendResponse(payload) {
    if (!active || !nodejs) { updateBridgeStats.responseSendFailures++; return false; }
    try {
      var p = cloneJson(payload) || payload;
      var ret = nodejs.send({ eventName: 'update:response', args: [p] });
      if (ret && typeof ret.then === 'function') {
        ret.then(function () { updateBridgeStats.responsesSent++; }, function (err) {
          updateBridgeStats.responseSendFailures++;
          updateBridgeStats.lastError = String((err && (err.message || err)) || err);
        });
      } else updateBridgeStats.responsesSent++;
      return true;
    } catch (err) {
      updateBridgeStats.responseSendFailures++;
      updateBridgeStats.lastError = String((err && (err.message || err)) || err);
      return false;
    }
  }
  function handleUpdateRequest(req) {
    if (!req || typeof req !== 'object' || typeof req.requestId !== 'string' || !req.requestId) {
      updateBridgeStats.invalidRequests++;
      return;
    }
    var requestId = req.requestId;
    var action = typeof req.action === 'string' ? req.action : '';
    var params = (req.params && typeof req.params === 'object') ? req.params : {};
    updateBridgeStats.requests++;
    updateBridgeStats.lastAction = action || null;
    updateBridgeStats.lastAt = Date.now();
    if (UPDATE_ACTIONS.indexOf(action) === -1) {
      updateBridgeStats.errors++;
      updateBridgeStats.lastError = 'invalid_action:' + action;
      updateSendResponse({ requestId: requestId, ok: false, error: { code: 'UPDATE_ACTION_INVALID', message: '未知更新动作: ' + action } });
      return;
    }
    if (action === 'open-release') {
      var url = typeof params.url === 'string' ? params.url : '';
      if (!/^https:\/\/github\.com\//i.test(url)) {
        updateBridgeStats.errors++;
        updateSendResponse({ requestId: requestId, ok: false, error: { code: 'URL_NOT_ALLOWED', message: '仅允许 https://github.com 发布页' } });
        return;
      }
      try {
        var opened = win.open(url, '_blank', 'noopener');
        updateBridgeStats.ok++;
        updateSendResponse({ requestId: requestId, ok: true, result: { opened: true, url: url, windowRef: !!opened } });
      } catch (err) {
        updateBridgeStats.errors++;
        updateSendResponse({ requestId: requestId, ok: false, error: { code: 'OPEN_RELEASE_FAILED', message: String((err && err.message) || err) } });
      }
      return;
    }
    var P = getPlatformPlugin();
    var method = action === 'get-state' ? 'getUpdateState'
      : action === 'check' ? 'checkForUpdate'
        : action === 'download' ? 'downloadAndInstallUpdate'
          : 'installDownloadedUpdate';
    if (!P || typeof P[method] !== 'function') {
      updateBridgeStats.errors++;
      updateBridgeStats.lastError = 'platform_unavailable:' + method;
      updateSendResponse({ requestId: requestId, ok: false, error: { code: 'PLATFORM_UNAVAILABLE', message: 'PagekinPlatform.' + method + ' 不可用' } });
      return;
    }
    var call;
    try { call = P[method](params); } catch (err) {
      updateBridgeStats.errors++;
      updateBridgeStats.lastError = String((err && (err.message || err)) || err);
      updateSendResponse({ requestId: requestId, ok: false, error: { code: (err && err.code) || 'UPDATE_NATIVE_ERROR', message: updateBridgeStats.lastError } });
      return;
    }
    Promise.resolve(call).then(function (res) {
      var r = cloneJson(res);
      if (!r || typeof r !== 'object') r = { value: r === undefined ? null : r };
      updateBridgeStats.ok++;
      updateSendResponse({ requestId: requestId, ok: true, result: r });
    }, function (err) {
      updateBridgeStats.errors++;
      updateBridgeStats.lastError = String((err && (err.message || err)) || err);
      updateSendResponse({ requestId: requestId, ok: false, error: { code: (err && typeof err.code === 'string' && err.code) ? err.code : 'UPDATE_NATIVE_ERROR', message: updateBridgeStats.lastError } });
    });
  }
  api.on('host:update-request', handleUpdateRequest);
  platformApi.update = {
    stats: function () { return cloneJson(updateBridgeStats) || {}; },
    actions: UPDATE_ACTIONS.slice()
  };
  var updateHelloSent = false;
  function sendUpdateHello() {
    if (updateHelloSent || !active || !nodejs) return;
    updateHelloSent = true;
    try {
      var boot = secureBoot.bootConfig || {};
      nodejs.send({ eventName: 'update:hello', args: [{ available: true, channel: boot.channel || null, debug: boot.debug === true }] });
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // P2-13 F-02：舞台通知桥
  //   Node 宿主 host:notify-request → Capacitor PagekinPlatform.showStageNotification / cancelStageNotification /
  //   getNotificationStatus → 原始 Nodejs.send({eventName:'notify:response'}) 送回宿主（不占 invoke pending id）。
  //   原生通知点击/动作（MainActivity onCreate/onNewIntent + TaskActionReceiver）→ NotificationActionStore：
  //     - 进程内事件：PagekinPlatform.addListener('notificationAction', ...) → handleNativeNotificationAction
  //     - 冷启/兜底：轮询 consumePendingNotificationAction() 排空 SharedPreferences 收件箱
  //     - 分发：aiNovelAPI.on('notification:action', cb) + window CustomEvent('pagekin:notification-action')
  //     - 同时用原始 Nodejs.send({eventName:'notify:action'}) 送回宿主记入 diagnostics / 供宿主取消 run
  // ---------------------------------------------------------------------------
  function notifySendResponse(payload) {
    if (!active || !nodejs) {
      notifyBridgeStats.responseSendFailures++;
      return false;
    }
    try {
      var p = cloneJson(payload) || payload;
      var ret = nodejs.send({ eventName: 'notify:response', args: [p] });
      if (ret && typeof ret.then === 'function') {
        ret.then(function () { notifyBridgeStats.responsesSent++; }, function (err) {
          notifyBridgeStats.responseSendFailures++;
          notifyBridgeStats.lastError = String((err && (err.message || err)) || err);
        });
      } else {
        notifyBridgeStats.responsesSent++;
      }
      return true;
    } catch (err) {
      notifyBridgeStats.responseSendFailures++;
      notifyBridgeStats.lastError = String((err && (err.message || err)) || err);
      return false;
    }
  }

  function handleNotifyRequest(req) {
    if (!req || typeof req !== 'object' || typeof req.requestId !== 'string' || !req.requestId) {
      notifyBridgeStats.invalidRequests++;
      return;
    }
    var requestId = req.requestId;
    var action = typeof req.action === 'string' ? req.action : '';
    var params = (req.params && typeof req.params === 'object') ? req.params : {};
    notifyBridgeStats.requests++;
    notifyBridgeStats.lastAction = action || null;
    notifyBridgeStats.lastAt = Date.now();
    if (NOTIFY_ACTIONS.indexOf(action) === -1) {
      notifyBridgeStats.errors++;
      notifyBridgeStats.lastError = 'invalid_action:' + action;
      notifySendResponse({ requestId: requestId, ok: false, error: { code: 'NOTIFY_ACTION_INVALID', message: '未知通知动作: ' + action } });
      return;
    }
    var P = getPlatformPlugin();
    var method = action === 'show' ? 'showStageNotification'
      : action === 'cancel' ? 'cancelStageNotification'
        : 'getNotificationStatus';
    if (!P || typeof P[method] !== 'function') {
      notifyBridgeStats.errors++;
      notifyBridgeStats.lastError = 'platform_unavailable:' + method;
      notifySendResponse({ requestId: requestId, ok: false, error: { code: 'PLATFORM_UNAVAILABLE', message: 'PagekinPlatform.' + method + ' 不可用' } });
      return;
    }
    var call;
    try { call = P[method](params); } catch (err) {
      notifyBridgeStats.errors++;
      notifyBridgeStats.lastError = String((err && (err.message || err)) || err);
      notifySendResponse({ requestId: requestId, ok: false, error: { code: (err && err.code) || 'NOTIFY_NATIVE_ERROR', message: notifyBridgeStats.lastError } });
      return;
    }
    Promise.resolve(call).then(function (res) {
      var r = cloneJson(res);
      if (!r || typeof r !== 'object') r = { value: r === undefined ? null : r };
      notifyBridgeStats.ok++;
      notifySendResponse({ requestId: requestId, ok: true, result: r });
    }, function (err) {
      notifyBridgeStats.errors++;
      notifyBridgeStats.lastError = String((err && (err.message || err)) || err);
      notifySendResponse({ requestId: requestId, ok: false, error: { code: (err && typeof err.code === 'string' && err.code) ? err.code : 'NOTIFY_NATIVE_ERROR', message: notifyBridgeStats.lastError } });
    });
  }
  api.on('host:notify-request', handleNotifyRequest);

  // ---------------------------------------------------------------------------
  // 外部链接桥：Node 宿主 host:open-external-request → Capacitor PagekinPlatform.openExternalUrl
  //   （系统浏览器 Intent.ACTION_VIEW，仅 http/https；不在应用内 WebView 加载）→
  //   原始 Nodejs.send({eventName:'open-external:response'}) 送回宿主。
  //   宿主 shell.openExternal 等待真实打开结果：失败时上游 StarPromptStrip/问卷等保留并显示错误，不再“点了没反应还消失”。
  // ---------------------------------------------------------------------------
  var externalBridgeStats = {
    requests: 0,
    ok: 0,
    errors: 0,
    responsesSent: 0,
    responseSendFailures: 0,
    invalidRequests: 0,
    lastUrl: null,
    lastAt: 0,
    lastError: null
  };
  function externalSendResponse(payload) {
    if (!active || !nodejs) {
      externalBridgeStats.responseSendFailures++;
      return false;
    }
    try {
      var p = cloneJson(payload) || payload;
      var ret = nodejs.send({ eventName: 'open-external:response', args: [p] });
      if (ret && typeof ret.then === 'function') {
        ret.then(function () { externalBridgeStats.responsesSent++; }, function (err) {
          externalBridgeStats.responseSendFailures++;
          externalBridgeStats.lastError = String((err && (err.message || err)) || err);
        });
      } else {
        externalBridgeStats.responsesSent++;
      }
      return true;
    } catch (err) {
      externalBridgeStats.responseSendFailures++;
      externalBridgeStats.lastError = String((err && (err.message || err)) || err);
      return false;
    }
  }
  function handleOpenExternalRequest(req) {
    if (!req || typeof req !== 'object' || typeof req.requestId !== 'string' || !req.requestId) {
      externalBridgeStats.invalidRequests++;
      return;
    }
    var requestId = req.requestId;
    var url = typeof req.url === 'string' ? req.url.trim() : '';
    externalBridgeStats.requests++;
    externalBridgeStats.lastUrl = url || null;
    externalBridgeStats.lastAt = Date.now();
    if (!url) {
      externalBridgeStats.errors++;
      externalBridgeStats.lastError = 'empty_url';
      externalSendResponse({ requestId: requestId, ok: false, error: { code: 'OPEN_EXTERNAL_URL_INVALID', message: 'URL 为空' } });
      return;
    }
    var P = getPlatformPlugin();
    if (!P || typeof P.openExternalUrl !== 'function') {
      externalBridgeStats.errors++;
      externalBridgeStats.lastError = 'platform_unavailable:openExternalUrl';
      externalSendResponse({ requestId: requestId, ok: false, error: { code: 'PLATFORM_UNAVAILABLE', message: 'PagekinPlatform.openExternalUrl 不可用' } });
      return;
    }
    var call;
    try {
      call = P.openExternalUrl({ url: url });
    } catch (err) {
      externalBridgeStats.errors++;
      externalBridgeStats.lastError = String((err && (err.message || err)) || err);
      externalSendResponse({ requestId: requestId, ok: false, error: { code: (err && typeof err.code === 'string' && err.code) ? err.code : 'OPEN_EXTERNAL_URL_FAILED', message: externalBridgeStats.lastError } });
      return;
    }
    Promise.resolve(call).then(function (res) {
      var r = cloneJson(res);
      if (!r || typeof r !== 'object') r = { opened: true };
      externalBridgeStats.ok++;
      externalSendResponse({ requestId: requestId, ok: true, result: r });
    }, function (err) {
      externalBridgeStats.errors++;
      externalBridgeStats.lastError = String((err && (err.message || err)) || err);
      externalSendResponse({ requestId: requestId, ok: false, error: { code: (err && typeof err.code === 'string' && err.code) ? err.code : 'OPEN_EXTERNAL_URL_FAILED', message: externalBridgeStats.lastError } });
    });
  }
  api.on('host:open-external-request', handleOpenExternalRequest);
  platformApi.openExternal = function (url) {
    var P = getPlatformPlugin();
    if (!P || typeof P.openExternalUrl !== 'function') return Promise.resolve({ opened: false, reason: 'PLATFORM_UNAVAILABLE' });
    return Promise.resolve(P.openExternalUrl({ url: String(url || '').trim() })).catch(function (err) {
      return { opened: false, reason: String((err && (err.message || err)) || 'OPEN_EXTERNAL_URL_FAILED') };
    });
  };
  platformApi.externalLinks = { stats: function () { return cloneJson(externalBridgeStats) || {}; } };

  function notificationDeliveryId(action) {
    if (!action || typeof action !== 'object') return '';
    if (typeof action.deliveryId === 'string' && action.deliveryId) return action.deliveryId;
    return String(action.notificationKey || '') + ':' + String(action.action || 'click') + ':' + String(action.notificationId === undefined || action.notificationId === null ? '' : action.notificationId);
  }

  function sendNotificationActionToNode(action) {
    if (!active || !nodejs) return false;
    try {
      var ret = nodejs.send({ eventName: 'notify:action', args: [action] });
      if (ret && typeof ret.then === 'function') {
        ret.then(function () { notificationActions.sentToNode++; }, function (err) {
          notificationActions.lastError = String((err && (err.message || err)) || err);
        });
      } else {
        notificationActions.sentToNode++;
      }
      return true;
    } catch (err) {
      notificationActions.lastError = String((err && (err.message || err)) || err);
      return false;
    }
  }

  function flushUnsentNotificationActionsToNode() {
    if (!nodeReady || !notificationActions.unsentToNode.length) return;
    var list = notificationActions.unsentToNode.splice(0, notificationActions.unsentToNode.length);
    for (var i = 0; i < list.length; i++) sendNotificationActionToNode(list[i]);
  }

  function handleNativeNotificationAction(raw, source) {
    var action = cloneJson(raw) || raw;
    if (!action || typeof action !== 'object') return null;
    if (typeof action.action !== 'string' || !action.action) action.action = 'click';
    action.receivedAt = Date.now();
    action.source = action.source || source || 'native';
    var id = notificationDeliveryId(action);
    if (id) {
      if (notificationActions.seenMap[id]) {
        notificationActions.duplicates++;
        return null;
      }
      notificationActions.seenMap[id] = true;
      notificationActions.seenIds.push(id);
      if (notificationActions.seenIds.length > 80) {
        var old = notificationActions.seenIds.shift();
        try { delete notificationActions.seenMap[old]; } catch (_) {}
      }
    }
    notificationActions.received++;
    notificationActions.lastAction = action;
    notificationActions.lastAt = action.receivedAt;
    notificationActions.pending.push(action);
    if (notificationActions.pending.length > 30) notificationActions.pending.shift();
    // 1) 送回 Node 宿主记入 diagnostics.notifyActions（宿主侧据此可取消对应 run）。
    //    握手前先排队，bridge:ready 后补发。
    if (nodeReady && active && nodejs) {
      sendNotificationActionToNode(action);
    } else {
      notificationActions.unsentToNode.push(action);
    }
    // 2) 分发给 WebView：aiNovelAPI.on('notification:action') 监听者 + DOM CustomEvent。
    try {
      dispatchEvent('notification:action', action);
      notificationActions.dispatched++;
    } catch (err) {
      notificationActions.lastError = String((err && (err.message || err)) || err);
    }
    try {
      if (typeof win.dispatchEvent === 'function' && typeof win.CustomEvent === 'function') {
        win.dispatchEvent(new win.CustomEvent('pagekin:notification-action', { detail: action }));
      }
    } catch (_) {}
    return action;
  }

  function attachNotificationActionListener() {
    var P = getPlatformPlugin();
    if (!P || typeof P.addListener !== 'function') return;
    try {
      var handle = P.addListener('notificationAction', function (ev) {
        try { handleNativeNotificationAction(ev, 'live'); } catch (_) {}
      });
      if (handle && typeof handle.then === 'function') {
        handle.then(function () { notificationActions.listenersAttached = true; }, function (err) {
          notificationActions.lastError = String((err && (err.message || err)) || err);
        });
      } else {
        notificationActions.listenersAttached = true;
      }
    } catch (err) {
      notificationActions.lastError = String((err && (err.message || err)) || err);
    }
  }

  function pollPendingNotificationActions(reason) {
    var P = getPlatformPlugin();
    if (!P || typeof P.consumePendingNotificationAction !== 'function') return Promise.resolve(0);
    if (notifyPollBusy) return Promise.resolve(0);
    notifyPollBusy = true;
    notificationActions.polls++;
    var call;
    try { call = P.consumePendingNotificationAction({}); } catch (err) {
      notifyPollBusy = false;
      notificationActions.lastPollError = String((err && (err.message || err)) || err);
      return Promise.resolve(0);
    }
    return Promise.resolve(call).then(function (res) {
      var list = res && Array.isArray(res.actions) ? res.actions : [];
      for (var i = 0; i < list.length; i++) {
        try { handleNativeNotificationAction(list[i], reason || 'poll'); } catch (_) {}
      }
      return list.length;
    }, function (err) {
      notificationActions.lastPollError = String((err && (err.message || err)) || err);
      return 0;
    }).then(function (n) {
      notifyPollBusy = false;
      return n;
    });
  }

  function initNotificationBridge() {
    if (!isNativeShell()) return;
    attachNotificationActionListener();
    pollPendingNotificationActions('init');
    try {
      notificationActions.pollTimer = setInterval(function () {
        try { pollPendingNotificationActions('interval'); } catch (_) {}
      }, 2500);
    } catch (_) {}
    try {
      win.document.addEventListener('visibilitychange', function () {
        if (!win.document.hidden) pollPendingNotificationActions('visible');
      });
    } catch (_) {}
  }

  platformApi.notifications = {
    stats: function () { return cloneJson(notifyBridgeStats) || {}; },
    actions: function () { return cloneJson(notificationActions) || {}; },
    consumePending: function () {
      var out = notificationActions.pending.slice();
      notificationActions.pending.length = 0;
      return cloneJson(out) || [];
    },
    poll: function () { return pollPendingNotificationActions('manual'); }
  };
  win.__pkNotifications = platformApi.notifications;

  var bridge = {
    version: VERSION,
    protocol: PROTOCOL,
    ready: readyPromise,
    api: api,
    isReady: function () { return nodeReady; },
    getNodeInfo: function () { return nodeInfo; },
    getStats: function () { return cloneJson(stats) || {}; },
    invoke: function (channel, args, options) {
      var arr;
      if (args === undefined) arr = [];
      else if (Array.isArray(args)) arr = args;
      else arr = [args];
      var t = options && options.timeoutMs !== undefined ? options.timeoutMs : undefined;
      return invokeInternal(t, channel, arr);
    },
    invokeWithTimeout: function (timeoutMs, channel) {
      return invokeInternal(timeoutMs, channel, Array.prototype.slice.call(arguments, 2));
    },
    setDefaultTimeout: function (ms) {
      defaultTimeoutMs = normalizeTimeoutMs(ms, defaultTimeoutMs);
      return defaultTimeoutMs;
    },
    setChannelTimeout: function (channel, ms) {
      if (typeof channel !== 'string' || !channel) throw new TypeError('channel 必须是非空字符串');
      if (ms === null || ms === undefined) {
        channelTimeouts.delete(channel);
        return resolveTimeout(channel);
      }
      var n = Number(ms);
      if (!isFinite(n) || n < 0) throw new RangeError('timeoutMs 必须是非负数（0 表示不超时）');
      channelTimeouts.set(channel, n);
      return n;
    },
    getChannelTimeout: function (channel) { return resolveTimeout(channel); },
    getBackStats: function () { return cloneJson(backStats) || {}; },
    getSafeAreaInfo: function () { return cloneJson(safeArea) || {}; },
    saf: {
      stats: function () { return cloneJson(safStats) || {}; },
      actions: SAF_ACTIONS.slice()
    },
    update: {
      stats: function () { return cloneJson(updateBridgeStats) || {}; },
      actions: UPDATE_ACTIONS.slice()
    },
    notifications: {
      stats: function () { return cloneJson(notifyBridgeStats) || {}; },
      actions: function () { return cloneJson(notificationActions) || {}; },
      consumePending: function () {
        var out = notificationActions.pending.slice();
        notificationActions.pending.length = 0;
        return cloneJson(out) || [];
      },
      poll: function () { return pollPendingNotificationActions('manual'); }
    },
    platform: platformApi,
    info: function () {
      var nav = null;
      try {
        if (win.performance && win.performance.getEntriesByType) {
          var entries = win.performance.getEntriesByType('navigation');
          if (entries && entries.length) {
            var e = entries[0];
            nav = {
              type: e.type || null,
              domContentLoadedEventEnd: Math.round(e.domContentLoadedEventEnd || 0),
              loadEventEnd: Math.round(e.loadEventEnd || 0),
              domInteractive: Math.round(e.domInteractive || 0)
            };
          }
        }
      } catch (_) {}
      return {
        version: VERSION,
        protocol: PROTOCOL,
        ready: nodeReady,
        readySettled: readySettled,
        node: nodeInfo,
        timings: cloneJson(timings),
        navigation: nav,
        stats: cloneJson(stats),
        pendingCount: pending.size,
        outboxLength: outbox.length,
        preReadyEventsLength: preReadyEvents.length,
        listeners: listenerSummary(),
        zoomLevel: zoomLevel,
        defaultTimeoutMs: defaultTimeoutMs,
        channelTimeouts: channelTimeoutsSnapshot(),
        nodejsAvailable: !!nodejs,
        secureBoot: cloneJson(secureBoot),
        notifications: {
          bridge: cloneJson(notifyBridgeStats),
          received: notificationActions.received,
          duplicates: notificationActions.duplicates,
          dispatched: notificationActions.dispatched,
          sentToNode: notificationActions.sentToNode,
          pending: notificationActions.pending.length,
          listenersAttached: notificationActions.listenersAttached
        }
      };
    }
  };
  win.__pkBridge = bridge;

  // P2-11: dialogs answered by the system DocumentsUI can stay open far longer than the 30s default IPC timeout.
  // Prefix entries: `dialog:select-*` covers select-folder/knowledge-files/novel-files/export-directory/...
  try {
    channelTimeouts.set('dialog:select-*', 10 * 60 * 1000);
    channelTimeouts.set('character-avatar:choose', 10 * 60 * 1000);
    channelTimeouts.set('skills:pick-local', 10 * 60 * 1000);
    // P2-12: native update download/install can take minutes (large APK + system installer);
    // archive/cloud backup/restore operations also run long on device.
    channelTimeouts.set('update:download', 10 * 60 * 1000);
    channelTimeouts.set('update:quit-and-install', 10 * 60 * 1000);
    channelTimeouts.set('update:check', 60000);
    channelTimeouts.set('project:archive-export', 10 * 60 * 1000);
    channelTimeouts.set('project:archive-restore', 10 * 60 * 1000);
    channelTimeouts.set('cloud-backup:backup', 10 * 60 * 1000);
    channelTimeouts.set('cloud-backup:restore-copy', 10 * 60 * 1000);
    channelTimeouts.set('cloud-backup:list', 120000);
  } catch (_) {}

  // ---------------------------------------------------------------------------
  // 初始化：注册监听 → 启动 Node（manual）→ 等待 bridge:ready 握手
  // ---------------------------------------------------------------------------
  function getNodejsPlugin() {
    try {
      var cap = win.Capacitor;
      if (cap && cap.Plugins && cap.Plugins.Nodejs) return cap.Plugins.Nodejs;
    } catch (_) {}
    return null;
  }

  function failReady(code, message) {
    if (readySettled) return;
    readySettled = true;
    readyReject(makeError(code, message));
  }

  function onNativeReady() {
    if (timings.nativeReadyPerfMs === null) timings.nativeReadyPerfMs = round1(nowPerf());
    sendHandshake('plugin-ready');
    scheduleHandshakeRetries();
  }

  function handleStartError(err) {
    var code = err && err.code;
    if (code === 'NODE_ALREADY_RUNNING') {
      // 页面 reload / Activity 重建：Node 进程仍在运行且已就绪，直接重新握手
      sendHandshake('already-running');
      scheduleHandshakeRetries();
      return;
    }
    var message = (err && (err.message || String(err))) || 'Nodejs.start 失败';
    failReady(code || 'NODE_START_FAILED', 'Node 运行时启动失败：' + message);
  }

  function safeRemoveHandle(handle) {
    if (!handle) return;
    try {
      var ret = typeof handle.remove === 'function' ? handle.remove() : null;
      if (ret && typeof ret.then === 'function') ret.catch(function () {});
    } catch (_) {}
  }

  function addNativeListener(eventName, callback) {
    var h = nodejs.addListener(eventName, callback);
    if (h && typeof h.then === 'function') {
      // 兼容返回 Promise<PluginListenerHandle> 的插件代理实现
      h.catch(function (err) {
        try { console.error('[pkBridge] 注册 ' + eventName + ' 监听失败:', err && (err.message || err)); } catch (_) {}
      });
      return null;
    }
    return h || null;
  }

  function attachNodeListeners(reason) {
    if (!active || !nodejs) return;
    if (reason && reason !== 'init') {
      safeRemoveHandle(messageHandle);
      safeRemoveHandle(readyHandle);
      messageHandle = null;
      readyHandle = null;
    }
    messageHandle = addNativeListener('message', onNodeMessage);
    readyHandle = addNativeListener('ready', onNativeReady);
    if (reason && reason !== 'init') stats.listenerReattaches++;
  }

  // P2-12：启动 Node 之前读取原生 boot 配置（仅 debug 构建允许开启 host:* 测试通道；主密钥注入开关）。
  // 原生插件不可用时返回安全默认值（测试通道关闭、不注入测试 keystore）。
  function fetchBootConfig() {
    return new Promise(function (resolve) {
      var fallback = { debug: false, testChannels: false, injectMasterKey: true, allowTestKeystore: false, channel: 'github', versionName: '1.0', versionCode: 1 };
      var P = getPlatformPlugin();
      if (!P || typeof P.getBootConfig !== 'function') {
        resolve(fallback);
        return;
      }
      var call;
      try { call = P.getBootConfig({}); } catch (_) { resolve(fallback); return; }
      Promise.resolve(call).then(function (res) {
        var out = {
          debug: !!(res && res.debug === true),
          testChannels: !!(res && res.testChannels === true),
          injectMasterKey: !(res && res.injectMasterKey === false),
          allowTestKeystore: !!(res && res.allowTestKeystore === true),
          channel: (res && typeof res.channel === 'string' && res.channel) || 'github',
          versionName: (res && typeof res.versionName === 'string' && res.versionName) || '1.0',
          versionCode: (res && res.versionCode !== undefined && res.versionCode !== null && !isNaN(Number(res.versionCode))) ? Number(res.versionCode) : 1
        };
        secureBoot.bootConfig = out;
        resolve(out);
      }, function (err) {
        secureBoot.masterKeyError = 'boot_config_failed:' + String((err && (err.message || err)) || err);
        resolve(fallback);
      });
    });
  }

  // P2-12 T3：主密钥不经 WebView：原生 prepareMasterKeyForNode() 生成/解包 32 字节主密钥并写入应用私有
  // 一次性文件（filesDir/.pk-boot/master.key，0600），返回仅含元数据（bytes/created/alias/fingerprint）。
  // Node 入口 index.js 读取后立刻删除文件；本垫片与页面脚本永远拿不到主密钥原始字节。
  function prepareMasterKey(boot) {
    return new Promise(function (resolve) {
      var P = getPlatformPlugin();
      if (!P || typeof P.prepareMasterKeyForNode !== 'function') {
        secureBoot.masterKeyError = 'native_prepare_unavailable';
        resolve({ prepared: false });
        return;
      }
      secureBoot.masterKeyRequested = true;
      secureBoot.masterKeySource = 'native_prepared_file';
      if (boot && boot.injectMasterKey === false) {
        secureBoot.masterKeyError = 'injectMasterKey_disabled_by_debug_flag';
        resolve({ prepared: false, skipped: true });
        return;
      }
      var t0 = Date.now();
      var call;
      try {
        call = P.prepareMasterKeyForNode({});
      } catch (err) {
        secureBoot.masterKeyError = String((err && (err.message || err)) || err);
        resolve({ prepared: false });
        return;
      }
      Promise.resolve(call).then(function (res) {
        if (res && res.prepared === true) {
          secureBoot.masterKeyDelivered = true;
          secureBoot.masterKeyCreated = !!(res && res.created);
          secureBoot.masterKeyBytes = (res && res.bytes) || 32;
          secureBoot.masterKeyElapsedMs = Date.now() - t0;
          resolve({ prepared: true, fingerprint: res.fingerprint || null });
        } else {
          secureBoot.masterKeyError = (res && res.error) || 'master_key_not_prepared';
          resolve({ prepared: false, skipped: !!(res && res.skipped) });
        }
      }, function (err) {
        secureBoot.masterKeyError = String((err && (err.message || err)) || err);
        resolve({ prepared: false });
      });
    });
  }

  function startNodeWithEnv(env) {
    timings.startCalledPerfMs = round1(nowPerf());
    var options = { args: [] };
    if (env && Object.keys(env).length > 0) options.env = env;
    try {
      var started = nodejs.start(options);
      if (started && typeof started.then === 'function') {
        started.then(function () {
          timings.startResolvedPerfMs = round1(nowPerf());
          scheduleHandshakeRetries();
        }, handleStartError);
      } else {
        timings.startResolvedPerfMs = round1(nowPerf());
        scheduleHandshakeRetries();
      }
    } catch (err) {
      handleStartError(err);
    }
  }

  function init() {
    nodejs = getNodejsPlugin();
    if (!nodejs) {
      active = false;
      failReady('BRIDGE_UNAVAILABLE', 'window.Capacitor.Plugins.Nodejs 不可用（非 Android 原生环境）');
      return;
    }
    active = true;
    attachNodeListeners('init');

    fetchBootConfig().then(function (boot) {
      return prepareMasterKey(boot).then(function () {
        timings.masterKeyFetchedPerfMs = round1(nowPerf());
        var env = {};
        // P2-12 T3: 主密钥 NEVER 经 env/JS 传递。仅 debug 构建可开启 host:* 测试/适配通道。
        if (boot && boot.testChannels === true) env.PAGEKIN_TEST_CHANNELS = '1';
        if (boot && boot.allowTestKeystore === true) env.PAGEKIN_ALLOW_TEST_KEYSTORE = '1';
        // P2-13 G-12: real app identity from native getBootConfig (BuildConfig channel + PackageInfo version).
        if (boot && boot.versionName) env.PAGEKIN_APP_VERSION_NAME = String(boot.versionName);
        if (boot && boot.versionCode !== undefined && boot.versionCode !== null) env.PAGEKIN_APP_VERSION_CODE = String(boot.versionCode);
        if (boot && boot.channel) env.PAGEKIN_APP_CHANNEL = String(boot.channel);
        startNodeWithEnv(env);
      });
    });

    setTimeout(function () {
      if (!readySettled) {
        failReady('BRIDGE_READY_TIMEOUT', '等待 Node 握手超时（' + READY_TIMEOUT_MS + ' ms）');
      }
    }, READY_TIMEOUT_MS);
  }

  init();

  // Android 平台壳：返回键分层 + edge-to-edge 安全区 + P2-13 通知动作监听/轮询（非原生环境自动跳过）
  registerBackHandler();
  initSafeArea();
  initNotificationBridge();
})(window);
