(() => ({
  buttons: [...document.querySelectorAll('button')].map((b) => ({
    t: (b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30),
    a: b.getAttribute('aria-label'),
    title: b.getAttribute('title'),
    d: b.disabled,
  })).filter((x) => x.t || x.a || x.title),
  inputs: [...document.querySelectorAll('input,textarea')].length,
  menuItems: [...document.querySelectorAll('[role="menuitem"]')].map((m) => (m.textContent || '').trim().slice(0, 30)),
}))()
