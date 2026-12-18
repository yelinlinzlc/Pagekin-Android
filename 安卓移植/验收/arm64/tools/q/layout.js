(async () => {
  const out = {};
  out.safeArea = window.__pkPlatform.getSafeAreaInfo();
  const root = document.documentElement;
  const rs = getComputedStyle(root);
  out.rootStyleVars = {};
  for (const k of ['--pk-inset-top', '--pk-inset-bottom', '--safe-top', '--safe-bottom', '--safe-left', '--safe-right']) {
    out.rootStyleVars[k] = rs.getPropertyValue(k).trim();
  }
  out.rootClass = root.className;
  out.bodyClass = document.body.className;
  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { sel, top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), right: +b.right.toFixed(1), h: +b.height.toFixed(1), w: +b.width.toFixed(1) };
  };
  out.rects = {
    libraryHome: rect('[data-library-home]'),
    header: rect('header'),
    topbar: rect('.stage-topbar, [data-mobile-topbar], .pk-mobile-topbar'),
    bottomNav: rect('nav'),
    body: rect('body'),
    rootEl: rect('#root'),
  };
  // 所有 position:fixed 元素（底部导航/顶栏等）
  out.fixedEls = [...document.querySelectorAll('body *')]
    .filter((el) => { const cs = getComputedStyle(el); return cs.position === 'fixed' && el.getBoundingClientRect().height > 0; })
    .slice(0, 20)
    .map((el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { tag: el.tagName, cls: String(el.className || '').slice(0, 60), top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), right: +b.right.toFixed(1), h: +b.height.toFixed(1), padTop: cs.paddingTop, padBottom: cs.paddingBottom, bg: cs.backgroundColor, z: cs.zIndex }; });
  // 最底部包含「书房/运行/设置」文字的导航容器
  const all = [...document.querySelectorAll('body *')];
  const navCand = all.map((el) => ({ el, b: el.getBoundingClientRect() })).filter((x) => x.b.bottom >= innerHeight - 1 && x.b.height > 30 && x.b.height < 120 && /书房/.test(x.el.innerText || '') && /设置/.test(x.el.innerText || '') && !/新建作品/.test(x.el.innerText || '')).slice(-4);
  out.bottomCandidates = navCand.map((x) => { const b = x.b; const cs = getComputedStyle(x.el); return { tag: x.el.tagName, cls: String(x.el.className || '').slice(0, 70), top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), h: +b.height.toFixed(1), padBottom: cs.paddingBottom, padTop: cs.paddingTop }; });
  // 底部文字节点（书房/运行/设置）的真实矩形
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const t = (n.textContent || '').trim();
    if (['书房', '运行', '设置'].includes(t)) {
      const r = document.createRange(); r.selectNodeContents(n);
      const b = r.getBoundingClientRect();
      if (b.bottom > innerHeight - 100) texts.push({ t, top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), right: +b.right.toFixed(1) });
    }
  }
  out.bottomNavTextRects = texts;
  // 顶部元素：包含「书童」的标题节点与搜索/设置按钮
  const topTexts = [];
  const w2 = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while ((n = w2.nextNode())) {
    const t = (n.textContent || '').trim();
    if (t === '书童' || t === 'Pagekin · 掌中书卷') {
      const r = document.createRange(); r.selectNodeContents(n);
      const b = r.getBoundingClientRect();
      if (b.top < 160) topTexts.push({ t, top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), right: +b.right.toFixed(1) });
    }
  }
  out.topTextRects = topTexts;
  out.buttonsTop = all.filter((el) => { const b = el.getBoundingClientRect(); return b.top < 130 && b.height >= 30 && b.height <= 70 && (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button'); }).slice(0, 8).map((el) => { const b = el.getBoundingClientRect(); return { aria: el.getAttribute('aria-label'), top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), right: +b.right.toFixed(1) }; });
  out.inner = { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, outerH: outerHeight };
  out.envSafe = (() => {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;top:0;left:0;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom);visibility:hidden';
    document.body.appendChild(d);
    const cs = getComputedStyle(d);
    const r = { top: cs.paddingTop, bottom: cs.paddingBottom };
    d.remove();
    return r;
  })();
  return out;
})()
