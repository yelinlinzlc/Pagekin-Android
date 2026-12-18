(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const txt = (e) => (e ? (e.innerText || '') : '').replace(/\s+/g, ' ').trim();
  const out = {};
  const menu = document.querySelector('button[aria-label="作品菜单"]');
  if (menu) { menu.click(); await sleep(900); const setItem = document.querySelector('button[data-action="settings"]'); if (setItem) { setItem.click(); await sleep(1600); } }
  const sel = document.querySelector('select.stage-set-pages');
  if (!sel) return { error: 'no settings select', text: txt(document.body).slice(0, 200) };
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'about');
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(1400);
  out.aboutButtons = [...document.querySelectorAll('button')].map((b) => txt(b)).filter(Boolean).slice(0, 30);
  const clickByText = async (label) => {
    const b = [...document.querySelectorAll('button')].find((x) => txt(x).includes(label));
    if (!b) return { found: false };
    b.click(); await sleep(1800);
    const sheet = document.querySelector('.pk-m-sheet, [role="dialog"]');
    const body = txt(sheet || document.body);
    const found = { found: true, len: body.length, snippet: body.slice(0, 260) };
    const close = [...document.querySelectorAll('button')].find((x) => ['关闭', '返回', '完成', '知道了'].includes(txt(x)) || (x.getAttribute('aria-label') || '').includes('关闭'));
    if (close) { close.click(); await sleep(700); }
    return found;
  };
  out.license = await clickByText('许可与第三方声明');
  out.privacy = await clickByText('隐私政策');
  out.sourceOffer = await clickByText('源码提供');
  return out;
})()
