(() => {
  const r = document.querySelector('.paper-ink');
  const cs = r ? getComputedStyle(r) : null;
  return {
    theme: r ? r.getAttribute('data-theme') : null,
    rootBg: cs ? cs.backgroundColor : null,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    htmlBg: getComputedStyle(document.documentElement).backgroundColor,
    vis: document.visibilityState,
  };
})()
