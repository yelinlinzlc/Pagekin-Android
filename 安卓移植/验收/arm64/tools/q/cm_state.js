(() => {
  const cm = document.querySelector('.cm-content');
  const ae = document.activeElement;
  return {
    cmText: cm ? (cm.innerText || '').replace(/\u200b/g, '').slice(0, 200) : null,
    cmLines: cm ? cm.querySelectorAll('.cm-line').length : 0,
    active: ae ? ae.tagName + '.' + (ae.className || '').toString().slice(0, 30) : null,
    vh: innerHeight,
    vv: [Math.round(visualViewport.width), Math.round(visualViewport.height), Math.round(visualViewport.offsetTop)],
    header: (document.body.innerText || '').replace(/\s+/g, ' ').slice(60, 180),
  };
})()
