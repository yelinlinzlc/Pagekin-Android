(async () => {
  const items = [...document.querySelectorAll('[role="menuitem"], [role="menu"] button, .pi-menu button')];
  const item = items.find((m) => (m.textContent || '').replace(/\s+/g, ' ').trim() === '新建章节');
  if (!item) return { clicked: false, items: items.map((m) => (m.textContent || '').trim()) };
  item.click();
  await new Promise((r) => setTimeout(r, 1200));
  return {
    clicked: true,
    text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 700),
    fields: [...document.querySelectorAll('input,textarea,select')].map((el) => ({ tag: el.tagName, ph: el.getAttribute('placeholder'), value: (el.value || '').slice(0, 20), label: el.getAttribute('aria-label') })),
    buttons: [...document.querySelectorAll('button')].map((b) => ({ t: (b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24), a: b.getAttribute('aria-label') })).filter((x) => x.t || x.a).slice(0, 30),
  };
})()
