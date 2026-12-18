(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  const out = {};
  out.before = await P.getNotificationStatus({});
  out.vis = document.visibilityState;
  out.hasFocus = document.hasFocus();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = performance.now();
  let res;
  try {
    res = await Promise.race([
      P.ensureNotificationPermission({}).then((v) => ({ kind: 'resolved', v })),
      sleep(7000).then(() => ({ kind: 'pending_after_7s' })),
    ]);
  } catch (e) { res = { kind: 'rejected', message: String(e && e.message || e), code: e && e.code }; }
  out.ensure = res;
  out.ensureWallMs = +(performance.now() - t0).toFixed(0);
  out.after = await P.getNotificationStatus({});
  return out;
})()
