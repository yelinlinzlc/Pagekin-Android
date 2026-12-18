(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  const out = {};
  try { out.stopOld = await P.stopForegroundTask({}); } catch (e) { out.stopOld = { err: String((e && e.message) || e) }; }
  await new Promise((r) => setTimeout(r, 1200));
  out.start = await P.startForegroundTask({ title: '书童后台长任务', text: '正在生成第 3 章（真机灭屏测试）', total: 1800 });
  await new Promise((r) => setTimeout(r, 2500));
  out.task = await P.getTaskStatus({});
  out.vis = document.visibilityState;
  return out;
})()
