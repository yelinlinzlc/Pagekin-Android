(async () => {
  const out = {};
  out.href = location.href;
  out.title = document.title;
  out.readyState = document.readyState;
  out.hasFocus = document.hasFocus();
  out.visibility = document.visibilityState;
  out.aiNovelAPI = typeof window.aiNovelAPI;
  out.apiKeys = window.aiNovelAPI ? Object.keys(window.aiNovelAPI) : null;
  out.capacitor = typeof window.Capacitor !== 'undefined';
  out.plugins = window.Capacitor && window.Capacitor.Plugins ? Object.keys(window.Capacitor.Plugins) : null;
  out.isNativePlatform = window.Capacitor && window.Capacitor.isNativePlatform ? window.Capacitor.isNativePlatform() : null;
  out.getPlatform = window.Capacitor && window.Capacitor.getPlatform ? window.Capacitor.getPlatform() : null;
  out.inner = [innerWidth, innerHeight, devicePixelRatio];
  out.outer = [outerWidth, outerHeight];
  out.screen = [screen.width, screen.height, screen.availWidth, screen.availHeight];
  out.visualViewport = window.visualViewport ? { w: visualViewport.width, h: visualViewport.height, top: visualViewport.offsetTop, left: visualViewport.offsetLeft, scale: visualViewport.scale } : null;
  out.bodyClient = [document.documentElement.clientWidth, document.documentElement.clientHeight];
  out.compat = typeof window.__pkCompat !== 'undefined' ? Object.keys(window.__pkCompat || {}) : undefined;
  out.globals = Object.keys(window).filter((k) => /^__pk|pagekin|aiNovel/i.test(k)).slice(0, 40);
  out.bodyText = document.body.innerText.slice(0, 400);
  return out;
})()
