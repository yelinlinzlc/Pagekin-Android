(async () => {
  const api = window.aiNovelAPI;
  const out = { visibility: document.visibilityState, hasFocus: document.hasFocus() };
  const timeIt = async (label, fn) => { const t0 = performance.now(); const r = await fn(); out[label] = { ms: +(performance.now() - t0).toFixed(1), len: typeof r === 'string' ? r.length : undefined }; };
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    await api.invoke('host:ping');
    out['ping' + i] = +(performance.now() - t0).toFixed(1);
  }
  for (const n of [1024, 16384, 262144, 1048576]) {
    const s = 'a'.repeat(n);
    await timeIt('ascii_' + n, () => api.invoke('host:echo', s));
  }
  for (const n of [1024, 16384, 262144, 1048576]) {
    const s = '书'.repeat(n);
    await timeIt('han_' + n, () => api.invoke('host:echo', s));
  }
  return out;
})()
