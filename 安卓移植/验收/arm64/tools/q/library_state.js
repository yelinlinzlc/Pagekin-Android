(() => ({
  text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 320),
  buttons: [...document.querySelectorAll('button')].map((b) => (b.textContent || '').trim()).filter(Boolean).slice(0, 24),
  vis: document.visibilityState,
  focus: document.hasFocus(),
}))()
