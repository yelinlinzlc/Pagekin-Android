(async () => {
  const out = { visibility: document.visibilityState };
  const t = async (label, fn) => { const t0 = performance.now(); await fn(); out[label] = +(performance.now() - t0).toFixed(1); };
  await t('setTimeout0', () => new Promise((r) => setTimeout(r, 0)));
  await t('setTimeout0b', () => new Promise((r) => setTimeout(r, 0)));
  await t('messageChannel', () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(1); }));
  await t('promiseMicrotask', () => Promise.resolve());
  await t('raf', () => new Promise((r) => { const id = requestAnimationFrame(() => r()); setTimeout(() => { out.rafPending = true; }, 500); setTimeout(r, 1200); }));
  await t('setInterval10ms_x5', () => new Promise((r) => { let n = 0; const id = setInterval(() => { if (++n >= 5) { clearInterval(id); r(); } }, 10); }));
  // JS-only large string JSON parse/stringify cost (no bridge) for comparison
  const big = '书'.repeat(1048576);
  await t('js_json_stringify_1m', () => { const s = JSON.stringify(big); out.stringifyBytes = s.length; });
  const s1 = JSON.stringify(big);
  await t('js_json_parse_1m', () => { const v = JSON.parse(s1); out.parseOk = v.length; });
  await t('js_encode_json_1m', () => { const s = JSON.stringify({ json: JSON.stringify(big) }); out.wrappedBytes = s.length; });
  return out;
})()
