(async () => {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '写作此章');
  if (!btn) return { clicked: false };
  btn.click();
  await new Promise((r) => setTimeout(r, 1200));
  return {
    clicked: true,
    text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(-500),
    buttons: [...document.querySelectorAll('button')].map((b) => ({ t: (b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 26), a: b.getAttribute('aria-label') })).filter((x) => x.t || x.a).slice(-18),
  };
})()
