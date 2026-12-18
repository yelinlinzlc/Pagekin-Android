(async () => {
  const api = window.aiNovelAPI;
  const out = {};
  const safe = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = { __err: String((e && e.message) || e), code: e && e.code }; } };
  await safe('runtimeInfo', () => api.invoke('host:runtime-info'));
  await safe('diagnosticsBefore', () => api.invoke('host:diagnostics'));
  const t0 = performance.now();
  await safe('project', () => api.invoke('host:create-project', { name: '真机ARM64复验', genre: '悬疑', targetAudience: '青年', writingLanguage: 'zh-CN' }));
  out.elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
  await safe('dbInfo', () => api.invoke('host:db-info'));
  await safe('diagnosticsAfter', () => api.invoke('host:diagnostics'));
  out.vis = document.visibilityState;
  return out;
})()
