(async () => {
  const api = window.aiNovelAPI;
  const out = { visibility: document.visibilityState, hasFocus: document.hasFocus(), inner: [innerWidth, innerHeight] };
  out.interval = await new Promise((r) => { const t0 = performance.now(); let n = 0; const id = setInterval(() => { if (++n >= 5) { clearInterval(id); r(+(performance.now() - t0).toFixed(1)); } }, 10); });
  out.raf = await new Promise((r) => { const t0 = performance.now(); requestAnimationFrame(() => r(+(performance.now() - t0).toFixed(1))); setTimeout(() => r('timeout'), 1500); });
  for (let i = 0; i < 2; i++) {
    const s = '书童山高水长，风雪夜归人。'.repeat(70000).slice(0, 1048576);
    const t0 = performance.now();
    const r = await api.invoke('host:echo', s);
    out['big1mb_' + i] = { ms: +(performance.now() - t0).toFixed(1), equal: r === s };
  }
  const t0 = performance.now();
  await api.invoke('host:ping');
  out.pingMs = +(performance.now() - t0).toFixed(1);
  return out;
})()
