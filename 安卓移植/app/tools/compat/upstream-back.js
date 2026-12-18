/* 书童 Pagekin · P1-10 部署层返回键分层适配（window.__pkBack；不改上游 src/）
 *
 * bridge-shim.js 的 App backButton 监听在收到系统返回键时先调用 window.__pkBack()：
 *   - 返回 true：本次返回键已在 Web 层处理（bridge-shim 记录 handledInApp，不退出应用）
 *   - 返回 false / 未定义：原生兜底退出应用（App.exitApp()）
 * 原型 UI 以前由原型 app.js 提供 __pkBack；上游 React 应用没有该钩子，这里按上游 DOM 语义补齐：
 *   1) 菜单 / Radix 弹层打开 → Escape 关闭
 *   2) 模态对话框 [role="dialog"] → Escape（Radix Dialog 监听 document keydown）
 *   3) 移动底部抽屉 .pk-m-sheet → 点 .pk-m-sheet-scrim 关闭
 *   4) 侧页 .pi-sheet（运行侧页等）→ 点「收起/关闭」按钮
 *   5) 非书房根页（工作区 / 设置）→ 点移动顶栏带 aria-label 返回* 的返回按钮
 *   6) 书房根页 → false（交还 bridge-shim 退出应用）
 */
(function (win) {
  'use strict';
  var doc = win.document;

  function pressEscape(target) {
    try {
      var opts = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
      (target || doc.activeElement || doc.body || doc).dispatchEvent(new win.KeyboardEvent('keydown', opts));
    } catch (_) {
      try { (target || doc).dispatchEvent(new win.Event('keydown')); } catch (__) {}
    }
  }
  function isVisible(el) {
    if (!el) return false;
    try {
      if (el.getAttribute('aria-hidden') === 'true') return false;
      var r = el.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) return false;
      var cs = win.getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden';
    } catch (_) { return true; }
  }

  function closeTopmost() {
    // 1) 打开的菜单 / 弹出层
    var menus = doc.querySelectorAll('[role="menu"], [role="listbox"]');
    for (var i = 0; i < menus.length; i++) {
      if (isVisible(menus[i])) { pressEscape(menus[i]); return true; }
    }
    // 2) 模态对话框（new work / trash / danger confirm ...）
    var dialogs = doc.querySelectorAll('[role="dialog"], [role="alertdialog"]');
    for (var j = 0; j < dialogs.length; j++) {
      var d = dialogs[j];
      if (!isVisible(d)) continue;
      // 移动底部抽屉里的对话框内容？优先按对话框自身处理
      pressEscape(d);
      // 某些对话框不监听 Escape 时回退：点带 aria-label 关闭/取消的按钮
      return true;
    }
    // 3) 移动底部抽屉
    var scrim = doc.querySelector('.pk-m-sheet-scrim');
    if (scrim && isVisible(scrim)) { scrim.click(); return true; }
    // 4) 侧页（运行侧页 / 回收站等）
    var sheets = doc.querySelectorAll('.pi-sheet');
    for (var k = sheets.length - 1; k >= 0; k--) {
      var s = sheets[k];
      if (!isVisible(s)) continue;
      var btns = s.querySelectorAll('button');
      for (var b = 0; b < btns.length; b++) {
        var label = ((btns[b].innerText || '') + ' ' + (btns[b].getAttribute('aria-label') || '')).replace(/\s+/g, ' ');
        if (/收起|关闭|取消|close/i.test(label)) { btns[b].click(); return true; }
      }
      pressEscape(s);
      return true;
    }
    return false;
  }

  function goBackShell() {
    var shell = doc.querySelector('.stage-shell');
    if (!shell) return false;
    if (shell.getAttribute('data-mobile') !== 'true') return false;
    // 书房根页（页内品牌行承担顶栏）或隐藏顶栏时不处理 → 退出应用
    var topbar = shell.querySelector(':scope > .pk-m-topbar');
    if (!topbar || !isVisible(topbar)) return false;
    var back = topbar.querySelector('button[aria-label]');
    if (!back) return false;
    var aria = back.getAttribute('aria-label') || '';
    if (!/返回|back/i.test(aria)) return false;
    back.click();
    return true;
  }

  win.__pkBack = function () {
    try {
      if (closeTopmost()) return true;
      if (goBackShell()) return true;
      return false;
    } catch (_) {
      return false;
    }
  };
})(window);
