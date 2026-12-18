/* 书童 Pagekin · Android 设计原型 — 渲染、路由、事件与演示流程 */
(function () {
  const PK = window.PK;
  const { D, ROOTS, icon, esc, state: s } = PK;
  const { SCREENS, SHEETS, META } = window.PK_SCREENS;

  const timers = { gen: null, genEnd: null, fin: null, imp: null, kb: null, test: null, toast: [] };
  let lastScreen = null;
  let selectBuilt = false;

  const $ = sel => document.querySelector(sel);
  const app = () => $('#app');

  /* ---------------- 渲染 ---------------- */
  function render(opts) {
    opts = opts || {};
    const prevScroll = opts.keepScroll && lastScreen === s.screen && app().querySelector('.screen-body, .editor-scroll')
      ? app().querySelector('.screen-body, .editor-scroll').scrollTop : 0;
    const fn = SCREENS[s.screen] || SCREENS.library;
    app().innerHTML = fn();
    renderOverlay();
    updateChrome();
    const scroller = app().querySelector('.screen-body, .editor-scroll');
    if (scroller) scroller.scrollTop = opts.keepScroll ? prevScroll : 0;
    lastScreen = s.screen;
    if (s.screen === 'search') { const el = $('#search-input'); if (el) el.focus(); }
  }

  function renderOverlay() {
    const root = $('#overlay-root');
    if (!s.sheet || !SHEETS[s.sheet]) { root.innerHTML = ''; return; }
    root.innerHTML = SHEETS[s.sheet]();
  }

  function updateChrome() {
    const meta = META[s.screen] || { title: s.screen, phase: '', points: [] };
    const notes = $('#dev-notes');
    if (notes) {
      notes.innerHTML = `<span class="notes-phase">${esc(meta.phase || '设计原型')}</span><h4>${esc(meta.title)}</h4>${(meta.points || []).map(p => `<p>• ${p}</p>`).join('')}`;
    }
    if (!selectBuilt) {
      const sel = $('#screen-jump');
      if (sel) {
        sel.innerHTML = Object.keys(META).map(k => `<option value="${k}">${esc(META[k].title)}</option>`).join('');
        selectBuilt = true;
      }
    }
    const sel = $('#screen-jump');
    if (sel) sel.value = s.screen;
    const t = $('#theme-toggle-text'); if (t) t.textContent = s.theme === 'dark' ? '浅色' : '深色';
    const ti = $('#theme-toggle-ic'); if (ti) ti.innerHTML = icon(s.theme === 'dark' ? 'sun' : 'moon', 15);
  }

  function showToast(msg) {
    if (!msg) return;
    const root = $('#toast-root');
    root.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    root.appendChild(el);
    clearTimeout(timers.toast[0]);
    timers.toast[0] = setTimeout(() => {
      el.classList.add('is-out');
      setTimeout(() => { if (el.parentNode === root) root.removeChild(el); }, 220);
    }, 2250);
  }

  /* ---------------- 主题 ---------------- */
  function setTheme(theme) {
    s.theme = theme;
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#111113' : '#EEEDE8');
    try { localStorage.setItem('pk-prototype-theme', theme); } catch (e) { /* ignore */ }
    updateChrome();
  }

  /* ---------------- 路由 ---------------- */
  function cleanupOnLeave(from, to) {
    if (from === to) return;
    if (from === 'generating') {
      clearInterval(timers.gen); clearTimeout(timers.genEnd); timers.gen = timers.genEnd = null;
      if (s.writing) { s.writing = false; s.runActive = false; }
    }
    if (from === 'finalizing') { clearTimeout(timers.fin); timers.fin = null; if (s.runActive) { s.runActive = false; s.demoRun = false; } }
    if (from === 'import') { clearInterval(timers.imp); timers.imp = null; }
    if (from === 'knowledge') { clearInterval(timers.kb); timers.kb = null; }
  }

  function openRoot(target) {
    const from = s.screen;
    if (from === target) { s.sheet = null; render(); return; }
    if (ROOTS.includes(from)) {
      cleanupOnLeave(from, target);
      s.stack = [];
      s.screen = target; s.sheet = null; render(); return;
    }
    // 从作品页经运行胶囊等进入根页面：保留来源以便返回
    cleanupOnLeave(from, target);
    s.stack.push(from);
    s.screen = target; s.sheet = null; render();
  }

  function go(name, opts) {
    opts = opts || {};
    if (ROOTS.includes(name)) { openRoot(name); return; }
    const from = s.screen;
    if (!SCREENS[name]) return;
    if (from === name) { s.sheet = null; render(); return; }
    cleanupOnLeave(from, name);
    if (opts.dedupe) {
      const idx = s.stack.lastIndexOf(name);
      if (idx >= 0) s.stack.length = idx;
      else if (from && !ROOTS.includes(from)) s.stack.push(from);
    } else if (from) {
      s.stack.push(from);
    }
    s.screen = name; s.sheet = null; render();
  }

  function back() {
    if (s.sheet) { s.sheet = null; renderOverlay(); return; }
    if (s.stack.length) {
      const from = s.screen;
      const prev = s.stack.pop();
      cleanupOnLeave(from, prev);
      s.screen = prev;
      render();
      return;
    }
    if (!ROOTS.includes(s.screen)) openRoot('library');
  }

  function openSheet(name) {
    const tr = $('#toast-root'); if (tr) tr.innerHTML = '';
    s.sheet = name; renderOverlay();
  }
  function closeSheet() { s.sheet = null; renderOverlay(); }

  /* ---------------- 生成流程 ---------------- */
  function splitChunks(text) {
    const chunks = [];
    let i = 0;
    let seed = 7;
    while (i < text.length) {
      seed = (seed * 9301 + 49297) % 233280;
      const step = 3 + Math.floor((seed / 233280) * 4);
      chunks.push(text.slice(i, i + step));
      i += step;
    }
    return chunks;
  }

  function genTextHtml(text) {
    const paras = text.split('\n');
    return paras.map((p, i) => {
      const last = i === paras.length - 1;
      const content = esc(p);
      if (last) return `<p>${content}${s.writing ? '<span class="caret"></span>' : ''}${!p ? '<span class="caret"></span>' : ''}</p>`;
      return p ? `<p>${content}</p>` : '';
    }).join('');
  }

  function updateGeneratingDom() {
    const full = D.DRAFT_3.join('\n');
    const len = s.streamText.replace(/\s/g, '').length;
    const total = full.replace(/\s/g, '').length;
    const pct = Math.min(100, Math.round((s.streamText.length / full.length) * 100));
    const textEl = $('#gen-text');
    if (textEl) textEl.innerHTML = genTextHtml(s.streamText || '');
    const fill = $('#gen-fill'); if (fill) fill.style.width = pct + '%';
    const pctEl = $('#gen-pct'); if (pctEl) pctEl.textContent = pct + '%';
    const cnt = $('#gen-count'); if (cnt) cnt.textContent = len + ' 字';
    const st = $('#gen-status-text');
    if (st) st.textContent = pct < 12 ? '正在组装第 3 章上下文…' : (pct < 99 ? '正在写第 3 章 · 雾钟…' : '正在收尾…');
    if (s.streamText.length >= 60 && s.streamText.length < 70 && !s._ctxNoted) {
      s._ctxNoted = true;
    }
  }

  function startGenerating() {
    const n = s.viewChapter || 3;
    if (n !== 3) { showToast(`原型以第 3 章为完整演示；第 ${n} 章流程相同`); return; }
    const guide = $('#write-guide'); if (guide) s.writeGuide = guide.value;
    closeSheet();
    clearInterval(timers.gen); clearTimeout(timers.genEnd);
    s.writing = true; s.writeDone = false; s.streamText = ''; s._ctxNoted = false;
    s.runActive = true; s.demoRun = false;
    s.chapterPhase = 'review'; s.versionLabel = '草稿 v1'; s.isReopened = false;
    s.selectedFindings = { f1: true, f2: true, f3: false };
    s.revState = { r1: 'accepted', r2: 'accepted', r3: 'original' };
    s.revView = { r1: 'new', r2: 'new', r3: 'new' };
    go('generating');
    const full = D.DRAFT_3.join('\n');
    const chunks = splitChunks(full);
    timers.gen = setInterval(() => {
      if (s.screen !== 'generating') return;
      if (!chunks.length) { completeGenerating(full); return; }
      s.streamText += chunks.shift();
      updateGeneratingDom();
    }, 38);
  }

  function completeGenerating(full) {
    clearInterval(timers.gen); timers.gen = null;
    s.streamText = full; s.writing = false; s.writeDone = true;
    updateGeneratingDom();
    timers.genEnd = setTimeout(() => {
      if (s.screen !== 'generating') return;
      s.runActive = false; s.chapterPhase = 'review'; s.versionLabel = '草稿 v1';
      go('chapter', { dedupe: true });
      showToast('草稿已生成 · 可以审稿了');
    }, 620);
  }

  function stopGenerating() {
    clearInterval(timers.gen); clearTimeout(timers.genEnd); timers.gen = timers.genEnd = null;
    const wasWriting = s.writing;
    s.writing = false; s.runActive = false;
    if (s.screen === 'generating') {
      s.chapterPhase = 'review';
      if (s.streamText && s.streamText.length > 0) s.versionLabel = '草稿 v1';
      go('chapter', { dedupe: true });
      showToast(wasWriting ? '已停止生成，已写出的文字留在草稿里' : '已收起');
    }
  }

  /* ---------------- 定稿后处理 ---------------- */
  function updateFinalizeDom() {
    const steps = ['定稿正文写入知识库', '生成章节要点', '更新角色状态与关系'];
    const subs = ['第 3 章 雾钟 · 5 个片段', '供后续章节的“前文摘要”使用', '林岚、守塔人 · 冲突会进入待处理建议'];
    for (let i = 0; i < 3; i++) {
      const row = $('#fin-step-' + i);
      if (!row) continue;
      const done = i < s.finalizeStep;
      const doing = i === s.finalizeStep && s.finalizeStep < 3;
      row.classList.toggle('is-done', done);
      row.classList.toggle('is-doing', doing);
      row.querySelector('.st').innerHTML = done ? icon('check', 13, 2.6) : '';
    }
    const pct = Math.round((s.finalizeStep / 3) * 100);
    const fill = $('#fin-fill'); if (fill) fill.style.width = pct + '%';
    const pctEl = $('#fin-pct'); if (pctEl) pctEl.textContent = pct + '%';
    const title = $('#fin-title'); if (title) title.textContent = s.finalizeStep >= 3 ? '第 3 章已定稿' : '正在整理这一章…';
    const done = $('#fin-done'); if (done) done.classList.toggle('is-hidden', s.finalizeStep < 3);
    const actions = $('#fin-actions');
    if (actions) {
      actions.innerHTML = s.finalizeStep >= 3
        ? `<button class="btn btn--secondary" data-action="next-chapter">继续写第 4 章</button><button class="btn btn--primary" data-action="finish-finalize">回到正文 ${icon('arrow-right', 16)}</button>`
        : `<button class="btn btn--secondary btn--block" data-action="toast" data-msg="可以先离开，完成后会通知你">转到后台</button>`;
    }
    const head = $('#fin-head');
    if (head) {
      head.style.color = s.finalizeStep >= 3 ? 'var(--ok)' : '';
      head.innerHTML = s.finalizeStep >= 3 ? `${icon('badge-check', 16)} 三步全部完成` : `${icon('loader-circle', 16)} 正在处理`;
    }
  }

  function startFinalize() {
    s.finalizeStep = 0;
    clearTimeout(timers.fin);
    const tick = n => {
      s.finalizeStep = n;
      if (s.screen === 'finalizing') updateFinalizeDom();
      if (n < 3) timers.fin = setTimeout(() => tick(n + 1), n === 0 ? 950 : 1150);
      else { s.runActive = false; s.demoRun = false; }
    };
    timers.fin = setTimeout(() => tick(1), 950);
  }

  /* ---------------- 导入流程 ---------------- */
  function updateImportDom() {
    const body = $('#imp-body'); if (body) body.innerHTML = importProgressHtml();
    if (s.importDone) {
      // 完成后整页重绘，让底部按钮变为「完成」
      clearInterval(timers.imp); timers.imp = null;
      if (s.screen === 'import') render({ keepScroll: false });
    }
  }
  function importProgressHtml() {
    // 复用 screens.js 的渲染：通过临时切换不可行，因此在此重写核心片段（与 screens.js importStepBody 第 5 步保持一致）
    if (s.importDone) {
      return `<div class="card tc" style="padding:24px 16px"><div style="width:52px;height:52px;border-radius:50%;background:var(--ok-soft);color:var(--ok);display:grid;place-items:center;margin:0 auto 10px">${icon('check', 26, 2.2)}</div><div class="title" style="font-size:19px">导入完成</div><div class="sub mt-4">${s.importPurpose === 'reference' ? '拆解结果已收进知识库的「拆书」，不会进入正文。' : '48 章已按章节号导入为定稿，可以继续写下一章了。'}</div></div><div class="mt-12 stack--sm"><div class="check-row is-done"><span class="st">${icon('check', 13, 2.6)}</span><div class="grow"><b>已拆解 48 章</b><small>${s.importPurpose === 'reference' ? '结构 · 文风 · 章节蓝图 · 仿写约束' : '按章节号写入定稿'}</small></div></div><div class="check-row is-done"><span class="st">${icon('check', 13, 2.6)}</span><div class="grow"><b>${s.importPurpose === 'reference' ? '拆解结果已保存 4 项' : '反推结果只补空白'}</b><small>${s.importPurpose === 'reference' ? '只进知识库与拆解结果' : '冲突项已列入待处理建议'}</small></div></div><div class="check-row is-done"><span class="st">${icon('check', 13, 2.6)}</span><div class="grow"><b>没有改动你的正文</b><small>已提交的批次不会重做</small></div></div></div>`;
    }
    const pct = s.importProgress;
    const doneCh = Math.min(48, Math.round(48 * pct / 100));
    return `<div class="step-label">第 5 步 / 共 5 步 · 导入中</div><div class="card"><div class="row-between"><div class="row-center">${icon('loader-circle', 16)} <b>${s.importPurpose === 'reference' ? '正在拆解' : '正在导入'} 第 ${doneCh} / 48 章</b></div><span class="num" style="font-size:20px">${pct}%</span></div><div class="progress mt-12"><i style="width:${pct}%"></i></div><div class="caption mt-8">${pct < 100 ? '正在解析章节并写入本地数据库…' : '收尾中：保存回执与结果…'}</div></div><div class="note-line note-line--accent mt-12">${icon('info', 14)}<span>已提交的批次不会重做；中断或取消后可以点「继续导入」接着跑。</span></div><div class="note-line mt-12">${icon('bell', 14)}<span>可以切到后台，进度会显示在通知栏；完成后通知你。</span></div>`;
  }
  function startImportTimer() {
    clearInterval(timers.imp);
    s.importProgress = 0; s.importDone = false;
    timers.imp = setInterval(() => {
      if (s.screen !== 'import') return;
      const inc = 2.5 + ((s.importProgress * 7) % 4);
      s.importProgress = Math.min(100, +(s.importProgress + inc).toFixed(1));
      if (s.importProgress >= 100) { s.importProgress = 100; s.importDone = true; updateImportDom(); showToast('导入完成'); }
      else { const body = $('#imp-body'); if (body) body.innerHTML = importProgressHtml(); }
    }, 130);
  }

  /* ---------------- 知识库重建 ---------------- */
  function startKbTimer() {
    clearInterval(timers.kb);
    timers.kb = setInterval(() => {
      if (!s.kbBuilding) { clearInterval(timers.kb); return; }
      if (s.screen !== 'knowledge') return;
      s.kbProgress = Math.min(100, s.kbProgress + 2);
      if (s.kbProgress >= 100) {
        s.kbProgress = 100; s.kbBuilding = false; clearInterval(timers.kb);
        render({ keepScroll: true }); showToast('向量索引已建好');
      } else if (s.screen === 'knowledge') {
        render({ keepScroll: true });
      }
    }, 420);
  }

  /* ---------------- 事件 ---------------- */
  function handleGo(el) {
    const target = el.dataset.go;
    if (el.dataset.chapter) s.viewChapter = Number(el.dataset.chapter);
    if (ROOTS.includes(target)) openRoot(target);
    else go(target);
  }

  function handleAction(name, el) {
    const d = el.dataset || {};
    switch (name) {
      case 'toast': showToast(d.msg || ''); break;
      case 'np-chip': {
        const box = el.parentElement;
        box.querySelectorAll('.chip').forEach(c => { c.classList.remove('chip--active'); c.classList.add('chip--outline'); });
        el.classList.add('chip--active'); el.classList.remove('chip--outline');
        break;
      }
      case 'create-project': showToast('已创建作品（原型演示进入《灯塔》）'); go('setup'); break;
      case 'open-cast': s.archTab = 'cast'; go('architecture'); break;
      case 'open-char': s.charId = d.char || 'linlan'; s.charTab = 'status'; closeSheetSilent(); go('character'); break;
      case 'arch-tab': s.archTab = d.val; render({ keepScroll: false }); break;
      case 'arch-next': {
        const order = ['premise', 'cast', 'world', 'outline'];
        const i = order.indexOf(s.archTab);
        if (i >= order.length - 1) { go('blueprint'); }
        else { s.archTab = order[i + 1]; render(); }
        break;
      }
      case 'char-tab': s.charTab = d.val; render(); break;
      case 'suggest-act': {
        s.suggestResolved = true; render();
        showToast(d.val === 'keep' ? '已保留原设定' : d.val === 'later' ? '已放到以后再说' : '已采用建议：关系更新为「谨慎的信任」');
        break;
      }
      case 'write-model': s.writeModel = d.val; renderOverlay(); break;
      case 'thread-delay': {
        if (d.val === 'undo') { s.threadDelayed = null; showToast('已撤销延后'); }
        else { s.threadDelayed = Number(d.val); showToast(`已把到期线索延后到第 ${3 + s.threadDelayed} 章`); }
        renderOverlay();
        break;
      }
      case 'start-writing': {
        const n = s.viewChapter || 3;
        if (n !== 3) { showToast(`原型以第 3 章为完整演示；第 ${n} 章流程相同`); closeSheet(); break; }
        const guide = $('#write-guide'); if (guide) s.writeGuide = guide.value;
        startGenerating();
        break;
      }
      case 'stop-generating': stopGenerating(); break;
      case 'toggle-finding': {
        const id = d.id;
        s.selectedFindings[id] = !s.selectedFindings[id];
        render({ keepScroll: true });
        break;
      }
      case 'start-revision': {
        if (selectedCount() === 0) return;
        s.chapterPhase = 'revision';
        go('revision');
        break;
      }
      case 'rev-view': s.revView[d.id] = d.val; render({ keepScroll: true }); break;
      case 'rev-decide': {
        s.revState[d.id] = d.val;
        render({ keepScroll: true });
        break;
      }
      case 'finish-revision': {
        const acc = acceptedCount();
        if (acc === 0) return;
        s.chapterPhase = 'revised';
        go('chapter', { dedupe: true });
        showToast(`修稿完成：采用 ${acc} 段，可以定稿了`);
        break;
      }
      case 'annotate-unify': closeSheetSilent(); go('annotation-diff'); break;
      case 'finish-annotation': {
        s.versionLabel = '草稿 v2';
        go('chapter', { dedupe: true });
        showToast('已接受全部批注修改，草稿更新为 草稿 v2');
        break;
      }
      case 'annotations-history': closeSheetSilent(); go('versions'); break;
      case 'confirm-finalize': {
        closeSheetSilent();
        s.runActive = true; s.demoRun = false; s.finalizeStep = 0;
        go('finalizing');
        startFinalize();
        break;
      }
      case 'finish-finalize': {
        clearTimeout(timers.fin); timers.fin = null;
        s.chapterPhase = 'final'; s.runActive = false; s.finalizeStep = 0;
        go('chapter', { dedupe: true });
        showToast('第 3 章已定稿并完成整理');
        break;
      }
      case 'next-chapter': {
        clearTimeout(timers.fin); timers.fin = null;
        s.chapterPhase = 'final'; s.runActive = false; s.finalizeStep = 0; s.viewChapter = 4;
        go('blueprint-chapter', { dedupe: true });
        showToast('第 3 章已定稿 · 继续写第 4 章');
        break;
      }
      case 'goto-chapter-4': s.viewChapter = 4; go('blueprint-chapter'); break;
      case 'reopen-confirm': {
        s.isReopened = true; s.versionLabel = '重开稿 v1'; s.chapterPhase = 'review';
        s.selectedFindings = { f1: true, f2: true, f3: false };
        go('chapter', { dedupe: true });
        showToast('已复制为重开稿，原定稿保留在版本历史');
        break;
      }
      case 'find-next': s.findIndex = (s.findIndex % s.findTotal) + 1; renderOverlay(); break;
      case 'find-prev': s.findIndex = ((s.findIndex - 2 + s.findTotal) % s.findTotal) + 1; renderOverlay(); break;
      case 'find-replace-one': closeSheetSilent(); showToast('已替换 1 处（原型示意）'); break;
      case 'find-replace-all': closeSheetSilent(); showToast('已替换 3 处，可用撤销恢复（原型示意）'); break;
      case 'export-kind': closeSheetSilent(); showToast(d.msg || '已开始导出'); break;
      case 'confirm-trash': closeSheetSilent(); showToast('已彻底删除（原型示意）'); break;
      case 'plot-filter': s.plotFilter = d.val; render({ keepScroll: true }); break;
      case 'kb-filter': s.kbFilter = d.val; render({ keepScroll: true }); break;
      case 'kb-stop': s.kbBuilding = false; clearInterval(timers.kb); render({ keepScroll: true }); showToast('已停止重建，进度已保存'); break;
      case 'kb-continue': {
        if (s.kbProgress >= 100) s.kbProgress = 0;
        s.kbBuilding = true; render({ keepScroll: true }); showToast('继续补建剩余片段'); startKbTimer(); break;
      }
      case 'model-test': {
        s.modelTest = 'testing'; render({ keepScroll: true });
        clearTimeout(timers.test);
        timers.test = setTimeout(() => {
          s.modelTest = 'ok';
          if (s.screen === 'model-form') render({ keepScroll: true });
          showToast('连接成功 · 延迟 612 ms');
        }, 950);
        break;
      }
      case 'provider': s.provider = d.val; render({ keepScroll: true }); break;
      case 'save-model': showToast('模型已保存' + (s.provider === 'ollama' ? '（局域网地址）' : '')); back(); break;
      case 'toggle-notify': s.notify = !s.notify; render({ keepScroll: true }); showToast(s.notify ? '已开启后台通知' : '已关闭后台通知'); break;
      case 'set-theme': {
        s.themeChoice = d.val;
        setTheme(d.val === 'dark' ? 'dark' : 'light');
        render({ keepScroll: true });
        showToast(d.val === 'follow' ? '已跟随系统主题（原型演示为浅色）' : d.val === 'dark' ? '已切换深色主题' : '已切换浅色主题');
        break;
      }
      case 'toggle-participate': s.participate = !s.participate; render({ keepScroll: true }); showToast(s.participate ? '已参与改进计划，可随时退出' : '已退出改进计划'); break;
      case 'update-install': showToast('开始下载 1.5.7（原型示意）'); break;
      case 'run-tab': s.runTab = d.val; render(); break;
      case 'cancel-run': s.demoRun = false; s.runActive = false; clearInterval(timers.gen); if (s.writing) { s.writing = false; } render(); showToast('已取消任务 · 已写出的内容保存在恢复卡片'); break;
      case 'recovery-use': s.recoveryUsed = true; s.recoveryDismissed = true; render({ keepScroll: true }); showToast('已采用恢复内容为第 3 章草稿'); break;
      case 'recovery-copy': showToast('已复制恢复内容（原型示意）'); break;
      case 'recovery-dismiss': s.recoveryDismissed = true; render({ keepScroll: true }); showToast('已忽略这次恢复内容'); break;
      case 'copy-diag': showToast('诊断信息已复制（原型示意）'); break;
      case 'batch-inc': if (s.batchEnd - s.batchStart + 1 < 10 && s.batchEnd < 12) { s.batchEnd++; render({ keepScroll: true }); } break;
      case 'batch-dec': if (s.batchEnd > s.batchStart) { s.batchEnd--; render({ keepScroll: true }); } break;
      case 'batch-pause': case 'batch-pause-text': s.batchPaused = !s.batchPaused; render({ keepScroll: true }); showToast(s.batchPaused ? '已暂停批量创作 · 当前章完成后停下' : '已继续批量创作'); break;
      case 'import-next': s.importStep = Math.min(4, Math.max(1, s.importStep) + 1); render(); break;
      case 'import-prev': s.importStep = Math.max(1, s.importStep - 1); render(); break;
      case 'import-purpose': s.importPurpose = d.val; render(); break;
      case 'import-opt': s.importOptions[d.key] = !s.importOptions[d.key]; render({ keepScroll: true }); break;
      case 'start-import': s.importStep = 5; s.importProgress = 0; s.importDone = false; render(); startImportTimer(); break;
      case 'cancel-import': clearInterval(timers.imp); timers.imp = null; s.importStep = 4; s.importProgress = 0; render(); showToast('已停止导入；已提交的批次会保留，下次可以继续'); break;
      case 'finish-import': {
        const purpose = s.importPurpose;
        s.importStep = 1; s.importProgress = 0; s.importDone = false; s.importPurpose = 'reference';
        if (purpose === 'reference') { go('knowledge', { dedupe: true }); showToast('拆解结果已收进知识库'); }
        else { go('blueprint'); showToast('原稿已导入为定稿'); }
        break;
      }
      case 'version-compare': showToast('打开版本对比（原型示意）'); break;
      case 'version-restore': showToast('已回退成一份新草稿（原型示意）'); break;
      case 'trash-restore': showToast('已恢复到原章节位置（原型示意）'); break;
      default: console.warn('[prototype] unhandled action', name);
    }
  }

  function selectedCount() { return Object.values(s.selectedFindings).filter(Boolean).length; }
  function acceptedCount() { return Object.values(s.revState).filter(v => v === 'accepted').length; }
  function closeSheetSilent() { s.sheet = null; }

  function onClick(e) {
    const t = e.target.closest('[data-scrim], [data-back], [data-close-sheet], [data-action], [data-sheet], [data-go]');
    if (!t) return;
    if (t.hasAttribute('data-scrim')) { if (e.target === t) closeSheet(); return; }
    if (t.hasAttribute('data-close-sheet')) { closeSheet(); return; }
    if (t.hasAttribute('data-action')) { handleAction(t.dataset.action, t); return; }
    if (t.hasAttribute('data-back')) { back(); return; }
    if (t.hasAttribute('data-sheet')) { openSheet(t.dataset.sheet); return; }
    if (t.hasAttribute('data-go')) { handleGo(t); return; }
  }

  function onInput(e) {
    if (e.target && e.target.id === 'search-input') s.searchQuery = e.target.value;
    if (e.target && e.target.id === 'write-guide') s.writeGuide = e.target.value;
  }

  function onKeydown(e) {
    if (e.key === 'Escape') {
      if (s.sheet) { closeSheet(); }
      else back();
    }
  }

  function init() {
    let savedTheme = 'light';
    try { savedTheme = localStorage.getItem('pk-prototype-theme') || 'light'; } catch (err) { /* ignore */ }
    s.themeChoice = savedTheme === 'dark' ? 'dark' : 'light';
    setTheme(savedTheme === 'dark' ? 'dark' : 'light');
    s.viewChapter = 3;

    document.addEventListener('click', onClick);
    document.addEventListener('input', onInput);
    document.addEventListener('keydown', onKeydown);

    const jump = $('#screen-jump');
    if (jump) jump.addEventListener('change', () => {
      const target = jump.value;
      if (target === s.screen) return;
      if (ROOTS.includes(target)) openRoot(target); else go(target);
    });
    const themeBtn = $('#theme-toggle');
    if (themeBtn) themeBtn.addEventListener('click', () => {
      const next = s.theme === 'dark' ? 'light' : 'dark';
      s.themeChoice = next; setTheme(next); render({ keepScroll: true });
    });
    const restart = $('#restart-demo');
    if (restart) restart.addEventListener('click', () => { location.reload(); });

    render();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
