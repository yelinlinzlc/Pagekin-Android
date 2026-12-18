(async () => {
  const api = window.aiNovelAPI;
  const out = {};
  try { const d = await api.invoke('host:draft-get', 1); out.draft = d ? { id: d.id, version: d.version, wordCount: d.wordCount, updatedAt: d.updatedAt, content: d.content } : d; } catch (e) { out.err = String((e && e.message) || e); }
  out.header = (document.body.innerText || '').replace(/\s+/g, ' ').slice(70, 160);
  return out;
})()
