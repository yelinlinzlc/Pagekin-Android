(() => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  window.__pkNotifRes = null;
  window.__pkNotifAt = Date.now();
  Promise.resolve()
    .then(() => P.ensureNotificationPermission({}))
    .then((v) => { window.__pkNotifRes = { kind: 'resolved', v, ms: Date.now() - window.__pkNotifAt }; },
      (e) => { window.__pkNotifRes = { kind: 'rejected', message: String((e && e.message) || e), code: e && e.code, ms: Date.now() - window.__pkNotifAt }; });
  return { started: true, vis: document.visibilityState, focus: document.hasFocus(), at: Date.now() };
})()
