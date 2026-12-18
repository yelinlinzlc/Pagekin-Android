(async () => {
  const api = window.aiNovelAPI;
  window.__pkNotifActions = [];
  if (!window.__pkNotifListener) {
    try {
      window.__pkNotifListener = api.on('notification:action', (a) => { try { window.__pkNotifActions.push(a); } catch (_) {} });
    } catch (e) { window.__pkNotifListener = 'err:' + String((e && e.message) || e); }
  }
  const notice = {
    id: 'v2238a-stage-1', title: '第 1 章写作完成', body: '真机通知路由测试（点击打开第 1 章）',
    kind: 'stage-completed', status: 'completed', stage: 'draft', chapterNumber: 1,
    severity: 'done', channel: 'generation_done', runId: 'run-v2238a-1',
    route: { kind: 'chapter', chapterNumber: 1, view: 'draft' }, actions: [{ id: 'open' }],
  };
  let r;
  try { r = await api.invoke('window:notify-stage', notice); } catch (e) { r = { __err: String((e && e.message) || e), code: e && e.code }; }
  return { r, listener: typeof window.__pkNotifListener, text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 120), vis: document.visibilityState };
})()
