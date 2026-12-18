(async () => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  let state = null;
  try { state = await P.getSafState({}); } catch (e) { state = { err: String((e && e.message) || e) }; }
  return {
    safRes: window.__pkSafRes,
    safAt: window.__pkSafAt,
    state: state ? { inboxRoot: state.inboxRoot, treesRoot: state.treesRoot, persistedCount: (state.persisted || []).length } : null,
    vis: document.visibilityState,
    focus: document.hasFocus(),
    now: Date.now(),
  };
})()
