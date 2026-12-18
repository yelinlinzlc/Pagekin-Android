(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const txt = (e) => (e ? (e.innerText || '') : '').replace(/\s+/g, ' ').trim();
  const menu = document.querySelector('button[aria-label="作品菜单"]');
  if (!menu) return { error: 'no work menu button' };
  menu.click();
  await sleep(900);
  const items = [...document.querySelectorAll('.pk-m-work-item')].map((b) => ({ action: b.getAttribute('data-action'), text: txt(b).slice(0, 60) }));
  const del = document.querySelector('button[data-action="delete"]') || [...document.querySelectorAll('button')].find((b) => txt(b).startsWith('删除作品'));
  let dialog = null;
  if (del) {
    del.click();
    await sleep(800);
    const inputs = [...document.querySelectorAll('input')].map((i) => ({ ph: i.placeholder, label: i.getAttribute('aria-label') }));
    const buttons = [...document.querySelectorAll('button')].map((b) => txt(b)).filter(Boolean).slice(-8);
    dialog = { text: txt(document.querySelector('[role="dialog"], .pi-dialog, .pi-danger-confirm') || document.body).slice(0, 500), inputs, buttons };
    const cancel = [...document.querySelectorAll('button')].find((b) => txt(b) === '取消');
    if (cancel) { cancel.click(); await sleep(600); }
  }
  return { items, hasDelete: Boolean(del), dialog, afterCancelText: txt(document.body).slice(0, 120) };
})()
