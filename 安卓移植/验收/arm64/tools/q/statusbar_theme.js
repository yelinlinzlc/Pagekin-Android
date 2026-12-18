(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const root = document.querySelector('.paper-ink');
  const data = {
    hasSync: typeof window.__pkPlatform.syncSystemBarsTheme,
    theme: root ? root.getAttribute('data-theme') : null,
    viewport: [window.innerWidth, window.innerHeight],
    dpr: window.devicePixelRatio,
  };
  if (typeof window.__pkPlatform.syncSystemBarsTheme === 'function') {
    data.sync = window.__pkPlatform.syncSystemBarsTheme();
    await sleep(250);
    data.syncAgain = window.__pkPlatform.syncSystemBarsTheme();
  }
  data.bodyTextTop = (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 90);
  return data;
})()
