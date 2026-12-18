(async () => {
  const api = window.aiNovelAPI;
  const out = {};
  try { const l = await api.invoke('host:draft-list'); out.list = Array.isArray(l) ? l.map((d) => ({ id: d.id, version: d.version, wordCount: d.wordCount, content: d.content })) : l; } catch (e) { out.err = String((e && e.message) || e); }
  out.cmText = (document.querySelector('.cm-content')?.innerText || '').replace(/\u200b/g, '').slice(0, 160);
  out.header = (document.body.innerText || '').replace(/\s+/g, ' ').slice(70, 150);
  return out;
})()
