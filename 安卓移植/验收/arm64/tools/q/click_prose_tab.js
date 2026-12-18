(async () => {
  const buttons = [...document.querySelectorAll('button')];
  const btn = buttons.find((b) => (b.getAttribute('aria-label') || '').startsWith('正文，')) || buttons.find((b) => (b.textContent || '').replace(/\s+/g, '').startsWith('正文'));
  if (!btn) return { clicked: false, buttons: buttons.map((b) => ({ t: (b.textContent || '').trim(), a: b.getAttribute('aria-label') })).slice(0, 25) };
  btn.click();
  await new Promise((r) => setTimeout(r, 1600));
  return {
    clicked: true,
    text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 600),
    buttons: [...document.querySelectorAll('button')].map((b) => ({ t: (b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 26), a: b.getAttribute('aria-label') })).filter((x) => x.t || x.a).slice(0, 34),
    hasCm: Boolean(document.querySelector('.cm-editor')),
  };
})()
