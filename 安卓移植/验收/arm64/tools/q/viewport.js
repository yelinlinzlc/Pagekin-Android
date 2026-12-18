(() => ({
  w: innerWidth,
  h: innerHeight,
  dpr: devicePixelRatio,
  vis: document.visibilityState,
  sw: document.documentElement.scrollWidth,
  cw: document.documentElement.clientWidth,
  body: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 80),
  docMobile: document.querySelector('.stage-shell') ? document.querySelector('.stage-shell').getAttribute('data-mobile') : null,
}))()
