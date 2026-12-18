(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nav = document.querySelector('.pk-m-bottomnav');
  const lib = [...(nav ? nav.querySelectorAll('button') : [])].find((b) => (b.innerText || '').includes('书房'));
  if (lib) { lib.click(); await sleep(1500); }
  const cont = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '继续写作');
  const clicked = Boolean(cont);
  if (cont) { cont.click(); await sleep(2200); }
  return { libClicked: Boolean(lib), clicked, text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 200), cm: Boolean(document.querySelector('.cm-editor')) };
})()
