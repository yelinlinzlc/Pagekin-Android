(() => ({
  actions: window.__pkNotifActions || null,
  text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 220),
  hasCm: Boolean(document.querySelector('.cm-editor')),
  vis: document.visibilityState,
}))()
