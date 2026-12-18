(() => {
  const P = window.Capacitor.Plugins.PagekinPlatform;
  window.__pkSafRes = null;
  window.__pkSafAt = Date.now();
  Promise.resolve()
    .then(() => P.pickFiles({ mimeTypes: ['text/plain'], multiple: false, title: '选择测试文件' }))
    .then((v) => { window.__pkSafRes = { kind: 'resolved', v, ms: Date.now() - window.__pkSafAt }; },
      (e) => { window.__pkSafRes = { kind: 'rejected', message: String((e && e.message) || e), code: e && e.code, ms: Date.now() - window.__pkSafAt }; });
  return { started: true, hasPickFiles: typeof P.pickFiles, vis: document.visibilityState, focus: document.hasFocus() };
})()
