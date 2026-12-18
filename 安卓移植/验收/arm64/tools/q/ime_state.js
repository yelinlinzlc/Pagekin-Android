(() => {
  const ta = document.querySelector('textarea');
  const ae = document.activeElement;
  return {
    active: ae ? ae.tagName : null,
    taValue: ta ? (ta.value || '').slice(0, 120) : null,
    vh: innerHeight,
    vv: [Math.round(visualViewport.width), Math.round(visualViewport.height), Math.round(visualViewport.offsetTop)],
    vvScale: Math.round(visualViewport.scale * 100) / 100,
    docH: document.documentElement.scrollHeight,
    safeBottom: getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom').trim(),
    vis: document.visibilityState,
  };
})()
