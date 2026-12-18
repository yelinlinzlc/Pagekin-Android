(async () => {
  const out = { before: window.__pkPlatform.getBackStats ? window.__pkPlatform.getBackStats() : null };
  const btn = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '') === '设置');
  out.found = Boolean(btn);
  if (btn) btn.click();
  await new Promise((r) => setTimeout(r, 900));
  out.afterText = (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 160);
  out.afterUrl = location.href;
  out.afterBack = window.__pkPlatform.getBackStats ? window.__pkPlatform.getBackStats() : null;
  return out;
})()
