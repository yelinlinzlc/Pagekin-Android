(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const sync = window.__pkPlatform.syncSystemBarsTheme();
  await sleep(250);
  return { sync };
})()
