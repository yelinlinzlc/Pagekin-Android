(() => {
  const ta = document.querySelector('textarea');
  if (!ta) return { found: false };
  ta.scrollIntoView({ block: 'center' });
  const r = ta.getBoundingClientRect();
  const dpr = devicePixelRatio;
  return {
    found: true,
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    scrollY: Math.round(window.scrollY),
    devTap: [Math.round((r.left + r.width / 2) * dpr), Math.round(114 + (r.top + r.height / 2) * dpr)],
    vh: innerHeight,
    vv: [Math.round(visualViewport.width), Math.round(visualViewport.height), Math.round(visualViewport.offsetTop)],
    dpr,
  };
})()
