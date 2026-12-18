(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const res = await window.__pkPlatform.setSystemBarsTheme({ statusBarColor: 'rgb(24, 24, 28)', statusBarLightIcons: false });
  await sleep(250);
  return { res };
})()
