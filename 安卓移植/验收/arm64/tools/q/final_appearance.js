(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const sel = document.querySelector('select.stage-set-pages');
  if (!sel) return { error: 'no settings select' };
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'appearance');
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(1200);
  const txt = (document.body.innerText || '').replace(/\s+/g, ' ');
  const idx = txt.indexOf('通知');
  return {
    text: txt.slice(0, 1500),
    aroundNotif: idx >= 0 ? txt.slice(Math.max(0, idx - 120), idx + 260) : null,
    buttons: [...document.querySelectorAll('button')].map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 30),
  };
})()
