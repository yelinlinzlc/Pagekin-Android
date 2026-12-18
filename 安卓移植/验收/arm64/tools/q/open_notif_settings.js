(async () => {
  const p = window.__pkPlatform;
  const out = { hasOpenNotificationSettings: typeof (p && p.openNotificationSettings), hasOpenAppSettings: typeof (p && p.openAppSettings) };
  try { out.result = await p.openNotificationSettings(); } catch (e) { out.err = String((e && e.message) || e); }
  return out;
})()
