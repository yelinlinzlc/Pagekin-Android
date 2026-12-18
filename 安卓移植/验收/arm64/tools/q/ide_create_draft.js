(async () => {
  const api = window.aiNovelAPI;
  const out = {};
  // close any open write popover first via Escape on document
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await new Promise((r) => setTimeout(r, 300));
  try {
    out.created = await api.invoke('host:draft-create', {
      chapterNumber: 1,
      content: '雨夜的渡口只剩一盏灯。林舟把伞压低，听见身后有人踩着积水走近。',
      wordCount: 33,
      source: 'write',
    });
  } catch (e) { out.createErr = String((e && e.message) || e); }
  try { out.list = await api.invoke('host:draft-list'); } catch (e) { out.listErr = String((e && e.message) || e); }
  return out;
})()
