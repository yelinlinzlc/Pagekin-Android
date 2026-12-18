(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  const before = await P.getTaskStatus({});
  const stop = await P.stopForegroundTask({});
  await new Promise((r) => setTimeout(r, 800));
  return { before, stop, after: await P.getTaskStatus({}) };
})()
