(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  return {
    wrappedRes: window.__pkFgsRes,
    wrappedAt: window.__pkFgsAt,
    notif: await P.getNotificationStatus({}),
    task: await P.getTaskStatus({}),
    vis: document.visibilityState,
    focus: document.hasFocus(),
  };
})()
