/*
 * 书童 Pagekin — 移动端原生 <select> → 纸墨风格底部抽屉（部署层兼容脚本，不改上游 src/）
 *
 * 背景：Android WebView 的原生 select 弹窗是深灰底 + 单选圆点，与纸墨界面割裂。
 * 方案：仅在移动壳（.stage-shell[data-mobile="true"]）捕获用户对任意 <select> 的触摸/鼠标/键盘操作，
 *       阻止原生弹窗，改开与设置页选择器同款的 MobileSheet 风格底部抽屉（分组/选中态/勾选/禁用态/长列表滚动）。
 *       选中后经 HTMLSelectElement.prototype.value setter + input/change 事件回写，兼容 React 受控与非受控 select。
 * - 桌面（无 data-mobile）不拦截，原生 select 行为零回归。
 * - 设置页自身的 .stage-set-pages 由 React SettingsPagePicker 处理，这里跳过。
 * - multiple / disabled / data-pk-native-select="true" 保持原生；程序化 dispatchEvent('change') 不经过这里（e2e 兼容）。
 * - 所有文本用 textContent 写入，避免把模型名/章节名等当 HTML 注入。
 */
(function (win) {
  'use strict';
  var doc = win.document;
  if (!doc || !win.HTMLSelectElement || !win.Event) return;

  var SHEET_CLASS = 'pk-select-sheet';
  var active = null; // { scrim, sheet, select, previousFocus, prevHtmlOverflow, prevBodyOverflow, onKey, drag }
  var lastOpenAt = 0;
  var titleSeq = 0;
  var SUPPORTED_KEYS = { Enter: 1, ' ': 1, ArrowDown: 1, ArrowUp: 1 };

  function pick(zh, en, ja) {
    var lang = String(doc.documentElement.lang || '').toLowerCase();
    if (lang.indexOf('en') === 0) return en;
    if (lang.indexOf('ja') === 0) return ja;
    return zh;
  }

  function mobileShell() {
    return doc.querySelector('.paper-ink.stage-shell[data-mobile="true"]') || doc.querySelector('.stage-shell[data-mobile="true"]');
  }

  function textOf(el) {
    return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  function shortLabel(el) {
    var t = textOf(el).replace(/[＊*:：]\s*$/, '').trim();
    return t && t.length <= 36 ? t : '';
  }

  function skipSelect(select) {
    if (!select || select.tagName !== 'SELECT') return true;
    if (select.disabled || select.multiple) return true;
    if (select.getAttribute('data-pk-native-select') === 'true') return true;
    if (select.classList && (select.classList.contains('stage-set-pages') || select.closest('.stage-set-pages-wrap'))) return true;
    var style;
    try { style = win.getComputedStyle(select); } catch (_) { style = null; }
    if (style && (style.pointerEvents === 'none' || style.display === 'none' || style.visibility === 'hidden')) return true;
    return false;
  }

  function deriveTitle(select) {
    var aria = select.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim().slice(0, 48);
    var labelledby = select.getAttribute('aria-labelledby');
    if (labelledby) {
      var parts = labelledby.trim().split(/\s+/);
      for (var i = 0; i < parts.length; i++) {
        var byId = doc.getElementById(parts[i]);
        var byText = shortLabel(byId);
        if (byText) return byText;
      }
    }
    if (select.labels && select.labels.length) {
      var labText = shortLabel(select.labels[0]);
      if (labText) return labText;
    }
    if (select.id) {
      var labels = doc.querySelectorAll('label[for]');
      for (var j = 0; j < labels.length; j++) {
        if (labels[j].getAttribute('for') === select.id) {
          var forText = shortLabel(labels[j]);
          if (forText) return forText;
        }
      }
    }
    var parent = select.parentElement;
    if (parent) {
      var kids = parent.children;
      for (var k = 0; k < kids.length; k++) {
        var kid = kids[k];
        if (kid === select) break;
        if (/^(LABEL|LEGEND)$/.test(kid.tagName)) {
          var own = shortLabel(kid);
          if (own) return own;
        }
      }
    }
    var prev = select.previousElementSibling;
    while (prev) {
      if (/^(LABEL|LEGEND|P|SPAN)$/.test(prev.tagName)) {
        var prevText = shortLabel(prev);
        if (prevText) return prevText;
      } else if (prev.tagName === 'DIV') {
        var inner = prev.querySelector('label, legend, span, p');
        var innerText = shortLabel(inner);
        if (innerText) return innerText;
      }
      prev = prev.previousElementSibling;
    }
    var custom = select.getAttribute('data-pk-select-title') || select.getAttribute('title');
    if (custom && custom.trim()) return custom.trim().slice(0, 48);
    return pick('请选择', 'Select', '選択');
  }

  function collectGroups(select) {
    var groups = [];
    var loose = [];
    function flushLoose() {
      if (loose.length) {
        groups.push({ label: '', options: loose });
        loose = [];
      }
    }
    var children = select.children;
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (child.tagName === 'OPTGROUP') {
        flushLoose();
        var opts = [];
        for (var j = 0; j < child.children.length; j++) {
          if (child.children[j].tagName === 'OPTION') opts.push(child.children[j]);
        }
        if (opts.length) {
          groups.push({
            label: String(child.label || child.getAttribute('label') || '').replace(/\s+/g, ' ').trim(),
            disabled: !!child.disabled,
            options: opts,
          });
        }
      } else if (child.tagName === 'OPTION') {
        loose.push(child);
      }
    }
    flushLoose();
    return groups;
  }

  function optionLabel(option) {
    var t = String(option.textContent || '').replace(/\s+/g, ' ').trim();
    return t || option.value || '—';
  }

  function makeCheckIcon() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'pk-set-pages-item-check');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var path = doc.createElementNS(ns, 'path');
    path.setAttribute('d', 'M20 6 9 17l-5-5');
    svg.appendChild(path);
    return svg;
  }

  function makeCloseIcon() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.75');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var p1 = doc.createElementNS(ns, 'path');
    p1.setAttribute('d', 'M18 6 6 18');
    var p2 = doc.createElementNS(ns, 'path');
    p2.setAttribute('d', 'm6 6 12 12');
    svg.appendChild(p1);
    svg.appendChild(p2);
    return svg;
  }

  function applyValue(select, value) {
    var setter = null;
    try { setter = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value').set; } catch (_) { setter = null; }
    try {
      if (setter) setter.call(select, value);
      else select.value = value;
    } catch (_) {
      try { select.value = value; } catch (__) {}
    }
    try { select.dispatchEvent(new win.Event('input', { bubbles: true })); } catch (_) {}
    try { select.dispatchEvent(new win.Event('change', { bubbles: true })); } catch (_) {}
  }

  function closePicker(restoreFocus) {
    if (!active) return;
    var cur = active;
    active = null;
    try { doc.removeEventListener('keydown', cur.onKey, true); } catch (_) {}
    try { if (cur.scrim && cur.scrim.parentNode) cur.scrim.parentNode.removeChild(cur.scrim); } catch (_) {}
    try {
      doc.documentElement.style.overflow = cur.prevHtmlOverflow;
      doc.body.style.overflow = cur.prevBodyOverflow;
    } catch (_) {}
    if (restoreFocus && cur.previousFocus && cur.previousFocus.isConnected && typeof cur.previousFocus.focus === 'function') {
      try { cur.previousFocus.focus({ preventScroll: true }); } catch (_) { try { cur.previousFocus.focus(); } catch (__) {} }
    }
  }

  function chooseOption(option) {
    if (!active || !option || option.disabled) return;
    var select = active.select;
    var value = option.value;
    var ownerGroup = option.parentElement;
    if (ownerGroup && ownerGroup.tagName === 'OPTGROUP' && ownerGroup.disabled) return;
    closePicker(false);
    applyValue(select, value);
  }

  function openPicker(select) {
    if (active) closePicker(false);
    if (skipSelect(select)) return;
    var shell = mobileShell();
    if (!shell) return;
    var groups = collectGroups(select);
    if (!groups.length) return;

    titleSeq += 1;
    var titleId = 'pk-select-sheet-title-' + titleSeq;
    var closeLabel = pick('关闭', 'Close', '閉じる');
    var scrim = doc.createElement('div');
    scrim.className = 'pk-m-sheet-scrim';
    scrim.setAttribute('data-pk-sheet-scrim', '');
    scrim.setAttribute('data-pk-select-scrim', '');

    var sheet = doc.createElement('div');
    sheet.className = 'pk-m-sheet pk-set-pages-sheet ' + SHEET_CLASS;
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-labelledby', titleId);
    sheet.setAttribute('tabindex', '-1');

    var grab = doc.createElement('div');
    grab.className = 'pk-m-sheet-grab';
    var handle = doc.createElement('div');
    handle.className = 'pk-m-sheet-handle';
    handle.setAttribute('aria-hidden', 'true');
    var head = doc.createElement('div');
    head.className = 'pk-m-sheet-head';
    var headMain = doc.createElement('div');
    headMain.className = 'pk-m-sheet-head-main';
    var titleEl = doc.createElement('h2');
    titleEl.id = titleId;
    titleEl.className = 'pk-m-sheet-title';
    titleEl.textContent = deriveTitle(select);
    headMain.appendChild(titleEl);
    var closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'pk-m-iconbtn pk-m-sheet-close';
    closeBtn.setAttribute('aria-label', closeLabel);
    closeBtn.appendChild(makeCloseIcon());
    closeBtn.addEventListener('click', function () { closePicker(true); });
    head.appendChild(headMain);
    head.appendChild(closeBtn);
    grab.appendChild(handle);
    grab.appendChild(head);

    var body = doc.createElement('div');
    body.className = 'pk-m-sheet-body pk-set-pages-sheet-body';
    var groupsWrap = doc.createElement('div');
    groupsWrap.className = 'pk-set-pages-groups';

    var currentValue = select.value;
    groups.forEach(function (group) {
      var section = doc.createElement('section');
      section.className = 'pk-set-pages-group';
      if (group.label) {
        section.setAttribute('aria-label', group.label);
        var h3 = doc.createElement('h3');
        h3.className = 'pk-set-pages-group-title';
        h3.textContent = group.label;
        section.appendChild(h3);
      }
      var list = doc.createElement('div');
      list.className = 'pk-set-pages-list';
      group.options.forEach(function (option) {
        var btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'pk-set-pages-item';
        var selected = option.selected || (option.value === currentValue && option.index === select.selectedIndex);
        if (selected) {
          btn.setAttribute('data-current', '');
          btn.setAttribute('aria-current', 'true');
        }
        if (option.disabled || group.disabled) {
          btn.disabled = true;
          btn.setAttribute('aria-disabled', 'true');
        }
        var name = doc.createElement('span');
        name.className = 'pk-set-pages-item-name';
        name.textContent = optionLabel(option);
        btn.appendChild(name);
        if (selected) btn.appendChild(makeCheckIcon());
        btn.addEventListener('click', function () { chooseOption(option); });
        list.appendChild(btn);
      });
      section.appendChild(list);
      groupsWrap.appendChild(section);
    });
    body.appendChild(groupsWrap);
    sheet.appendChild(grab);
    sheet.appendChild(body);
    scrim.appendChild(sheet);

    var onScrimClick = function (event) {
      if (event.target === scrim) closePicker(true);
    };
    scrim.addEventListener('click', onScrimClick);

    var onKey = function (event) {
      if (event.key === 'Escape') {
        if (event.defaultPrevented || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        closePicker(true);
        return;
      }
      if (event.key !== 'Tab') return;
      var focusables = sheet.querySelectorAll('button:not([disabled])');
      if (!focusables.length) { event.preventDefault(); sheet.focus({ preventScroll: true }); return; }
      var first = focusables[0];
      var last = focusables[focusables.length - 1];
      var node = doc.activeElement;
      if (event.shiftKey) {
        if (node === first || node === sheet || !sheet.contains(node)) { event.preventDefault(); last.focus({ preventScroll: true }); }
      } else if (node === last || !sheet.contains(node)) {
        event.preventDefault(); first.focus({ preventScroll: true });
      }
    };
    doc.addEventListener('keydown', onKey, true);

    // 下拉手柄拖动关闭（与 MobileSheet 一致的手势）
    var drag = null;
    grab.addEventListener('pointerdown', function (event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      var target = event.target;
      if (target && target.closest && target.closest('button, a, input, select, textarea')) return;
      drag = { id: event.pointerId, startY: event.clientY, startTime: (win.performance && win.performance.now) ? win.performance.now() : Date.now(), dy: 0 };
      try { grab.setPointerCapture(event.pointerId); } catch (_) {}
    });
    grab.addEventListener('pointermove', function (event) {
      if (!drag || drag.id !== event.pointerId) return;
      var dy = Math.max(0, event.clientY - drag.startY);
      drag.dy = dy;
      sheet.style.transform = dy > 0 ? 'translateY(' + dy + 'px)' : '';
    });
    function endDrag(event, cancelled) {
      if (!drag || drag.id !== event.pointerId) return;
      var elapsed = Math.max(1, ((win.performance && win.performance.now) ? win.performance.now() : Date.now()) - drag.startTime);
      var dy = cancelled ? 0 : Math.max(0, event.clientY - drag.startY);
      var shouldClose = !cancelled && (dy > 96 || (dy > 24 && dy / elapsed > 0.8));
      drag = null;
      try { grab.releasePointerCapture(event.pointerId); } catch (_) {}
      sheet.style.transform = '';
      if (shouldClose) closePicker(true);
    }
    grab.addEventListener('pointerup', function (event) { endDrag(event, false); });
    grab.addEventListener('pointercancel', function (event) { endDrag(event, true); });

    var prevHtmlOverflow = doc.documentElement.style.overflow;
    var prevBodyOverflow = doc.body.style.overflow;
    doc.documentElement.style.overflow = 'hidden';
    doc.body.style.overflow = 'hidden';

    shell.appendChild(scrim);
    active = {
      scrim: scrim,
      sheet: sheet,
      select: select,
      previousFocus: doc.activeElement,
      prevHtmlOverflow: prevHtmlOverflow,
      prevBodyOverflow: prevBodyOverflow,
      onKey: onKey,
    };
    try { sheet.focus({ preventScroll: true }); } catch (_) { try { sheet.focus(); } catch (__) {} }
    // 让选中项滚入视野（长列表：模型/章节）
    try {
      var current = sheet.querySelector('.pk-set-pages-item[data-current]');
      if (current && typeof current.scrollIntoView === 'function') current.scrollIntoView({ block: 'nearest' });
    } catch (_) {}
  }

  function onUserOpenEvent(event) {
    var target = event.target;
    if (!target || target.tagName !== 'SELECT') return;
    if (!mobileShell()) return;
    var select = target;
    if (skipSelect(select)) return;
    if (event.type === 'mousedown' && event.button !== 0) return;
    if (event.cancelable) event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
    var now = Date.now();
    if (active || now - lastOpenAt < 450) return;
    lastOpenAt = now;
    openPicker(select);
  }

  function onKeyDown(event) {
    if (!SUPPORTED_KEYS[event.key]) return;
    var target = event.target;
    if (!target || target.tagName !== 'SELECT') return;
    if (!mobileShell() || skipSelect(target)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
    var now = Date.now();
    if (active || now - lastOpenAt < 450) return;
    lastOpenAt = now;
    openPicker(target);
  }

  // 捕获阶段阻断：pointerdown / touchstart / mousedown / click 任一触发即打开抽屉，其余同序列事件因 active/时间去重被吞掉
  doc.addEventListener('pointerdown', onUserOpenEvent, true);
  doc.addEventListener('touchstart', onUserOpenEvent, { capture: true, passive: false });
  doc.addEventListener('mousedown', onUserOpenEvent, true);
  doc.addEventListener('click', onUserOpenEvent, true);
  doc.addEventListener('keydown', onKeyDown, true);

  // 供 e2e / 调试使用（只读）
  win.__pkSelectSheet = {
    isOpen: function () { return !!active; },
    close: function () { closePicker(true); },
    titleOf: function (select) { return deriveTitle(select); },
  };
})(window);
