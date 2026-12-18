(async () => {
  const out = {};
  const t0 = performance.now();
  try { out.nodeInfo = window.__pkBridge.getNodeInfo(); } catch (e) { out.nodeInfoError = String(e && e.message || e); }
  try { out.bridgeInfo = window.__pkBridge.info; } catch (e) { out.bridgeInfoError = String(e && e.message || e); }
  try { out.stats = window.__pkBridge.getStats(); } catch (e) { out.statsError = String(e && e.message || e); }
  try { out.ping = await window.aiNovelAPI.invoke('host:ping'); } catch (e) { out.pingError = { message: String(e && e.message || e), code: e && e.code }; }
  out.pingMs = +(performance.now() - t0).toFixed(1);
  try { out.runtime = await window.aiNovelAPI.invoke('host:runtime-info'); } catch (e) { out.runtimeError = { message: String(e && e.message || e), code: e && e.code }; }
  try {
    const d = await window.aiNovelAPI.invoke('host:diagnostics');
    out.diagnostics = d;
  } catch (e) { out.diagnosticsError = { message: String(e && e.message || e), code: e && e.code }; }
  out.timingMs = +(performance.now() - t0).toFixed(1);
  return out;
})()
