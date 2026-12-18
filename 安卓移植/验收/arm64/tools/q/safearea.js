(() => {
  const cs = getComputedStyle(document.documentElement);
  return {
    info: window.__pkPlatform && window.__pkPlatform.getSafeAreaInfo ? window.__pkPlatform.getSafeAreaInfo() : null,
    safeTop: cs.getPropertyValue('--safe-top').trim(),
    safeRight: cs.getPropertyValue('--safe-right').trim(),
    safeBottom: cs.getPropertyValue('--safe-bottom').trim(),
    safeLeft: cs.getPropertyValue('--safe-left').trim(),
    pkInsetTop: cs.getPropertyValue('--pk-inset-top').trim(),
    pkInsetBottom: cs.getPropertyValue('--pk-inset-bottom').trim(),
    inner: [innerWidth, innerHeight],
    vis: document.visibilityState,
  };
})()
