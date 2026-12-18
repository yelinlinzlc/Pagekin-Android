/* 书童 Pagekin · P1-10 部署层 WebView 104 兼容脚本（仅随 app/www 发布，不改上游 src/）
 * WebView 104 不支持 CSS :has()：上游移动书房用 :has(.stage-panel[data-page='library']) 隐藏重复的
 * 移动顶栏。这里用 MutationObserver 把同等条件映射为 .stage-shell[data-pk-lib-home='true']，
 * 由 compat/webview104.css 的 @supports not selector(:has(*)) 规则隐藏顶栏。
 * 支持 :has() 的浏览器不受影响（compat CSS 中相应规则不生效，该属性无害）。
 */
(function (win) {
  'use strict';
  // URL.canParse (Chrome 120+) / URL.parse (Chrome 126+)：上游 src/shared/model-url.ts、provider-presets.ts 使用；
  // WebView 104 无这些静态方法，打开「添加模型」表单/校验端点时会抛 TypeError。先补齐再运行 :has 兼容观察器。
  if (typeof win.URL === 'function') {
    if (typeof win.URL.canParse !== 'function') {
      win.URL.canParse = function (url, base) {
        try { new win.URL(url, base); return true; } catch (_) { return false; }
      };
    }
    if (typeof win.URL.parse !== 'function') {
      win.URL.parse = function (url, base) {
        try { return new win.URL(url, base); } catch (_) { return null; }
      };
    }
  }
  var doc = win.document;
  if (!doc || typeof win.MutationObserver !== 'function') return;

  function sync() {
    var shell = doc.querySelector('.stage-shell');
    if (!shell) return;
    var libPanel = shell.querySelector('.stage-panel[data-page="library"]');
    var want = !!libPanel && shell.getAttribute('data-mobile') === 'true';
    var has = shell.getAttribute('data-pk-lib-home') === 'true';
    if (want && !has) shell.setAttribute('data-pk-lib-home', 'true');
    else if (!want && has) shell.removeAttribute('data-pk-lib-home');
  }

  var scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    // 同步标记，避免返回键/UI 断言在 25ms 防抖窗口内读到空属性（sync 只写 data-pk-lib-home，不在 attributeFilter 内，不会自激）
    scheduled = false;
    sync();
  }
  function start() {
    sync();
    try {
      new win.MutationObserver(schedule).observe(doc.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-mobile', 'data-page', 'data-library', 'data-library-home'],
      });
    } catch (_) {}
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start);
  else start();
})(window);
