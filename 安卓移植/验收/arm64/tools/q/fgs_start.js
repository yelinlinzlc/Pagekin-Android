(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  const out = {};
  out.before = await P.getTaskStatus({});
  out.notif = await P.getNotificationStatus({});
  out.start = await P.startForegroundTask({ title: '书童后台任务', text: '正在生成章节（真机 FGS 测试）', total: 30 });
  await new Promise((r) => setTimeout(r, 500));
  out.after = await P.getTaskStatus({});
  return out;
})()
