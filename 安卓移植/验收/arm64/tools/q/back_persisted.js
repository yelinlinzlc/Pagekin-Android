(() => ({
  persisted: window.__pkPlatform.getPersistedBackStats ? window.__pkPlatform.getPersistedBackStats() : null,
  current: window.__pkPlatform.getBackStats ? window.__pkPlatform.getBackStats() : null,
  text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 80),
}))()
