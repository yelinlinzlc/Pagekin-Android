(async () => {
  const api = window.aiNovelAPI;
  const out = {};
  try { out.del = await api.invoke('llm:delete-model', 'v2238a-crypto-test'); } catch (e) { out.delErr = String((e && e.message) || e); }
  try { const l = await api.invoke('llm:list-models'); out.listCount = Array.isArray(l) ? l.length : l; } catch (e) { out.listErr = String((e && e.message) || e); }
  return out;
})()
