(async () => {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '继续写作');
  if (!btn) return { clicked: false, text: (document.body.innerText || '').slice(0, 200) };
  btn.click();
  await new Promise((r) => setTimeout(r, 2500));
  return {
    clicked: true,
    text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 500),
    hasCm: Boolean(document.querySelector('.cm-editor')),
    buttons: [...document.querySelectorAll('button')].map((b) => ({ t: (b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24), a: b.getAttribute('aria-label') })).filter((x) => x.t || x.a).slice(0, 30),
  };
})()
