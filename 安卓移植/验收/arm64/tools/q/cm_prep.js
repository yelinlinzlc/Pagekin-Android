(() => {
  const el = document.querySelector('.cm-content') || document.querySelector('.cm-editor');
  if (!el) return { found: false };
  el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect();
  const dpr = devicePixelRatio;
  const cx = r.left + Math.min(r.width / 2, 120);
  const cy = r.top + Math.min(r.height / 2, 40);
  return {
    found: true,
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    devTap: [Math.round(cx * dpr), Math.round(114 + cy * dpr)],
    vh: innerHeight,
    vv: [Math.round(visualViewport.width), Math.round(visualViewport.height), Math.round(visualViewport.offsetTop)],
    dpr,
  };
})()
