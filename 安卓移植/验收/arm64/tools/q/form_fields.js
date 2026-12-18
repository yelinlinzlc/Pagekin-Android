(() => {
  const fields = [...document.querySelectorAll('textarea,input,select')].map((el, i) => {
    const r = el.getBoundingClientRect();
    return { i, tag: el.tagName, type: el.getAttribute('type'), ph: el.getAttribute('placeholder'), value: (el.value || '').slice(0, 30), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
  });
  return { vh: innerHeight, vv: visualViewport ? [Math.round(visualViewport.width), Math.round(visualViewport.height), Math.round(visualViewport.offsetTop)] : null, fields, scrollY: window.scrollY, active: document.activeElement ? document.activeElement.tagName : null };
})()
