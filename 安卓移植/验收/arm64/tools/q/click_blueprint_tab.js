(async () => {
  const buttons = [...document.querySelectorAll('button')];
  const btn = buttons.find((b) => (b.textContent || '').replace(/\s+/g, '').startsWith('蓝图'));
  if (!btn) return { clicked: false, buttons: buttons.map((b) => (b.textContent || '').trim()).slice(0, 30) };
  btn.click();
  await new Promise((r) => setTimeout(r, 1500));
  return {
    clicked: true,
    text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 500),
    buttons: [...document.querySelectorAll('button')].map((b) => (b.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 30),
  };
})()
