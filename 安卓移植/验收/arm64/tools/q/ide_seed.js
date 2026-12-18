(async () => {
  const api = window.aiNovelAPI;
  const PATH = '/data/data/com.pagekin.shutong/files/saf-trees/753d8e8d8f/下载/真机ARM64新建';
  const out = { path: PATH };
  try {
    const bp = {
      chapterNumber: 1, title: '雨夜来客', role: '建置', purpose: '建立主角与悬念',
      keyEvents: '林舟在渡口收到匿名信', characters: [], suspenseHook: '信封里是一把铜钥匙',
      userGuidance: '', notes: '', notesUpdatedAt: new Date().toISOString(),
    };
    out.bp = await api.invoke('db:blueprint-upsert', bp, PATH);
  } catch (e) { out.bpErr = String((e && e.message) || e); }
  try {
    out.draft = await api.invoke('db:draft-create', {
      chapterNumber: 1, version: 1, source: 'write',
      content: '雨夜的渡口只剩一盏灯。林舟把伞压低，听见身后有人踩着积水走近。', wordCount: 33,
    }, PATH);
  } catch (e) { out.draftErr = String((e && e.message) || e); }
  try { out.list = await api.invoke('db:draft-list-all', PATH); } catch (e) { out.listErr = String((e && e.message) || e); }
  return out;
})()
