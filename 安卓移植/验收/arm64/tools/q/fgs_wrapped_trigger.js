(() => {
  const P = window.__pkPlatform;
  window.__pkFgsRes = null;
  window.__pkFgsAt = Date.now();
  if (!P || typeof P.startForegroundTask !== 'function') return { started: false, hasPkPlatform: typeof P };
  Promise.resolve()
    .then(() => P.startForegroundTask({ title: '后台任务授权测试', text: '等待通知授权', total: 10 }))
    .then((v) => { window.__pkFgsRes = { kind: 'resolved', v, ms: Date.now() - window.__pkFgsAt }; },
      (e) => { window.__pkFgsRes = { kind: 'rejected', message: String((e && e.message) || e), code: e && e.code, ms: Date.now() - window.__pkFgsAt }; });
  return { started: true, hasPkPlatform: true, vis: document.visibilityState };
})()
