(async () => {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || '') === '更多蓝图操作');
  if (!btn) return { clicked: false };
  btn.click();
  await new Promise((r) => setTimeout(r, 800));
  return {
    clicked: true,
    menu: [...document.querySelectorAll('[role="menuitem"], [role="menu"] button, .pi-menu button')].map((m) => (m.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean),
    allText: (document.body.innerText || '').replace(/\s+/g, ' ').slice(-300),
  };
})()
