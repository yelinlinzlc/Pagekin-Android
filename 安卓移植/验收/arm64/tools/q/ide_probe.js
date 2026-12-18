(async () => {
  const api = window.aiNovelAPI;
  const out = {};
  try { out.diag = await api.invoke('host:diagnostics'); } catch (e) { out.diagErr = String((e && e.message) || e); }
  try { out.rt = await api.invoke('project:get-runtime-context'); } catch (e) { out.rtErr = String((e && e.message) || e); }
  return out;
})()
