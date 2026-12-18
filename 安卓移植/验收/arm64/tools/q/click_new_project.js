(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '新建作品');
  if (!btn) return { clicked: false, text: (document.body.innerText || '').slice(0, 120) };
  btn.click();
  return { clicked: true, vis: document.visibilityState };
})()
