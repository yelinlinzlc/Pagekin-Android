(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nav = document.querySelector('.pk-m-bottomnav');
  const setBtn = [...(nav ? nav.querySelectorAll('button') : [])].find((b) => (b.innerText || '').includes('设置'));
  if (!setBtn) return { error: 'no settings nav button' };
  setBtn.click();
  await sleep(1500);
  const sel = document.querySelector('select.stage-set-pages');
  if (!sel) return { error: 'no settings select', text: (document.body.innerText || '').slice(0, 200) };
  const options = [...sel.options].map((o) => o.value);
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'storage');
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await sleep(2200);
  const txt = (document.body.innerText || '').replace(/\s+/g, ' ');
  return {
    options,
    text: txt.slice(0, 1200),
    buttons: [...document.querySelectorAll('button')].map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 30),
  };
})()
