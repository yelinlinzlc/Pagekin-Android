(async () => {
  const api = window.aiNovelAPI;
  const out = {};
  const name = 'arm64真机复验-' + Date.now();
  const t0 = performance.now();
  const project = await api.invoke('host:create-project', { name, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' });
  out.createProjectMs = +(performance.now() - t0).toFixed(1);
  out.project = project;
  const dbInfo = await api.invoke('host:db-info');
  out.dbInfo = {
    schemaVersion: dbInfo.schemaVersion, userVersion: dbInfo.userVersion, schemaCurrent: dbInfo.schemaCurrent,
    tableCount: dbInfo.tableCount, viewCount: dbInfo.viewCount, hasGenerationRuns: dbInfo.hasGenerationRuns,
    hasProjectCore: dbInfo.hasProjectCore, hasDrafts: dbInfo.hasDrafts, hasDraftsView: dbInfo.hasDraftsView,
    hasContents: dbInfo.hasContents, journalMode: dbInfo.journalMode, integrity: dbInfo.integrity,
    foreignKeyCheckCount: dbInfo.foreignKeyCheckCount,
    sampleTables: (dbInfo.tables || []).slice(0, 12), sampleViews: dbInfo.views || [],
  };
  const coreUpd = await api.invoke('host:project-core-update', { projectName: '雪夜铜镜', writingStyle: '冷峻紧凑，白描为主', coreOutline: '少年在雪夜拾得一枚旧铜镜，由此卷入江湖旧案。', genre: '仙侠' });
  out.coreUpdated = { projectName: coreUpd.projectName, writingStyle: coreUpd.writingStyle, coreOutline: coreUpd.coreOutline };
  const text = '雪落了三日，青石镇的屋檐都压弯了。𠮷𠀀 emoji 🖋️📖 "引号" \\ 反斜杠\n第二段。';
  const t1 = performance.now();
  const d = await api.invoke('host:draft-create', { chapterNumber: 1, content: text, source: 'write' });
  out.draftCreateMs = +(performance.now() - t1).toFixed(1);
  out.draftId = d.id;
  out.draftWordCount = d.draft && d.draft.wordCount;
  out.draftContentPreview = d.draft && d.draft.content ? String(d.draft.content).slice(0, 30) : null;
  out.draftKeys = d.draft ? Object.keys(d.draft) : null;
  const d2 = await api.invoke('host:draft-get', d.id);
  const getText = d2 && (d2.content !== undefined ? d2.content : (d2.draft ? d2.draft.content : null));
  out.draftRoundtripOk = getText === text;
  out.draftGetKeys = d2 ? Object.keys(d2) : null;
  const lst = await api.invoke('host:draft-list');
  out.draftListLen = Array.isArray(lst) ? lst.length : (lst && lst.drafts ? lst.drafts.length : null);
  const core = await api.invoke('host:project-core-get');
  out.coreGet = { projectName: core.projectName, genre: core.genre, writingStyle: core.writingStyle };
  out.saved = { projectPath: project.projectPath, projectId: project.projectId, draftId: d.id, text, name };
  try { localStorage.setItem('__pk_arm64_project', JSON.stringify(out.saved)); } catch (_) {}
  return out;
})()
