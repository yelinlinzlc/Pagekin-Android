(async () => {
  const api = window.aiNovelAPI;
  const out = {};
  const safe = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = { __err: String((e && e.message) || e), code: e && e.code }; } };
  await safe('runtimeInfo', async () => { const r = await api.invoke('host:runtime-info'); return { total: r.channels.total, upstream: r.channels.upstream, test: r.channels.test }; });
  await safe('appInfo', () => api.invoke('app:get-info'));
  await safe('dataVersion', () => api.invoke('storage:get-data-version'));
  await safe('usage', () => api.invoke('storage:get-usage'));
  out.text = (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 160);
  out.vis = document.visibilityState;
  return out;
})()
