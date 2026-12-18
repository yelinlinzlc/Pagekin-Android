(async () => {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '创建作品');
  if (!btn) return { clicked: false, tail: (document.body.innerText || '').slice(-200) };
  btn.click();
  await new Promise((r) => setTimeout(r, 2000));
  return {
    clicked: true,
    text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 360),
    buttons: [...document.querySelectorAll('button')].map((b) => (b.textContent || '').trim()).filter(Boolean).slice(0, 24),
    vis: document.visibilityState,
  };
})()
