(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  return {
    notifRes: window.__pkNotifRes,
    notifAt: window.__pkNotifAt,
    status: await P.getNotificationStatus({}),
    task: await P.getTaskStatus({}),
    vis: document.visibilityState,
    focus: document.hasFocus(),
  };
})()
