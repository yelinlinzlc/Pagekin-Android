(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  const out = {};
  out.status = await P.getNotificationStatus({});
  try { out.direct = await P.startForegroundTask({ title: '未授权直接启动', text: '应被拒绝', total: 5 }); }
  catch (e) { out.direct = { rejected: true, message: String((e && e.message) || e), code: e && e.code }; }
  try { out.taskAfterDirect = await P.getTaskStatus({}); } catch (e) { out.taskAfterDirect = { err: String((e && e.message) || e) }; }
  out.vis = document.visibilityState;
  return out;
})()
