(() => ({
  text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 140),
  back: window.__pkPlatform.getBackStats ? window.__pkPlatform.getBackStats() : null,
  ui: window.__pkPlatform.getBackUi ? window.__pkPlatform.getBackUi() : null,
  vis: document.visibilityState,
  focus: document.hasFocus(),
}))()
