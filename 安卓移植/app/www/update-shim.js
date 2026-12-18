/* 书童 Pagekin · 应用更新垫片（window.pkUpdate）
 *
 * 把原生 PagekinPlatform 更新方法包装成页面可直接调用的 API（P1-7）：
 *   window.pkUpdate = {
 *     version, isAvailable(),
 *     check(opts)                 -> PagekinPlatform.checkForUpdate(opts)
 *     downloadAndInstall(opts)    -> PagekinPlatform.downloadAndInstallUpdate(opts)
 *     installDownloaded(opts)     -> PagekinPlatform.installDownloadedUpdate(opts || {})
 *     getState()                  -> PagekinPlatform.getUpdateState({})
 *     addProgressListener(cb)     -> 订阅原生 updateProgress 事件（返回取消函数）
 *     getProgressStats()          -> 本页收到的进度事件统计（events/phases/last/history/maxPercent）
 *     resetProgressStats()
 *   }
 * 非原生环境（桌面设计原型）下方法仍返回 Promise，resolve { error, code:'PLATFORM_UNAVAILABLE' }，不抛异常。
 * 对应原生方法均 resolve 结构化结果（含 { error, code } 失败对象），本垫片原样透传。
 */
(function (win) {
  'use strict';

  var VERSION = '0.1.0';
  var HISTORY_LIMIT = 80;
  var nativeHandle = null;
  var jsListeners = [];
  var progressStats = {
    events: 0,
    last: null,
    phases: {},
    history: [],
    firstAt: 0,
    lastAt: 0,
    maxPercent: 0,
    listening: false,
    listenerError: null
  };

  function clone(v) {
    try { return JSON.parse(JSON.stringify(v)); } catch (_) { return null; }
  }

  function getPlatformPlugin() {
    try {
      var cap = win.Capacitor;
      if (cap && cap.Plugins && cap.Plugins.PagekinPlatform) return cap.Plugins.PagekinPlatform;
    } catch (_) {}
    return null;
  }

  function recordProgress(ev) {
    if (!ev || typeof ev !== 'object') return;
    var now = Date.now();
    var copy = clone(ev);
    progressStats.events++;
    progressStats.last = copy;
    progressStats.lastAt = now;
    if (!progressStats.firstAt) progressStats.firstAt = now;
    var phase = ev.phase || 'unknown';
    progressStats.phases[phase] = (progressStats.phases[phase] || 0) + 1;
    if (typeof ev.percent === 'number' && ev.percent > progressStats.maxPercent) {
      progressStats.maxPercent = ev.percent;
    }
    progressStats.history.push(copy);
    if (progressStats.history.length > HISTORY_LIMIT) progressStats.history.shift();
    var snapshot = jsListeners.slice();
    for (var i = 0; i < snapshot.length; i++) {
      try {
        snapshot[i](ev);
      } catch (err) {
        try { console.error('[pkUpdate] progress listener error:', err && (err.message || err)); } catch (_) {}
      }
    }
  }

  function ensureNativeListener() {
    if (nativeHandle || progressStats.listening) return;
    var P = getPlatformPlugin();
    if (!P || typeof P.addListener !== 'function') return;
    try {
      var h = P.addListener('updateProgress', function (ev) { recordProgress(ev); });
      progressStats.listening = true;
      if (h && typeof h.then === 'function') {
        h.then(function (handle) {
          nativeHandle = handle || null;
        }, function (err) {
          progressStats.listening = false;
          progressStats.listenerError = String((err && (err.message || err)) || err);
        });
      } else {
        nativeHandle = h || null;
      }
    } catch (err) {
      progressStats.listening = false;
      progressStats.listenerError = String((err && (err.message || err)) || err);
    }
  }

  function callPlugin(method, args) {
    return new Promise(function (resolve) {
      var P = getPlatformPlugin();
      if (!P || typeof P[method] !== 'function') {
        resolve({ error: 'PagekinPlatform 插件不可用（非 Android 原生环境）: ' + method, code: 'PLATFORM_UNAVAILABLE' });
        return;
      }
      var ret;
      try {
        ret = P[method].apply(P, args || []);
      } catch (err) {
        resolve({ error: String((err && (err.message || err)) || err), code: (err && err.code) || 'PLUGIN_CALL_FAILED' });
        return;
      }
      Promise.resolve(ret).then(function (v) {
        resolve(v);
      }, function (err) {
        resolve({ error: String((err && (err.message || err)) || err), code: (err && err.code) || 'PLUGIN_REJECTED' });
      });
    });
  }

  var pkUpdate = {
    version: VERSION,
    isAvailable: function () {
      var P = getPlatformPlugin();
      return !!(P && typeof P.checkForUpdate === 'function');
    },
    check: function (opts) {
      return callPlugin('checkForUpdate', [opts || {}]);
    },
    downloadAndInstall: function (opts) {
      ensureNativeListener();
      return callPlugin('downloadAndInstallUpdate', [opts || {}]);
    },
    installDownloaded: function (opts) {
      return callPlugin('installDownloadedUpdate', [opts || {}]);
    },
    getState: function () {
      return callPlugin('getUpdateState', [{}]);
    },
    addProgressListener: function (cb) {
      if (typeof cb !== 'function') throw new TypeError('pkUpdate.addProgressListener: callback 必须是函数');
      ensureNativeListener();
      jsListeners.push(cb);
      var removed = false;
      return function remove() {
        if (removed) return;
        removed = true;
        var idx = jsListeners.indexOf(cb);
        if (idx >= 0) jsListeners.splice(idx, 1);
      };
    },
    getProgressStats: function () {
      return clone(progressStats) || {};
    },
    resetProgressStats: function () {
      progressStats.events = 0;
      progressStats.last = null;
      progressStats.phases = {};
      progressStats.history = [];
      progressStats.firstAt = 0;
      progressStats.lastAt = 0;
      progressStats.maxPercent = 0;
      return clone(progressStats);
    }
  };

  win.pkUpdate = pkUpdate;

  // 原生环境加载即挂 updateProgress 监听（即使未注册 JS 回调也记录最近进度，便于诊断）
  if (pkUpdate.isAvailable()) ensureNativeListener();
})(window);
