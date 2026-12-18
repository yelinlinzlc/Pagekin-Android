(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  const out = {};
  out.status = await P.getNotificationStatus({});
  out.vis = document.visibilityState;
  // 1) 未授权时直接调原生插件 startForegroundTask：应拒绝启动且不弹窗
  try { out.directStartDenied = await P.startForegroundTask({ title: '拒绝场景测试', text: '不应启动', total: 5 }); }
  catch (e) { out.directStartDenied = { rejected: true, message: String(e && e.message || e), code: e && e.code }; }
  try { out.taskAfterDirect = await P.getTaskStatus({}); } catch (e) { out.taskAfterDirect = { err: String(e && e.message || e) }; }
  // 2) 通过壳包装 __pkPlatform.startForegroundTask：未授权会先走 ensureNotificationPermission（触发系统弹窗，等待用户）
  const t0 = performance.now();
  let wrapped;
  try {
    wrapped = await Promise.race([
      window.__pkPlatform.startForegroundTask({ title: '包装层权限测试', text: '等待授权', total: 5 }).then((v) => ({ kind: 'resolved', v })),
      new Promise((r) => setTimeout(() => r({ kind: 'pending_after_6s (等待系统授权弹窗结果)' }), 6000)),
    ]);
  } catch (e) { wrapped = { kind: 'rejected', message: String(e && e.message || e), code: e && e.code }; }
  out.wrappedStartDenied = wrapped;
  out.wrappedWallMs = +(performance.now() - t0).toFixed(0);
  return out;
})()
