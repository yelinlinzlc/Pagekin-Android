(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const txt = (e) => (e ? (e.innerText || '') : '').replace(/\s+/g, ' ').trim();
  const out = {};
  const nav = document.querySelector('.pk-m-bottomnav');
  const setBtn = nav ? [...nav.querySelectorAll('button')].find((b) => (b.innerText || '').includes('设置')) : null;
  if (setBtn) { setBtn.click(); await sleep(1500); }
  else {
    const menu = document.querySelector('button[aria-label="作品菜单"]');
    if (menu) { menu.click(); await sleep(900); const s = document.querySelector('button[data-action="settings"]'); if (s) { s.click(); await sleep(1600); } }
  }
  const sel = document.querySelector('select.stage-set-pages');
  if (!sel) return { error: 'no settings select', text: txt(document.body).slice(0, 200) };
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'about');
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(1800);
  const body = txt(document.body);
  const idx = body.indexOf('关注与支持');
  out.about = { hasFollow: idx >= 0, around: idx >= 0 ? body.slice(Math.max(0, idx - 40), idx + 260) : body.slice(0, 300) };
  const img = document.querySelector('img.pk-about-sponsor-qr');
  out.img = img ? { src: img.getAttribute('src'), complete: img.complete, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, rect: [Math.round(img.getBoundingClientRect().width), Math.round(img.getBoundingClientRect().height)], alt: img.getAttribute('alt') } : null;
  return out;
})()
