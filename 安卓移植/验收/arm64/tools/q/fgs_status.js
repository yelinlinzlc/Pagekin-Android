(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  return {
    vis: document.visibilityState,
    focus: document.hasFocus(),
    task: await P.getTaskStatus({}),
    notif: await P.getNotificationStatus({}),
    now: Date.now(),
  };
})()
