/* 书童 Pagekin · Android 设计原型 — 全部页面与浮层 */
(function () {
  const { D, icon, esc, state: s } = window.PK;
  const SCREENS = {};
  const SHEETS = {};
  const META = {};

  /* ============================================================
     共用组件
     ============================================================ */
  const STAGE_NAMES = { setup: '设定', architecture: '架构', blueprint: '蓝图', chapter: '正文' };

  function projectTopbar(stage, sub) {
    return `<header class="topbar">
      <button class="iconbtn" data-back aria-label="返回">${icon('arrow-left', 22)}</button>
      <div class="topbar-main"><div class="topbar-title">${esc(s.book)}</div><div class="topbar-sub">${esc(sub)}</div></div>
      <div class="topbar-actions">
        ${s.runActive ? `<button class="run-capsule" data-go="run">${icon('loader-circle', 13)} 写第 ${s.currentChapter} 章</button>` : ''}
        <button class="iconbtn" data-sheet="hub" aria-label="作品资料">${icon('layers', 20)}</button>
        <button class="iconbtn" data-sheet="work-menu" aria-label="作品菜单">${icon('more-horizontal', 22)}</button>
      </div>
    </header>${stageRail(stage)}`;
  }

  function plainTopbar(title, sub, opts) {
    opts = opts || {};
    return `<header class="topbar ${opts.cls || ''}">
      ${opts.noBack ? '' : `<button class="iconbtn" data-back aria-label="返回">${icon('arrow-left', 22)}</button>`}
      <div class="topbar-main"><div class="topbar-title">${esc(title)}</div>${sub ? `<div class="topbar-sub">${esc(sub)}</div>` : ''}</div>
      <div class="topbar-actions">${opts.right || ''}</div>
    </header>`;
  }

  function finalCount() { return s.chapterPhase === 'final' ? 3 : 2; }

  function stageRail(active) {
    const fc = finalCount();
    const items = [
      { id: 'setup', name: '设定', meta: '完成', done: true },
      { id: 'architecture', name: '架构', meta: '4/4', done: true },
      { id: 'blueprint', name: '蓝图', meta: '12/12 章', done: true },
      { id: 'chapter', name: '正文', meta: `${fc}/12 定稿`, done: false, ratio: fc / 12 },
    ];
    return `<nav class="stage-rail" aria-label="创作流程">${items.map(it => {
      const isActive = active === it.id;
      let cls = it.done ? 'is-done' : 'is-todo';
      if (isActive) cls = 'is-active';
      const ratio = isActive ? (it.ratio == null ? 1 : it.ratio) : '';
      const mark = (!isActive && it.done) ? icon('check', 13, 2.8) : '';
      return `<button class="stage-step ${cls}" style="${ratio !== '' ? '--ratio:' + ratio : ''}" data-go="${it.id}" ${isActive ? 'aria-current="step"' : ''}>
        <span class="stage-mark">${mark}</span><span class="stage-name">${it.name}</span><span class="stage-meta">${it.meta}</span>
      </button>`;
    }).join('')}</nav>`;
  }

  function bottomNav(active) {
    const hasBadge = s.runActive || s.demoRun;
    const item = (id, label, ic) => `<button class="nav-item ${active === id ? 'is-active' : ''}" data-go="${id}">
      <span class="nav-ic">${icon(ic, 21, active === id ? 2 : 1.75)}${id === 'run' && hasBadge ? '<i class="nav-badge nav-badge--pulse"></i>' : ''}</span>
      <span class="nav-label">${label}</span></button>`;
    return `<nav class="bottom-nav" aria-label="主导航">${item('library', '书房', 'book-open')}${item('run', '运行', 'activity')}${item('settings', '设置', 'settings')}</nav>`;
  }

  function cover(cls, title, badge, extra) {
    return `<span class="mini-cover ${cls}"><span>${title}</span>${badge ? `<span class="cov-badge">${badge}</span>` : ''}</span>`;
  }

  function noteLine(text, tone, ic) {
    return `<div class="note-line ${tone ? 'note-line--' + tone : ''}">${icon(ic || 'info', 14)}<span>${text}</span></div>`;
  }

  function phaseStatusChip(phase) {
    if (phase === 'final') return `<span class="chip chip--ok">定稿</span>`;
    if (phase === 'revision') return `<span class="chip chip--warn">待修稿</span>`;
    if (phase === 'revised') return `<span class="chip chip--warn">待定稿</span>`;
    return `<span class="chip chip--accent">待审稿</span>`;
  }

  function chapter3Paragraphs() {
    const p = D.DRAFT_3.slice();
    if (s.chapterPhase === 'revised' || s.chapterPhase === 'final') {
      if (s.revState.r1 === 'accepted') p[0] = p[0] + '她翻回前一页，潮位一栏和昨夜分毫不差。';
      if (s.revState.r2 === 'accepted') p[2] = p[2].replace('第七十三级', '第七十二级');
      if (s.revState.r3 === 'accepted') p[4] = p[4].replace('父亲的地图', '父亲留下的旧地图');
    }
    return p;
  }

  function c3words() { return chapter3Paragraphs().join('').replace(/\s/g, '').length; }
  function selectedFindingCount() { return Object.values(s.selectedFindings).filter(Boolean).length; }
  function acceptedRevCount() { return Object.values(s.revState).filter(v => v === 'accepted').length; }

  /* ============================================================
     书房
     ============================================================ */
  SCREENS.library = function () {
    const pct = Math.round((finalCount() / 12) * 100);
    return `<section class="screen">
      <header class="lib-top">
        <div class="brand-lockup"><span class="brand-mark" aria-hidden="true"></span>
          <div><div class="brand-word">书童</div><div class="brand-sub">Pagekin · 掌中书卷</div></div></div>
        <div class="row-center">
          <button class="iconbtn" data-go="search" aria-label="搜索作品、章节、角色">${icon('search', 21)}</button>
          <button class="iconbtn" data-go="settings" aria-label="设置">${icon('settings', 20)}</button>
        </div>
      </header>
      <div class="screen-body">
        <div class="lib-greeting">
          <div class="eyebrow">12 月 18 日 · 星期五 · 夜里起雾</div>
          <div class="display">今天写哪一部？</div>
        </div>

        <div class="continue-card">
          ${cover('cover--navy', '灯塔')}
          <div class="continue-main">
            <div class="continue-kicker">继续写作 · 正文</div>
            <div class="continue-title">第 3 章 · 雾钟</div>
            <div class="continue-meta">${s.chapterPhase === 'final' ? '已定稿 · 3 / 12 章' : (s.chapterPhase === 'revised' ? '待定稿 · ' : s.chapterPhase === 'revision' ? '待修稿 · ' : '待审稿 · ') + esc(s.versionLabel) + ' · ' + c3words() + ' 字'}</div>
            <div class="continue-progress"><div class="progress"><i style="width:${pct}%"></i></div><span>${finalCount()}/12 定稿</span></div>
            <div class="continue-actions">
              <button class="btn btn--primary btn--sm" data-go="chapter">继续写 ${icon('arrow-right', 14)}</button>
              <button class="btn btn--ghost btn--sm" data-go="blueprint">蓝图</button>
            </div>
          </div>
        </div>

        <div class="quick-row">
          <button class="quick-action" data-go="new-project"><span class="row-ic row-ic--accent">${icon('plus', 17)}</span><div><b>新建作品</b><small>从设定开始</small></div></button>
          <button class="quick-action" data-go="import"><span class="row-ic row-ic--accent">${icon('import', 17)}</span><div><b>导入拆书</b><small>小说 / 原稿</small></div></button>
          <button class="quick-action" data-go="stats"><span class="row-ic">${icon('bar-chart-3', 17)}</span><div><b>写作统计</b><small>今日 1,260 字</small></div></button>
        </div>

        <div class="shelf-head"><h3>书架</h3><span>共 2 部作品 · 点封面打开</span></div>
        <div class="shelf-grid">
          <button class="book-card" data-go="blueprint">
            <span class="book-cover cover--navy"><span class="cov-title">灯塔</span><span class="cov-badge">悬疑 · 12 章</span></span>
            <span class="book-meta"><b>灯塔</b><span>${finalCount()}/12 定稿 · 6,034 字</span></span>
            <span class="book-progress"><span class="progress"><i style="width:${pct}%"></i></span></span>
          </button>
          <button class="book-card" data-action="toast" data-msg="《雾港》还没有开始写，先「新建作品」吧">
            <span class="book-cover cover--sand"><span class="cov-title">雾港</span><span class="cov-badge">奇幻 · 12 章</span></span>
            <span class="book-meta"><b>雾港</b><span>尚未开始 · 0 字</span></span>
            <span class="book-progress"><span class="progress"><i style="width:0%"></i></span></span>
          </button>
          <button class="book-card" data-go="new-project">
            <span class="book-cover cover--add">${icon('plus', 26)}<b>新建作品</b></span>
          </button>
        </div>
        <div class="note-line mt-16">${icon('shield-check', 14)}<span>作品只保存在这台手机上；卸载前记得在「导出与备份」里打包带走。</span></div>
      </div>
      ${bottomNav('library')}
    </section>`;
  };
  META.library = { title: '书房 Library', phase: '根壳 · 底部导航 1/3', points: ['首屏先给「继续写」而不是空白书架：书名、当前章、状态、定稿进度、唯一主按钮。', '书架尾部用虚线「新建作品」卡片补位，2 列封面保持书卷比例；点封面只打开概览/工作区，不会误触删除。', '底部导航 3 项：书房 / 运行（进行中任务带脉冲角标）/ 设置。正文编辑时进入作品上下文，隐藏底部导航，换成阶段轨。'] };

  SCREENS['new-project'] = function () {
    return `<section class="screen">
      ${plainTopbar('新建作品', '从设定开始，三步进入正文', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="cover-preview mb-16">
          <span class="mini-cover cover--navy"><span>新作</span></span>
          <div class="grow">
            <div class="eyebrow">新作品</div>
            <div class="title mt-4">先给它起个名字</div>
            <div class="caption mt-4">创建后可以随时修改，所有内容只保存在本机。</div>
          </div>
        </div>

        <div class="field"><label class="field-label" for="np-title">书名</label>
          <input class="input input--serif" id="np-title" placeholder="例如：雾港" autocomplete="off" /></div>

        <div class="field"><div class="field-label">作品类型</div>
          <div class="chip-row">
            <button class="chip chip--interactive chip--active" data-action="np-chip" data-group="genre">悬疑</button>
            <button class="chip chip--interactive chip--outline" data-action="np-chip" data-group="genre">奇幻</button>
            <button class="chip chip--interactive chip--outline" data-action="np-chip" data-group="genre">科幻</button>
            <button class="chip chip--interactive chip--outline" data-action="np-chip" data-group="genre">言情</button>
            <button class="chip chip--interactive chip--outline" data-action="np-chip" data-group="genre">历史</button>
            <button class="chip chip--interactive chip--outline" data-action="np-chip" data-group="genre">其他</button>
          </div>
        </div>

        <div class="field"><div class="field-label">目标读者</div>
          <div class="segmented"><button class="is-active">成年读者</button><button data-action="toast" data-msg="原型演示：可切换为青少年读者">青少年</button></div>
        </div>

        <div class="field"><div class="field-label">写作语言 <b>决定 AI 用什么语言写正文</b></div>
          <div class="segmented"><button class="is-active">简体中文</button><button data-action="toast" data-msg="原型演示：可选 English">English</button></div>
        </div>

        <div class="field"><div class="field-label">规划规模</div>
          <div class="input-row">
            <div class="input-affix"><input inputmode="numeric" value="12" aria-label="总章数" /><span class="unit-tag">章</span></div>
            <div class="input-affix"><input inputmode="numeric" value="3000" aria-label="每章字数" /><span class="unit-tag">字 / 章</span></div>
          </div>
          <div class="caption mt-4">总章数决定蓝图与伏笔的规划范围，后面可以改。</div>
        </div>
        ${noteLine('创建后先完成设定，再搭架构、写蓝图——顺序会一直显示在阶段轨上。', 'accent', 'info')}
      </div>
      <div class="sticky-cta sticky-cta--bordered">
        <button class="btn btn--primary btn--block" data-action="create-project">创建并开始设定 ${icon('arrow-right', 16)}</button>
      </div>
    </section>`;
  };
  META['new-project'] = { title: '新建作品', phase: 'M1 · 书房', points: ['单页表单而不是多步弹窗：字段少、一次看完，主按钮固定在拇指区。', '类型用可点选 chip，语言/读者用分段控件；总章数与每章字数并排，单位贴在输入框内。', '创建后直接进入「设定」，下一步永远只有一个。'] };

  /* ---- 导入拆书 ---- */
  function importStepBody() {
    const step = s.importStep;
    if (step === 1) {
      return `<div class="step-label">第 1 步 / 共 5 步 · 选择文件</div>
        <div class="file-drop"><span class="fd-ic">${icon('file-up', 22)}</span><b>选择一本小说或你的原稿</b><span>支持 .txt、.md、.epub<br/>文件只在本机处理，不会上传到书童的服务器</span></div>
        <div class="file-picked"><span class="doc-ic">${icon('file-text', 18)}</span><div class="grow"><div class="doc-name">雾港.txt</div><div class="doc-meta">TXT · 2.4 MB · 已识别 48 章</div></div><span class="chip chip--ok">${icon('check', 12, 2.4)} 已选择</span></div>
        ${noteLine('也可以一次选多个文件；参考小说与自己的原稿在下一步区分。', '', 'info')}`;
    }
    if (step === 2) {
      const preview = [['1', '雾港', '3,180 字'], ['2', '灯塔下的船', '2,960 字'], ['3', '无名的信', '3,420 字'], ['4', '潮线', '2,750 字']];
      return `<div class="step-label">第 2 步 / 共 5 步 · 章节预览</div>
        <div class="card card--flat mb-12"><div class="row-between"><div class="row-center">${icon('file-text', 17)}<b>雾港.txt</b></div><span class="chip chip--neutral">48 章 · 约 21.6 万字</span></div></div>
        <div class="group-title">章节预览（前 4 章）</div>
        ${preview.map(p => `<div class="chapter-preview"><span class="ch-pv-no">${p[0]}</span><span class="ch-pv-name">${p[1]}</span><span class="ch-pv-words">${p[2]}</span></div>`).join('')}
        <div class="caption mt-8 tc">… 其余 44 章将在导入时按章节标题切分</div>
        ${noteLine('切分规则会按章节标题、字数和空行自动判断；EPUB 按目录拆分。', '', 'info')}`;
    }
    if (step === 3) {
      return `<div class="step-label">第 3 步 / 共 5 步 · 选择用途</div>
        <div class="purpose-grid">
          <button class="purpose-card ${s.importPurpose === 'reference' ? 'is-on' : ''}" data-action="import-purpose" data-val="reference">
            <span class="row-ic row-ic--accent">${icon('book-open', 18)}</span>
            <div><b>参考小说 · 拆解与仿写</b><span>拆解结构、提取文风、反推章节蓝图、生成仿写约束。只进知识库和拆解结果，不会混进你的正文。</span></div>
          </button>
          <button class="purpose-card ${s.importPurpose === 'original' ? 'is-on' : ''}" data-action="import-purpose" data-val="original">
            <span class="row-ic row-ic--accent">${icon('pen-line', 18)}</span>
            <div><b>我的原稿 · 导入续写</b><span>已写好的章节按章节号导入为定稿；之后 AI 续写后面的章，会接着前文的人物和情节走。</span></div>
          </button>
        </div>
        ${noteLine(s.importPurpose === 'reference' ? '参考小说用于学结构、学文风，不会出现在你的作品正文里。' : '原稿导入后会成为定稿，请确认文件确实是你自己的作品。', '', 'info')}`;
    }
    if (step === 4) {
      if (s.importPurpose === 'reference') {
        const rows = [['拆解结构', '分幕、节奏与章节钩子'], ['提取文风', '叙事视角、句式与用词偏好'], ['反推章节蓝图', '为每章生成可参考的蓝图（不写入你的作品）'], ['生成仿写约束', '写作与审稿时作为约束注入提示词']];
        return `<div class="step-label">第 4 步 / 共 5 步 · 拆解选项</div>
          <div class="card stack--sm">${rows.map(r => `<div class="check-row is-done"><span class="st">${icon('check', 13, 2.6)}</span><div class="grow"><b>${r[0]}</b><small>${r[1]}</small></div></div>`).join('')}</div>
          ${noteLine('拆解完成后，结果会收进「知识库 → 拆书」，可以随时翻看。', 'accent', 'info')}`;
      }
      const opts = [['setup', '设定', '类型、受众、写作语言与规模'], ['world', '世界观', '地点、规矩与时间线设定'], ['cast', '角色名单', '只补充现有角色卡里空白的字段'], ['blueprints', '章节蓝图', '只为还没有蓝图的章反推']];
      return `<div class="step-label">第 4 步 / 共 5 步 · 反推选项（可选）</div>
        <div class="card stack--sm">${opts.map(o => `<button class="check-row ${s.importOptions[o[0]] ? 'is-done' : ''}" data-action="import-opt" data-key="${o[0]}"><span class="st">${icon('check', 13, 2.6)}</span><div class="grow"><b>${o[1]}</b><small>${o[2]}</small></div></button>`).join('')}</div>
        ${noteLine('只补空白：和已有内容不同的结果会列成建议，由你逐条采用，不会直接覆盖。', 'accent', 'info')}`;
    }
    // step 5
    return importProgressBody();
  }
  function importProgressBody() {
    if (s.importDone) {
      return `<div class="card tc" style="padding:24px 16px">
          <div style="width:52px;height:52px;border-radius:50%;background:var(--ok-soft);color:var(--ok);display:grid;place-items:center;margin:0 auto 10px">${icon('check', 26, 2.2)}</div>
          <div class="title" style="font-size:19px">导入完成</div>
          <div class="sub mt-4">${s.importPurpose === 'reference' ? '拆解结果已收进知识库的「拆书」，不会进入正文。' : '48 章已按章节号导入为定稿，可以继续写下一章了。'}</div>
        </div>
        <div class="mt-12 stack--sm">
          <div class="check-row is-done"><span class="st">${icon('check', 13, 2.6)}</span><div class="grow"><b>已拆解 48 章</b><small>${s.importPurpose === 'reference' ? '结构 · 文风 · 章节蓝图 · 仿写约束' : '按章节号写入定稿'}</small></div></div>
          <div class="check-row is-done"><span class="st">${icon('check', 13, 2.6)}</span><div class="grow"><b>${s.importPurpose === 'reference' ? '拆解结果已保存 4 项' : '反推结果只补空白'}</b><small>${s.importPurpose === 'reference' ? '只进知识库与拆解结果' : '冲突项已列入待处理建议'}</small></div></div>
          <div class="check-row is-done"><span class="st">${icon('check', 13, 2.6)}</span><div class="grow"><b>没有改动你的正文</b><small>已提交的批次不会重做</small></div></div>
        </div>`;
    }
    const pct = s.importProgress;
    const doneCh = Math.min(48, Math.round(48 * pct / 100));
    return `<div class="step-label">第 5 步 / 共 5 步 · 导入中</div>
      <div class="card">
        <div class="row-between"><div class="row-center">${icon('loader-circle', 16)} <b>${s.importPurpose === 'reference' ? '正在拆解' : '正在导入'} 第 ${doneCh} / 48 章</b></div><span class="num" style="font-size:20px">${pct}%</span></div>
        <div class="progress mt-12"><i style="width:${pct}%"></i></div>
        <div class="caption mt-8">${pct < 100 ? '正在解析章节并写入本地数据库…' : '收尾中：保存回执与结果…'}</div>
      </div>
      ${noteLine('已提交的批次不会重做；中断或取消后可以点「继续导入」接着跑。', 'accent', 'info')}
      ${noteLine('可以切到后台，进度会显示在通知栏；完成后通知你。', '', 'bell')}`;
  }
  SCREENS.import = function () {
    const titles = ['选择文件', '章节预览', '选择用途', '导入选项', '导入进度'];
    const sub = `第 ${Math.min(s.importStep, 5)} 步 / 共 5 步 · ${titles[Math.min(s.importStep, 5) - 1]}`;
    const dots = [1, 2, 3, 4, 5].map(i => `<span class="step-dot ${i <= s.importStep ? 'is-done' : ''}"></span>`).join('');
    let cta;
    if (s.importStep === 1) cta = `<button class="btn btn--primary btn--block" data-action="import-next">解析章节 ${icon('arrow-right', 16)}</button>`;
    else if (s.importStep === 2) cta = `<button class="btn btn--secondary" data-action="import-prev">上一步</button><button class="btn btn--primary" data-action="import-next">下一步：用途 ${icon('arrow-right', 16)}</button>`;
    else if (s.importStep === 3) cta = `<button class="btn btn--secondary" data-action="import-prev">上一步</button><button class="btn btn--primary" data-action="import-next">下一步：选项 ${icon('arrow-right', 16)}</button>`;
    else if (s.importStep === 4) cta = `<button class="btn btn--secondary" data-action="import-prev">上一步</button><button class="btn btn--primary" data-action="start-import">开始导入 48 章 ${icon('arrow-right', 16)}</button>`;
    else if (s.importDone) cta = `<button class="btn btn--primary btn--block" data-action="finish-import">完成</button>`;
    else cta = `<button class="btn btn--secondary btn--block" data-action="cancel-import">停止导入</button>`;
    return `<section class="screen">
      ${plainTopbar('导入拆书', sub, { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="step-dots">${dots}</div>
        <div id="imp-body">${importStepBody()}</div>
      </div>
      <div class="sticky-cta sticky-cta--bordered" id="imp-cta">${cta}</div>
    </section>`;
  };
  META.import = { title: '导入拆书向导', phase: 'M2 · 导入', points: ['5 步进度可视：选文件 → 章节预览 → 用途（参考小说 / 我的原稿）→ 选项 → 导入。', '「参考小说」与「我的原稿」用整张可选卡片说清后果：参考只进知识库，原稿按章号导入为定稿。', '导入中明确告知「已提交批次不重做、可继续」，长任务可退后台并由通知栏展示进度。'] };

  /* ---- 搜索 ---- */
  SCREENS.search = function () {
    return `<section class="screen search-screen">
      <div class="search-top">
        <div class="search-input-wrap">${icon('search', 18)}<input id="search-input" placeholder="搜索作品、章节、角色或跳转阶段…" value="${esc(s.searchQuery)}" autocomplete="off" /></div>
        <button class="btn btn--ghost btn--sm" data-back>取消</button>
      </div>
      <div class="screen-body">
        <div class="search-sec">最近打开</div>
        <button class="sres" data-go="chapter"><span class="sres-ic">${icon('pen-line', 16)}</span><span class="sres-main"><span class="sres-title">《灯塔》· 第 3 章 雾钟</span><span class="sres-sub">正文 · ${s.chapterPhase === 'final' ? '已定稿 · ' + c3words() + ' 字' : s.versionLabel + ' · ' + c3words() + ' 字'}</span></span><span class="sres-kind">继续写</span></button>
        <button class="sres" data-go="blueprint"><span class="sres-ic">${icon('book-marked', 16)}</span><span class="sres-main"><span class="sres-title">《灯塔》· 章节蓝图</span><span class="sres-sub">12 / 12 章已规划</span></span><span class="sres-kind">阶段</span></button>
        <div class="search-sec">作品</div>
        <button class="sres" data-go="setup"><span class="sres-ic">${icon('book-open', 16)}</span><span class="sres-main"><span class="sres-title">灯塔</span><span class="sres-sub">悬疑 · 12 章 · ${finalCount()}/12 定稿</span></span><span class="sres-kind">作品</span></button>
        <button class="sres" data-action="toast" data-msg="《雾港》还没有开始写"><span class="sres-ic">${icon('book-open', 16)}</span><span class="sres-main"><span class="sres-title">雾港</span><span class="sres-sub">奇幻 · 12 章 · 尚未开始</span></span><span class="sres-kind">作品</span></button>
        <div class="search-sec">章节 · 跨作品</div>
        <button class="sres" data-go="blueprint-chapter" data-chapter="4"><span class="sres-ic">${icon('file-text', 16)}</span><span class="sres-main"><span class="sres-title">第 4 章 · 守塔人</span><span class="sres-sub">灯塔 · 待写 · 蓝图已就绪</span></span><span class="sres-kind">蓝图</span></button>
        <button class="sres" data-go="blueprint-chapter" data-chapter="6"><span class="sres-ic">${icon('file-text', 16)}</span><span class="sres-main"><span class="sres-title">第 6 章 · 第二盏灯</span><span class="sres-sub">灯塔 · 蓝图里有一条检查建议</span></span><span class="sres-kind">蓝图</span></button>
        <div class="search-sec">角色</div>
        <button class="sres" data-action="open-char" data-char="linlan"><span class="avatar" style="width:32px;height:32px;font-size:13px">林</span><span class="sres-main"><span class="sres-title">林岚</span><span class="sres-sub">主角 · 灯塔管理员 · 时间线 3 处变化</span></span><span class="sres-kind">角色</span></button>
        <button class="sres" data-action="open-char" data-char="keeper"><span class="avatar avatar--moss" style="width:32px;height:32px;font-size:13px">沈</span><span class="sres-main"><span class="sres-title">守塔人</span><span class="sres-sub">关键配角 · 前任助手</span></span><span class="sres-kind">角色</span></button>
        <div class="caption tc mt-16">输入关键词试试：人物、线索、阶段都能找到</div>
      </div>
    </section>`;
  };
  META.search = { title: '全局搜索 / 命令面板', phase: 'M1 · 全局', points: ['移动端把桌面 Ctrl+K 命令面板变成全屏搜索页，顶部输入框自动聚焦，取消一键返回。', '结果按 最近 / 作品 / 章节 / 角色 分组，直接跳到对应页面；移动端不再依赖键盘快捷键。'] };

  /* ============================================================
     设定 / 架构 / 角色
     ============================================================ */
  SCREENS.setup = function () {
    return `<section class="screen">
      ${projectTopbar('setup', '设定')}
      <div class="screen-body">
        <div class="hero-block"><div class="eyebrow">设定 · 第 1 步</div><div class="display">先把书写给谁、写多长</div><div class="hero-sub">这些设定会写进每一章的提示词，后面都能改。</div></div>
        <div class="cover-preview mb-16">
          ${cover('cover--navy', '灯塔')}
          <div class="grow"><div class="title">灯塔</div><div class="sub">悬疑 · 成年读者 · 简体中文</div><div class="caption mt-4">12 章 · 每章约 3,000 字</div></div>
          <span class="chip chip--ok">${icon('check', 12, 2.4)} 已完成</span>
        </div>
        <div class="group-title">基本设定</div>
        <div class="card">
          <label class="field"><span class="field-label">作品类型</span><input class="input" value="悬疑 · 海岸" /></label>
          <label class="field"><span class="field-label">目标读者</span><input class="input" value="成年读者" /></label>
          <div class="field"><div class="field-label">写作语言 <b>AI 写正文用的语言</b></div>
            <div class="segmented"><button class="is-active">简体中文</button><button data-action="toast" data-msg="原型演示：可选 English">English</button></div></div>
          <div class="field"><div class="field-label">规划规模</div>
            <div class="input-row">
              <div class="input-affix"><input inputmode="numeric" value="12" aria-label="总章数" /><span class="unit-tag">章</span></div>
              <div class="input-affix"><input inputmode="numeric" value="3000" aria-label="每章字数" /><span class="unit-tag">字 / 章</span></div>
            </div>
          </div>
        </div>
        <div class="mt-12">${noteLine('设定已确认。下一步去搭架构：故事前提、角色名单、世界观、情节大纲。', 'ok', 'circle-check')}</div>
      </div>
      <div class="sticky-cta"><button class="btn btn--primary btn--block" data-go="architecture">下一步：架构 ${icon('arrow-right', 16)}</button></div>
    </section>`;
  };
  META.setup = { title: '设定 Setup', phase: 'M1 · 阶段 1/4', points: ['阶段轨吸顶：设定 → 架构 → 蓝图 → 正文，完成打勾、进行中是黛蓝进度环、未开始是虚线圆。', '作品封面 + 完成态置顶，表单用一张纸卡片收拢；下一个动作永远吸底。', '页面顶部保留「资料 / 更多」两个入口，书架等全局导航退到返回键后面，减少干扰。'] };

  const ARCH_TABS = [['premise', '前提'], ['cast', '角色'], ['world', '世界观'], ['outline', '大纲']];
  SCREENS.architecture = function () {
    const tab = s.archTab;
    const tabIdx = ARCH_TABS.findIndex(t => t[0] === tab);
    const nextTab = tabIdx < ARCH_TABS.length - 1 ? ARCH_TABS[tabIdx + 1] : null;
    let content = '';
    if (tab === 'premise') {
      content = `<div class="section-card is-confirmed">
        <div class="section-card-head"><h3>${icon('scroll-text', 18)} 故事前提</h3><span class="chip chip--ok">${icon('check', 12, 2.4)} 已确认</span></div>
        <div class="section-card-body">
          <div class="lead-label">一句话卖点</div>
          <p style="font-family:var(--font-prose);color:var(--ink)">一座会自己响的雾钟，和一个不肯说出真相的守塔人。</p>
          <div class="divider"></div>
          <p>离开省城三年后，档案修复师林岚回到北堤，接手父亲留下的灯塔。她很快发现，雾钟有一个不能被打破的规矩：别在涨潮时敲钟。</p>
          <p>三十年前的一个雾夜，北堤外沉了一条船，船名从档案里消失；而唯一知道真相的守塔人，只肯把钥匙交给“老林家的人”。</p>
        </div>
        <div class="section-card-actions"><button class="btn btn--secondary btn--sm" data-action="toast" data-msg="已按当前设定重新生成（原型示意）">${icon('sparkles', 15)} AI 重新生成</button><button class="btn btn--ghost btn--sm" data-action="toast" data-msg="进入编辑（原型示意）">编辑</button></div>
      </div>`;
    } else if (tab === 'cast') {
      content = `<div class="row-between mb-8"><div class="section-title title">角色名单</div><span class="chip chip--ok">${icon('check', 12, 2.4)} 已确认</span></div>
        <div class="cast-grid">${D.CHARACTERS.map(c => `<button class="cast-card" data-action="open-char" data-char="${c.id}">
          <div class="cast-top"><span class="avatar ${c.tone || ''}">${c.short}</span><div class="grow"><div class="cast-name">${c.name}</div><div class="cast-role">${esc(c.role)}</div></div></div>
          <div class="cast-desc">${esc((c.base[0] && c.base[0][1]) || '')}</div></button>`).join('')}
        </div>
        <div class="mt-12">${noteLine('点角色卡查看基础设定、按章状态、关系与时间线；定稿后的变化会进入待处理建议。', '', 'users')}</div>
        <div class="section-card-actions"><button class="btn btn--secondary btn--sm" data-action="toast" data-msg="已生成 1 个新角色建议（原型示意）">${icon('sparkles', 15)} AI 补充角色</button><button class="btn btn--ghost btn--sm" data-action="toast" data-msg="新建角色（原型示意）">＋ 新角色</button></div>`;
    } else if (tab === 'world') {
      content = `<div class="section-card is-confirmed">
        <div class="section-card-head"><h3>${icon('globe', 18)} 世界观</h3><span class="chip chip--ok">${icon('check', 12, 2.4)} 已确认</span></div>
        <div class="section-card-body">
          <div class="lead-label">北堤灯塔</div>
          <p>孤悬在北堤尽头的白色灯塔，塔内共七十二级螺旋台阶。灯室平时上锁，钥匙由守塔人保管。</p>
          <div class="lead-label" style="margin-top:12px">雾钟的规矩</div>
          <p>雾钟三十年前装上，只坏过一次。规矩有两条：不到涨潮不能碰；钟声若比往常早，说明海上“有东西在找路”。</p>
          <div class="lead-label" style="margin-top:12px">航标灯</div>
          <p>北堤外共有三盏航标灯，依次亮起。第二盏灯三年前因线路老化停用，配电箱上贴着“待修”的标签。</p>
        </div>
        <div class="section-card-actions"><button class="btn btn--secondary btn--sm" data-action="toast" data-msg="已重新生成世界观（原型示意）">${icon('sparkles', 15)} AI 重新生成</button><button class="btn btn--ghost btn--sm" data-action="toast" data-msg="进入编辑（原型示意）">编辑</button></div>
      </div>`;
    } else {
      content = `<div class="section-card is-confirmed">
        <div class="section-card-head"><h3>${icon('list-tree', 18)} 情节大纲</h3><span class="chip chip--ok">${icon('check', 12, 2.4)} 已确认</span></div>
        <div class="section-card-body">
          <div class="tl-item" style="padding-left:0"><div class="tl-head"><b>第一幕 · 回到北堤</b><span class="chip chip--neutral">第 1–3 章</span></div><div class="tl-body">林岚接手灯塔，第一次巡塔。雾钟在无人的夜里提前响起，她在钟绳上发现纸条：别在涨潮时敲钟。</div></div>
          <div class="tl-item" style="padding-left:0"><div class="tl-head"><b>第二幕 · 三十年前的沉船</b><span class="chip chip--neutral">第 4–8 章</span></div><div class="tl-body">守塔人说出沉船的名字；旧潮汐表、剪报与沉船名录拼出三十年前的真相，林岚父亲的名字出现在最后一页。</div></div>
          <div class="tl-item" style="padding-left:0"><div class="tl-head"><b>第三幕 · 风暴前夜</b><span class="chip chip--neutral">第 9–11 章</span></div><div class="tl-body">匿名警告信送到灯塔。风暴将至，林岚在灯室底座发现从未标在图纸上的储藏室，以及父亲留下的录音带。</div></div>
          <div class="tl-item" style="padding-left:0"><div class="tl-head"><b>第四幕 · 归航</b><span class="chip chip--neutral">第 12 章</span></div><div class="tl-body">涨潮时，林岚必须在“守钟”与“敲钟”之间做出选择，回扣第 1 章亮起的第一盏航标灯。</div></div>
        </div>
        <div class="section-card-actions"><button class="btn btn--secondary btn--sm" data-action="toast" data-msg="已重新生成大纲（原型示意）">${icon('sparkles', 15)} AI 重新生成</button><button class="btn btn--ghost btn--sm" data-action="toast" data-msg="进入编辑（原型示意）">编辑</button></div>
      </div>`;
    }
    const cta = tab === 'outline'
      ? `<button class="btn btn--primary btn--block" data-action="arch-next">进入章节蓝图 ${icon('arrow-right', 16)}</button>`
      : `<button class="btn btn--primary btn--block" data-action="arch-next">下一步：${nextTab[1]} ${icon('arrow-right', 16)}</button>`;
    return `<section class="screen">
      ${projectTopbar('architecture', '架构')}
      <div class="screen-body">
        <div class="hero-block"><div class="eyebrow">架构 · 第 2 步</div><div class="display">把故事立起来</div><div class="hero-sub">四节都确认后，再进入章节蓝图。</div>
          <div class="arch-progress"><div class="progress progress--ok"><i style="width:100%"></i></div><span class="chip chip--ok">4 / 4 已确认</span></div>
        </div>
        <div class="segmented mb-12">${ARCH_TABS.map(t => `<button class="${tab === t[0] ? 'is-active' : ''}" data-action="arch-tab" data-val="${t[0]}">${t[1]}</button>`).join('')}</div>
        ${content}
      </div>
      <div class="sticky-cta">${cta}</div>
    </section>`;
  };
  META.architecture = { title: '架构 Architecture', phase: 'M1 · 阶段 2/4', points: ['四节（故事前提 / 角色名单 / 世界观 / 情节大纲）在手机上用分段控件切换，内容各自成纸卡片并带确认态。', '角色名单并入架构页签：角色卡片 2 列栅格，点开进入角色详情；AI 补充角色作为次按钮。', '主按钮跟着当前页签走：「下一步：世界观」直到「进入章节蓝图」，始终保持一个主操作。'] };

  SCREENS.character = function () {
    const c = D.CHARACTERS.find(x => x.id === s.charId) || D.CHARACTERS[0];
    const tabs = [['base', '设定'], ['status', '状态'], ['relations', '关系'], ['timeline', '时间线']];
    let body = '';
    if (s.charTab === 'base') {
      body = `<div class="card"><dl class="kv-list">${c.base.map(kv => `<div class="kv"><dt>${kv[0]}</dt><dd>${esc(kv[1])}</dd></div>`).join('')}</dl></div>`;
    } else if (s.charTab === 'status') {
      const timelinePreview = c.timeline.slice(-2);
      const sug = c.suggestions && c.suggestions.length && !s.suggestResolved;
      body = `<div class="card">
          <div class="row-between mb-8"><div class="title">当前状态</div><span class="chip chip--accent">${c.state.at}</span></div>
          <dl class="kv-list">
            <div class="kv"><dt>位置</dt><dd>${esc(c.state.place)}</dd></div>
            <div class="kv"><dt>心境</dt><dd>${esc(c.state.mood)}</dd></div>
            <div class="kv"><dt>已知</dt><dd><div class="chip-row">${c.state.knows.map(k => `<span class="chip chip--neutral">${esc(k)}</span>`).join('')}</div></dd></div>
          </dl>
          <div class="divider"></div>
          ${noteLine('写第 N 章时，人物状态与关系按第 N 章的时间线取值，不会提前知道后文。', 'accent', 'clock')}
          <button class="btn btn--ghost btn--sm mt-8" data-action="char-tab" data-val="timeline">查看完整时间线 ${icon('arrow-right', 14)}</button>
        </div>
        ${timelinePreview.length ? `<div class="group-title mt-16">时间线 · ${c.timeline.length} 处变化</div>
          <div class="card"><div class="timeline">${timelinePreview.map(t => `<div class="tl-item ${t.current ? '' : 'tl-item--muted'}"><div class="tl-head"><b>第 ${t.ch} 章</b>· ${esc(t.title)}</div><div class="tl-body">${esc(t.text)}</div>${t.quote ? `<div class="tl-quote quote">${esc(t.quote)}</div>` : ''}</div>`).join('')}</div></div>` : ''}
        ${(c.suggestions && c.suggestions.length) ? `<div class="group-title mt-16">待处理建议</div>
          ${sug ? c.suggestions.map(sg => `<div class="suggest-card"><div class="suggest-head">${icon('sparkles', 14)} ${esc(sg.source)}</div><div class="suggest-body">${esc(sg.text)}</div><div class="suggest-actions"><button class="btn btn--primary btn--xs" data-action="suggest-act">采用</button><button class="btn btn--secondary btn--xs" data-action="suggest-act" data-val="keep">保留原设定</button><button class="btn btn--ghost btn--xs" data-action="suggest-act" data-val="later">以后再说</button></div></div>`).join('') : noteLine('已采用建议：关系已更新为「谨慎的信任」。', 'ok', 'circle-check')}` : ''}`;
    } else if (s.charTab === 'relations') {
      body = `<div class="stack">${c.relations.map(r => `<div class="card"><div class="row-between"><div class="row-center"><span class="avatar avatar--ink" style="width:34px;height:34px;font-size:14px">${esc(r[0].slice(0, 1))}</span><div><div class="title" style="font-size:15px">${esc(r[0])}</div><div class="caption">${esc(r[1])}</div></div></div>${icon('chevron-right', 18)}</div><div class="sub mt-8">${esc(r[2])}</div></div>`).join('')}</div>${noteLine('关系变化在定稿时记录，并进入待处理建议由你确认。', '', 'git-branch')}`;
    } else {
      body = c.timeline.length
        ? `<div class="card"><div class="timeline">${c.timeline.map(t => `<div class="tl-item ${t.current ? '' : 'tl-item--muted'}"><div class="tl-head"><b>第 ${t.ch} 章</b>· ${esc(t.title)} ${t.current ? '<span class="chip chip--accent">当前章</span>' : ''}</div><div class="tl-body">${esc(t.text)}</div>${t.quote ? `<div class="tl-quote quote">${esc(t.quote)}</div>` : ''}</div>`).join('')}</div></div>
          <button class="btn btn--secondary btn--block mt-12" data-action="toast" data-msg="手改状态：可选择从第几章起生效（原型示意）">${icon('square-pen', 16)} 手改状态，指定从第几章起生效</button>`
        : `<div class="empty"><div class="empty-ic">${icon('history', 26)}</div><b>还没有时间线记录</b><span>这个角色第一次在章节里行动或定稿后，变化会按章记在这里。</span></div>`;
    }
    return `<section class="screen">
      ${projectTopbar('architecture', `架构 · 角色名单 · ${c.name}`)}
      <div class="screen-body">
        <div class="char-hero"><span class="avatar avatar--lg ${c.tone || ''}">${c.short}</span><div class="char-hero-main"><div class="char-hero-name">${c.name}</div><div class="char-hero-role">${esc(c.role)}</div></div><button class="btn btn--ghost btn--sm" data-action="toast" data-msg="编辑角色（原型示意）">编辑</button></div>
        <div class="segmented char-tabs">${tabs.map(t => `<button class="${s.charTab === t[0] ? 'is-active' : ''}" data-action="char-tab" data-val="${t[0]}">${t[1]}</button>`).join('')}</div>
        ${body}
      </div>
    </section>`;
  };
  META.character = { title: '角色详情 Character', phase: 'M2 · 架构 → 角色', points: ['角色详情用 4 个页签（设定 / 状态 / 关系 / 时间线）承载桌面角色页的全部信息。', '当前状态明确标注「截至第 N 章」，时间线按章展开并可看定稿原文；待处理建议用卡片逐条采用/保留/以后再说。', '移动端把关系图谱降级为关系卡片列表，保留数据与可读性。'] };

  /* ============================================================
     蓝图
     ============================================================ */
  function chapterStatus(n) {
    if (n === 1 || n === 2) return { label: '定稿', cls: 'chip--ok', final: true };
    if (n === 3) {
      if (s.chapterPhase === 'final') return { label: '定稿', cls: 'chip--ok', final: true };
      if (s.chapterPhase === 'revision') return { label: '待修稿', cls: 'chip--warn' };
      if (s.chapterPhase === 'revised') return { label: '待定稿', cls: 'chip--warn' };
      return { label: '待审稿', cls: 'chip--accent' };
    }
    return { label: '待写', cls: 'chip--neutral' };
  }
  SCREENS.blueprint = function () {
    const fc = finalCount();
    return `<section class="screen">
      ${projectTopbar('blueprint', '蓝图')}
      <div class="screen-body">
        <div class="bp-hero">
          <div class="eyebrow">章节蓝图</div>
          <div class="display">先想清楚，再动笔</div>
          <div class="bp-stats"><span class="bp-stat"><b>12</b><span>章已规划</span></span><span class="bp-stat"><b>${fc}</b><span>章已定稿</span></span><span class="bp-stat"><b>${12 - fc}</b><span>章待写</span></span></div>
          <div class="bp-actions">
            <button class="btn btn--secondary btn--sm" data-action="toast" data-msg="按范围分批生成蓝图，中断后可接着生成（原型示意）">${icon('sparkles', 15)} AI 生成</button>
            <button class="btn btn--secondary btn--sm" data-go="ai-check">${icon('list-checks', 15)} AI 检查</button>
            <button class="btn btn--secondary btn--sm" data-go="batch">${icon('layers', 15)} 批量创作</button>
          </div>
        </div>
        <div class="chapter-list">
          ${D.CHAPTERS.map(c => {
            const st = chapterStatus(c.n);
            const isCur = c.n === 3 && s.chapterPhase !== 'todo' && s.chapterPhase !== 'final';
            const end = st.final ? `<span class="ch-check">${icon('check', 13, 2.8)}</span>` : `<span class="chip ${st.cls}">${st.label}</span>`;
            return `<button class="chapter-card ${isCur ? 'is-current' : ''} ${st.final ? 'is-final' : ''}" data-go="blueprint-chapter" data-chapter="${c.n}">
              <span class="ch-no">${c.n}</span>
              <span class="ch-main"><span class="ch-title-row"><span class="ch-title">${esc(c.title)}</span></span><span class="ch-summary">${esc(c.summary)}</span></span>
              <span class="ch-end">${end}</span>
            </button>`;
          }).join('')}
        </div>
      </div>
      <div class="sticky-cta">${fc >= 3
        ? `<button class="btn btn--primary btn--block" data-go="blueprint-chapter" data-chapter="4">继续写第 4 章 · 守塔人 ${icon('arrow-right', 16)}</button>`
        : `<button class="btn btn--primary btn--block" data-go="blueprint-chapter" data-chapter="3">写第 3 章 · 雾钟 ${icon('arrow-right', 16)}</button>`}</div>
    </section>`;
  };
  META.blueprint = { title: '章节蓝图 Blueprint', phase: 'M1/M2 · 阶段 3/4', points: ['蓝图页头卡给三件事：统计、三个轻量动作（AI 生成 / AI 检查 / 批量创作），其余全部让位给章节列表。', '章节卡片像目录：大号斜体章号 + 宋体章名 + 一句概要 + 状态标签（定稿绿色勾 / 待审稿黛蓝 / 待写中性）。', '底部主按钮直指下一章；有草稿的当前章用细黛蓝描边标出。'] };

  SCREENS['blueprint-chapter'] = function () {
    const n = s.viewChapter || 3;
    const c = D.CHAPTERS.find(x => x.n === n) || D.CHAPTERS[2];
    const st = chapterStatus(n === 3 ? 3 : n);
    const hasDraft = n === 3 && s.chapterPhase !== 'todo';
    const threadCards = n === 3
      ? `<div class="card card--pad-sm"><div class="row-between mb-8"><span class="row-center" style="font-size:13px;font-weight:600">${icon('git-branch', 16)} 关联线索 · 2 条</span><button class="btn btn--ghost btn--xs" data-go="plot">全部</button></div>
          <div class="chip-row"><span class="chip chip--accent">主线 · 雾钟为何提前敲响</span><span class="chip chip--warn">伏笔 · 钟绳上的纸条</span></div></div>` : '';
    const warn = n === 3
      ? `<div class="note-line note-line--warn mt-12">${icon('alert-triangle', 14)}<span>保存提示：1 条。第 3 章记录的「对守塔人的信任略增」会在定稿时进入待处理建议。</span></div>` : '';
    const cta = n === 3 && s.chapterPhase === 'final'
      ? `<button class="btn btn--primary btn--block" data-go="chapter">查看正文 · 已定稿 ${icon('arrow-right', 16)}</button>`
      : `<button class="btn btn--secondary btn--icon" data-action="toast" data-msg="编辑蓝图字段（原型示意）" aria-label="编辑蓝图">${icon('square-pen', 19)}</button>
         <button class="btn btn--primary" data-sheet="write-options">${icon('pen-line', 16)} 写第 ${n} 章${hasDraft ? ' · 重写' : ''}</button>`;
    return `<section class="screen">
      ${projectTopbar('blueprint', `蓝图 · 第 ${n} 章 ${c.title}`)}
      <div class="screen-body">
        <div class="bp-detail-head">
          <div class="eyebrow">第 ${n} 章 · 章节蓝图</div>
          <div class="row-center mt-4" style="align-items:baseline;gap:10px"><span class="chapter-big-no">${n}</span><span class="chapter-big-title">${esc(c.title)}</span></div>
          <div class="sub mt-4">${esc(c.summary)}</div>
          <div class="chip-row mt-8"><span class="chip ${st.cls}">${st.label}</span><span class="chip chip--neutral">${c.cast.length} 位出场人物</span>${n === 3 ? '<span class="chip chip--accent">2 条线索</span>' : ''}</div>
        </div>
        <div class="bp-detail-fields">
          <div class="bp-field"><div class="bp-field-label">${icon('target', 14)} 主角小目标</div><div class="bp-field-val">${esc(c.goal)}</div></div>
          <div class="bp-field"><div class="bp-field-label">${icon('zap', 14)} 冲突与转折</div><div class="bp-field-val">${esc(c.conflict)}</div></div>
          <div class="bp-field"><div class="bp-field-label">${icon('bookmark', 14)} 悬念钩子</div><div class="bp-field-val quote-serif">${esc(c.hook)}</div></div>
          <div class="bp-field"><div class="bp-field-label">${icon('users', 14)} 出场人物</div><div class="chip-row">${c.cast.map(name => `<span class="chip chip--neutral">${esc(name)}</span>`).join('')}</div></div>
          ${threadCards}
        </div>
        ${warn}
        ${hasDraft ? `<div class="card card--flat mt-12"><div class="row-between"><div><div class="title" style="font-size:15px">${s.chapterPhase === 'final' ? '已定稿' : '已有稿件'} · ${esc(s.versionLabel)}</div><div class="caption">${s.chapterPhase === 'final' ? '定稿' : phaseStatusChip(s.chapterPhase).replace(/<[^>]+>/g, '')} · ${c3words()} 字</div></div><button class="btn btn--secondary btn--sm" data-go="chapter">查看正文</button></div></div>` : ''}
      </div>
      <div class="sticky-cta">${cta}</div>
    </section>`;
  };
  META['blueprint-chapter'] = { title: '章蓝图详情 Blueprint Chapter', phase: 'M1 · 在蓝图里', points: ['把一章的蓝图拆成 4 张纸卡：小目标 / 冲突与转折 / 悬念钩子 / 出场人物；每条只占一两行，手机上不压迫。', '关联线索直接给出，点「全部」进入剧情与伏笔；保存提示以提醒色单独一行，不挡写作。', '主按钮「写第 N 章」打开写作选项抽屉；已有草稿时按钮变成「重写」并保留下方的「查看正文」。'] };

  SCREENS['ai-check'] = function () {
    return `<section class="screen">
      ${plainTopbar('AI 检查', '第 3 章 雾钟 · 蓝图检查', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="hero-block"><div class="eyebrow">蓝图检查</div><div class="display">检查到第 12 章</div><div class="hero-sub">未定稿的 10 章已对照人物时间线检查；用时 19 秒。检查结果不挡写作。</div></div>
        <div class="ai-card"><div class="ai-card-head"><b>第 6 章 · 第二盏灯</b><span class="chip chip--accent">建议</span></div><div class="ai-card-body">第 4 章起，守塔人明确说过灯室断电要等风暴后再修。第 6 章写“第二盏航标灯自己亮了”，与时间线不冲突，但需要补一句电从哪里来。</div><div class="ai-card-advice">${icon('sparkles', 14)} 在蓝图里补上「配电箱的指示灯是灭的」，把异常落到具体物件上。</div></div>
        <div class="ai-card"><div class="ai-card-head"><b>第 7 章 · 盐霜</b><span class="chip chip--warn">轻微</span></div><div class="ai-card-body">周砚在第 6 章才第一次登场，第 7 章直接带来旧档案，节奏略快。</div><div class="ai-card-advice">${icon('sparkles', 14)} 可接受；也可以把档案来源写成“匿名寄到报社”。</div></div>
        <div class="ai-card"><div class="ai-card-head"><b>第 9 章 · 风暴前夜</b><span class="chip chip--ok">${icon('check', 12, 2.4)} 未发现问题</span></div><div class="ai-card-body">已核对：林岚的位置、守塔人的状态、到期线索均一致。</div></div>
        ${noteLine('「这是有意安排」后，本章不再提示；其他矛盾照常提示。', '', 'info')}
      </div>
      <div class="sticky-cta"><button class="btn btn--primary btn--block" data-back>知道了，回到蓝图</button></div>
    </section>`;
  };
  META['ai-check'] = { title: 'AI 检查结果', phase: 'M2 · 蓝图', points: ['结论按章成卡片：建议 / 轻微 / 未发现问题 用彩色标签区分；每条给「依据 + 一条可执行的修改建议」。', '结果不挡写作：底部只有「知道了」，不强迫修改。'] };

  SCREENS.batch = function () {
    const count = Math.max(1, s.batchEnd - s.batchStart + 1);
    const rows = [];
    for (let n = s.batchStart; n <= s.batchEnd; n++) {
      const c = D.CHAPTERS[n - 1];
      const stateLabel = n === s.batchStart ? (s.batchPaused ? '已暂停' : '进行中') : '排队中';
      rows.push(`<div class="batch-item ${n === s.batchStart ? '' : ''}"><span class="ch-no batch-no" style="width:28px;font-size:24px">${n}</span><div class="bi-main"><b>${esc(c.title)}</b><small>${stateLabel}${n === s.batchStart && !s.batchPaused ? ' · 正在写第 1 段…' : ''}</small></div>${n === s.batchStart && !s.batchPaused ? `<span class="ch-running">${icon('loader-circle', 15)} 生成中</span>` : `<span class="chip chip--neutral">${stateLabel}</span>`}</div>`);
    }
    return `<section class="screen">
      ${plainTopbar('批量创作', '一次最多 10 章 · 后台继续运行', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="hero-block"><div class="eyebrow">批量创作</div><div class="display">连写几章，先选范围</div><div class="hero-sub">批量任务在后台运行时会在通知栏显示进度，可以随时暂停。</div></div>
        <div class="card">
          <div class="batch-pick"><div><div class="title" style="font-size:16px">从第 ${s.batchStart} 章写到第 ${s.batchEnd} 章</div><div class="caption">共 ${count} 章 · 上限 10 章 · 预计 6 分钟</div></div><div class="stepper-btns"><button class="step-btn" data-action="batch-dec" aria-label="减少一章">${icon('minus', 16)}</button><span class="step-val">${count}</span><button class="step-btn" data-action="batch-inc" aria-label="增加一章">${icon('plus', 16)}</button></div></div>
        </div>
        ${noteLine('每一章开始前都会重新校验蓝图与来源；你可以在运行侧页查看实时输出。', 'accent', 'shield-check')}
        <div class="group-title mt-16">任务队列 · ${count} 章</div>
        <div class="batch-list">${rows.join('')}</div>
      </div>
      <div class="sticky-cta">
        <button class="btn btn--secondary btn--icon" data-action="batch-pause" aria-label="${s.batchPaused ? '继续' : '暂停'}">${icon(s.batchPaused ? 'play' : 'pause', 18)}</button>
        <button class="btn btn--secondary" data-go="run">查看运行</button>
        <button class="btn btn--primary" data-action="batch-pause-text">${s.batchPaused ? '继续创作' : '暂停'} ${icon(s.batchPaused ? 'play' : 'pause', 15)}</button>
      </div>
    </section>`;
  };
  META.batch = { title: '批量创作 Batch', phase: 'M2 · 蓝图', points: ['范围选择用「− / 数字 / +」步进器，章数实时更新并受上限 10 保护。', '任务队列每章一行：进行中带旋转加载、排队中为中性标签；底部固定暂停与查看运行。'] };

  /* ============================================================
     正文：单章工作台
     ============================================================ */
  function phaseSteps() {
    const order = ['写稿', '审稿', '修稿', '定稿'];
    let cur = 1; // review
    if (s.chapterPhase === 'revision') cur = 2;
    else if (s.chapterPhase === 'revised') cur = 3;
    else if (s.chapterPhase === 'final') cur = 4;
    return `<div class="phase-steps">${order.map((name, i) => {
      let cls = 'is-todo';
      if (i < cur) cls = 'is-done';
      else if (i === cur) cls = s.chapterPhase === 'final' && i === 3 ? 'is-done' : 'is-current';
      return `<span class="phase-step ${cls}">${name}</span>`;
    }).join('')}</div>`;
  }

  SCREENS.chapter = function () {
    const paras = chapter3Paragraphs();
    const phase = s.chapterPhase;
    const running = s.runActive;
    let tools;
    if (phase === 'final') {
      tools = `<button class="sel-btn" data-sheet="find">${icon('search', 17)}<span>查找</span></button>
        <button class="sel-btn" data-go="versions">${icon('history', 17)}<span>版本</span></button>
        <button class="sel-btn sel-btn--accent" data-go="reopen">${icon('rotate-ccw', 17)}<span>重新打开</span></button>
        <button class="sel-btn" data-sheet="annotations">${icon('message-square-text', 17)}<span>批注</span></button>`;
    } else {
      tools = `<button class="sel-btn" data-sheet="find">${icon('search', 17)}<span>查找</span></button>
        <button class="sel-btn" data-sheet="annotations">${icon('message-square-text', 17)}<span>批注</span></button>
        <button class="sel-btn ${phase === 'review' ? 'sel-btn--accent' : ''}" data-go="review">${icon('list-checks', 17)}<span>审稿</span></button>
        <button class="sel-btn" data-go="versions">${icon('history', 17)}<span>版本</span></button>
        <button class="sel-btn" data-sheet="chapter-more">${icon('more-horizontal', 17)}<span>更多</span></button>`;
    }
    let cta;
    if (phase === 'review') {
      cta = `<button class="btn btn--primary btn--block" data-go="review">${icon('list-checks', 17)} 审稿 · 看看这稿哪里要改</button>`;
    } else if (phase === 'revision') {
      cta = `<button class="btn btn--primary btn--block" data-go="revision">${icon('wand-sparkles', 17)} 继续修稿 · 确认差异</button>`;
    } else if (phase === 'revised') {
      cta = `<button class="btn btn--primary btn--block" data-sheet="finalize">${icon('badge-check', 17)} 定稿并后处理</button>`;
    } else {
      cta = `<button class="btn btn--primary btn--block" data-action="goto-chapter-4">下一章：第 4 章 守塔人 ${icon('arrow-right', 16)}</button>`;
    }
    return `<section class="screen">
      ${projectTopbar('chapter', `正文 · 第 3 章 雾钟`)}
      <div class="chapter-top">
        <div class="chapter-kicker-row">
          <span class="chapter-kicker">${phase === 'final' ? '定稿 · 只读' : '草稿 · 可直接修改'}</span>
          <button class="version-pill" data-sheet="chapter-more">${phase === 'final' ? '<span style="color:var(--ok);font-weight:600">定稿</span>' : esc(s.versionLabel)} · ${c3words()} 字 ${icon('chevron-down', 13)}</button>
        </div>
        <div class="chapter-title-row"><span class="chapter-big-no">3</span><span class="chapter-big-title">雾钟</span>${phase === 'final' ? `<span class="chip chip--ok" style="margin-left:auto">${icon('check', 12, 2.4)} 定稿</span>` : ''}</div>
        ${phaseSteps()}
      </div>
      <div class="editor-scroll">
        <div class="paper-sheet">
          <div class="paper-sheet-head">
            <span class="hint">${s.isReopened ? '重开稿 · 原定稿保留在版本历史' : (phase === 'final' ? '定稿 · 只读，可查找' : (phase === 'revised' ? '修稿已合并 · 确认后可定稿' : '草稿 · 可自由修改'))}</span>
            <span class="saved-dot">${icon('check', 13, 2.4)} 已保存</span>
          </div>
          <div class="prose">${paras.map(p => `<p>${esc(p)}</p>`).join('')}</div>
        </div>
        ${running ? `<div class="card card--accent mt-12"><div class="row-between"><span class="row-center" style="font-size:13px;color:var(--accent);font-weight:600">${icon('loader-circle', 15)} ${s.writing ? '正文正在生成' : '后台任务运行中'}</span><button class="btn btn--ghost btn--xs" data-go="run">查看运行</button></div></div>` : ''}
        ${noteLine('选中文字可以批注；批注多了以后可以「统一修改」。', '', 'info').replace('note-line', 'note-line mt-12')}
      </div>
      <div class="selection-bar" role="toolbar" aria-label="本章工具">${tools}</div>
      <div class="sticky-cta sticky-cta--paper">${cta}</div>
    </section>`;
  };
  META.chapter = { title: '正文单章工作台 Chapter', phase: 'M1/M2 · 核心页', points: ['纸面是绝对主角：宋体 17.5sp / 行高 1.95、首行缩进两字，工具条和按钮都退到纸外。', '四段进度（写稿→审稿→修稿→定稿）贴在章名下方，主按钮随阶段自动变化：审稿 / 继续修稿 / 定稿并后处理 / 下一章。', '工具条只有 4–5 个触碰目标（查找 / 批注 / 审稿 / 版本 / 更多），全部 ≥40dp；桌面 Ctrl+F、Ctrl+K 等快捷键在移动端都有按钮等价。', '自己改/修稿合并后「已保存」常显；定稿后切换为只读提示，重新打开入口保留在工具条与更多菜单。'] };

  SCREENS.generating = function () {
    return `<section class="screen screen--surface">
      <header class="topbar">
        <button class="iconbtn" data-action="stop-generating" aria-label="收起并继续后台运行">${icon('chevron-down', 22)}</button>
        <div class="topbar-main"><div class="topbar-title">写第 3 章 · 雾钟</div><div class="topbar-sub">正文 · 流式生成 · ${s.writeModel === 'claude' ? 'Claude Sonnet 4.5' : s.writeModel === 'ollama' ? 'Qwen3 32B（本地）' : 'DeepSeek V3.2'}</div></div>
        <div class="topbar-actions"><span class="run-capsule">${icon('loader-circle', 13)} 生成中</span></div>
      </header>
      <div class="gen-head">
        <div class="gen-title-row"><div class="gen-status">${icon('loader-circle', 16)} <span id="gen-status-text">正在组装第 3 章上下文…</span></div><span class="num" id="gen-pct" style="font-size:20px">0%</span></div>
        <div class="progress mt-8"><i id="gen-fill" style="width:0%"></i></div>
        <div class="caption mt-8">蓝图 · 角色状态（第 3 章）· 世界观 · 前文摘要 · 知识库相关段落</div>
      </div>
      <div class="editor-scroll">
        <div class="gen-paper">
          <div class="gen-text" id="gen-text"><span class="caret"></span></div>
          <div class="gen-meta"><span id="gen-count">0 字</span><span>${s.threadDelayed ? `到期线索已延后到第 ${3 + s.threadDelayed} 章` : '本章任务：2 条线索'}</span></div>
        </div>
      </div>
      <div class="sticky-cta sticky-cta--bordered">
        <button class="btn btn--secondary" data-action="stop-generating">${icon('square', 15)} 停止</button>
        <button class="btn btn--primary" data-go="run">${icon('activity', 16)} 运行侧页</button>
      </div>
    </section>`;
  };
  META.generating = { title: '流式生成中 Generating', phase: 'M1 · 正文', points: ['生成页就是「正在写的纸」：正文逐句出现，光标呼吸；顶部显示进度百分比与正在做的事（组装上下文 / 写作中）。', '停止按钮在拇指区，停止后已写出的文字保留为草稿；收起图标把任务交给后台，运行侧页持续显示实时输出。', '底部注明上下文来源与线索处理状态，让作者知道 AI 此刻看到了什么。'] };

  /* ---- 审稿报告 ---- */
  SCREENS.review = function () {
    const selected = selectedFindingCount();
    const sum = { danger: 0, suggest: 0, check: 0 };
    D.FINDINGS.forEach(f => { if (f.level === '建议') sum.suggest++; else sum.check++; });
    return `<section class="screen">
      ${plainTopbar('审稿报告', '第 3 章 雾钟 · ' + esc(s.versionLabel), { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="review-summary">
          <div class="review-sum-cell review-sum-cell--danger"><b>${sum.danger}</b><span>严重</span></div>
          <div class="review-sum-cell review-sum-cell--warn"><b>${sum.suggest}</b><span>建议</span></div>
          <div class="review-sum-cell"><b>${sum.check}</b><span>待核实</span></div>
        </div>
        <div class="sub mb-12">${esc(D.REVIEW_SUMMARY)}</div>
        ${D.FINDINGS.map(f => {
          const on = Boolean(s.selectedFindings[f.id]);
          return `<div class="finding ${on ? 'is-on' : 'is-off'}" data-action="toggle-finding" data-id="${f.id}" role="checkbox" aria-checked="${on}" tabindex="0">
            <div class="finding-head"><span class="finding-check">${on ? icon('check', 14, 2.8) : ''}</span><div class="finding-main">
              <div class="finding-tag ${f.tone === 'warn' ? 'finding-tag--warn' : ''}">${esc(f.tag)} · ${esc(f.level)}</div>
              <div class="finding-text">${esc(f.text)}</div>
              <div class="finding-quote quote">${esc(f.quote)}</div>
              <div class="finding-advice">${icon('circle-check', 14)} ${esc(f.advice)}</div>
            </div></div>
          </div>`;
        }).join('')}
        <button class="add-opinion" data-action="toast" data-msg="添加我的意见（原型示意）">${icon('plus', 16)} 添加我的意见</button>
        <div class="overall-guide"><div class="field-label">总体修稿指导 <b>可选</b></div><textarea class="textarea" rows="3" placeholder="比如：保留雾的克制感，不要把守塔人写得太坏。"></textarea></div>
        ${noteLine('勾选的意见会用于修稿；修稿结果以差异给你确认，不会直接覆盖原稿。', 'accent', 'shield-check')}
      </div>
      <div class="sticky-cta sticky-cta--bordered">
        <button class="btn btn--primary btn--block ${selected === 0 ? 'is-disabled' : ''}" data-action="start-revision">${icon('wand-sparkles', 17)} 按 ${selected} 项意见修稿</button>
      </div>
    </section>`;
  };
  META.review = { title: '审稿报告 Review', phase: 'M2 · 正文', points: ['顶部三格统计（严重 / 建议 / 待核实）+ 一句总评，先给结论再看单条。', '意见卡片可整卡点选：勾选即纳入修稿；引用原文用书刊式左边线标示，便于扫读。', '「添加我的意见」与总体指导放在列表末尾；底部按钮实时显示「按 N 项意见修稿」，N=0 时禁用。'] };

  /* ---- 修稿差异确认 ---- */
  SCREENS.revision = function () {
    const acc = acceptedRevCount();
    return `<section class="screen">
      ${plainTopbar('修稿确认', '第 3 章 雾钟 · 逐段对比原稿', { cls: 'topbar--paper' })}
      <div class="screen-body">
        ${noteLine('修稿结果以差异显示，不会直接覆盖原稿。逐段决定用哪一版。', 'accent', 'shield-check')}
        <div class="diff-legend"><span><i class="legend-dot legend-dot--del"></i>删除</span><span><i class="legend-dot legend-dot--add"></i>新增</span><span class="grow"></span><span>采用 ${acc} / 3 段</span></div>
        ${D.REVISIONS.map(r => {
          const accepted = s.revState[r.id] === 'accepted';
          const view = s.revView[r.id] || 'new';
          const text = view === 'new' ? r.revisedHtml : r.original;
          return `<div class="diff-card ${accepted ? 'is-accepted' : 'is-rejected'}">
            <div class="diff-head"><span class="diff-no">${esc(r.title)}</span>
              <span class="diff-toggle"><button class="${view === 'old' ? 'is-on' : ''}" data-action="rev-view" data-id="${r.id}" data-val="old">原文</button><button class="${view === 'new' ? 'is-on' : ''}" data-action="rev-view" data-id="${r.id}" data-val="new">修稿</button></span>
            </div>
            <div class="diff-text">${r[view === 'new' ? 'revisedHtml' : 'original']}</div>
            <div class="caption mt-8">${esc(r.note)}</div>
            <div class="diff-actions">
              <button class="btn ${!accepted ? 'btn--primary' : 'btn--secondary'}" data-action="rev-decide" data-id="${r.id}" data-val="original">保留原文</button>
              <button class="btn ${accepted ? 'btn--primary' : 'btn--secondary'}" data-action="rev-decide" data-id="${r.id}" data-val="accepted">接受修稿</button>
            </div>
          </div>`;
        }).join('')}
      </div>
      <div class="sticky-cta sticky-cta--bordered sticky-cta--paper">
        <button class="btn btn--primary btn--block ${acc === 0 ? 'is-disabled' : ''}" data-action="finish-revision">完成修稿（采用 ${acc} / 3 段）</button>
      </div>
    </section>`;
  };
  META.revision = { title: '修稿差异确认 Revision', phase: 'M2 · 正文', points: ['像批改稿一样逐段确认：每段一张差异卡，原文/修稿可切换，底部明确二选一（保留原文 / 接受修稿）。', '红删绿增沿用纸墨语义；被采用的段落用绿色描边标记，不用只靠颜色——按钮状态本身也翻转。', '底部「完成修稿（采用 N/3 段）」实时计数，始终知道会改几段。'] };

  /* ---- 批注统一修改 ---- */
  SCREENS['annotation-diff'] = function () {
    const cards = [
      { no: '批注 1 · 林岚的疲惫感', quote: '批注：这里可以补一句她手的状态，让疲惫更具体。', html: '林岚把潮汐表压在值班室的窗台上，<span class="hl-del">用铅笔圈出昨夜的那一格</span><span class="hl-add">用冻得发僵的手指捏着铅笔，圈出昨夜的那一格</span>——钟声比往常早了一刻，潮水却没有任何变化。' },
      { no: '批注 2 · 守塔人的语气', quote: '批注：守塔人太干脆了，加一个小动作。', html: '守塔人<span class="hl-add">把烟斗在窗沿磕了磕，</span>说，雾钟是三十年前装上的，从那以后只坏过一次。' },
    ];
    return `<section class="screen">
      ${plainTopbar('批注统一修改', '第 3 章 雾钟 · 2 处批注', { cls: 'topbar--paper' })}
      <div class="screen-body">
        ${noteLine('红色为删除，绿色为新增。每处可以编辑、重新生成或接受；也可以「接受全部」。', '', 'info')}
        <div class="diff-legend"><span><i class="legend-dot legend-dot--del"></i>删除</span><span><i class="legend-dot legend-dot--add"></i>新增</span></div>
        ${cards.map(c => `<div class="diff-card is-accepted">
          <div class="diff-head"><span class="diff-no">${esc(c.no)}</span><span class="chip chip--ok">${icon('check', 12, 2.4)} 采用</span></div>
          <div class="quote mb-8">${esc(c.quote)}</div>
          <div class="diff-text">${c.html}</div>
          <div class="diff-actions"><button class="btn btn--secondary" data-action="toast" data-msg="编辑这一处修改（原型示意）">编辑</button><button class="btn btn--secondary" data-action="toast" data-msg="已重新生成这一处（原型示意）">重新生成</button></div>
        </div>`).join('')}
        ${noteLine('「批注历史版本」可以在版本历史里查看；取消不会改动任何原文。', '', 'history')}
      </div>
      <div class="sticky-cta sticky-cta--bordered sticky-cta--paper">
        <button class="btn btn--secondary" data-back>取消</button>
        <button class="btn btn--primary" data-action="finish-annotation">接受全部（2 处）</button>
      </div>
    </section>`;
  };
  META['annotation-diff'] = { title: '批注统一修改 Annotation Diff', phase: 'M2 · 正文', points: ['与修稿确认共用「差异卡」语言：批注原文用引文样式置顶，下面是生成的删改结果。', '每处都可以编辑或重新生成；底部「接受全部（2 处）」与取消并列，取消不改原文。'] };

  /* ---- 定稿后处理 ---- */
  SCREENS.finalizing = function () {
    const steps = [
      ['定稿正文写入知识库', '第 3 章 雾钟 · 5 个片段'],
      ['生成章节要点', '供后续章节的“前文摘要”使用'],
      ['更新角色状态与关系', '林岚、守塔人 · 冲突会进入待处理建议'],
    ];
    const pct = Math.round((s.finalizeStep / 3) * 100);
    return `<section class="screen screen--surface">
      ${plainTopbar('定稿 · 第 3 章 雾钟', '正文已保存 · 定稿后处理', { cls: 'topbar--surface', noBack: true })}
      <div class="screen-body">
        <div class="hero-block"><div class="eyebrow">定稿后处理</div><div class="display" id="fin-title">${s.finalizeStep >= 3 ? '第 3 章已定稿' : '正在整理这一章…'}</div><div class="hero-sub">正文已经安全保存。下面三步可以离开应用，完成后会通知你，失败也能单独重试。</div></div>
        <div class="card">
          <div class="row-between"><span class="row-center" id="fin-head" style="font-size:13px;font-weight:600">${s.finalizeStep >= 3 ? `${icon('badge-check', 16)} 三步全部完成` : `${icon('loader-circle', 16)} 正在处理`}</span><span class="num" style="font-size:20px" id="fin-pct">${pct}%</span></div>
          <div class="progress mt-8"><i id="fin-fill" style="width:${pct}%"></i></div>
          <div class="checklist mt-16">
            ${steps.map((st, i) => `<div class="check-row ${i < s.finalizeStep ? 'is-done' : i === s.finalizeStep && s.finalizeStep < 3 ? 'is-doing' : ''}" id="fin-step-${i}"><span class="st">${i < s.finalizeStep ? icon('check', 13, 2.6) : ''}</span><div class="grow"><b>${st[0]}</b><small>${st[1]}</small></div></div>`).join('')}
          </div>
        </div>
        <div id="fin-done" class="mt-16 ${s.finalizeStep >= 3 ? '' : 'is-hidden'}">
          <div class="card card--accent"><div class="row-center" style="color:var(--ok);font-weight:600;font-size:14px">${icon('circle-check', 18)} 定稿完成</div><div class="sub mt-4" style="color:var(--ink-2)">原稿已保留在版本历史；角色状态新增一条待处理建议。</div></div>
        </div>
        ${noteLine('后处理失败或取消时，正文已经保存；未完成的步骤可以在「运行侧页」里重试。', '', 'info')}
      </div>
      <div class="sticky-cta sticky-cta--bordered" id="fin-actions">
        ${s.finalizeStep >= 3
          ? `<button class="btn btn--secondary" data-action="next-chapter">继续写第 4 章</button><button class="btn btn--primary" data-action="finish-finalize">回到正文 ${icon('arrow-right', 16)}</button>`
          : `<button class="btn btn--secondary btn--block" data-action="toast" data-msg="可以先离开，完成后会通知你">转到后台</button>`}
      </div>
    </section>`;
  };
  META.finalizing = { title: '定稿后处理 Finalizing', phase: 'M2 · 正文', points: ['定稿确认后不把用户丢回列表：直接展示三步后处理的实时状态（入库 / 要点 / 角色状态），正文此时已保存。', '步骤完成后变成绿色勾选；全部完成出现「回到正文 / 继续写第 4 章」两个出口。', '明确告知“可以离开、失败可重试”，让长任务不焦虑。'] };

  /* ---- 重新打开修改 ---- */
  SCREENS.reopen = function () {
    const impact = [
      ['后续蓝图', '第 4–12 章 · 9 章', '替换定稿后，AI 会给这些未定稿章提修改建议，逐条由你接受或不用；不会直接改正文。', 'book-marked', ''],
      ['角色状态与关系', '林岚 · 守塔人', '第 3 章的角色状态与关系记录会重新计算，和设定不一致的结果进入待处理建议。', 'users', ''],
      ['线索确认', '2 条线索', '审稿判定在本章回收的线索，需要在重新定稿后再确认一次。', 'git-branch', 'impact-ic--warn'],
    ];
    return `<section class="screen">
      ${plainTopbar('重新打开修改', '第 3 章 雾钟 · 定稿', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="hero-block"><div class="eyebrow">重新打开修改</div><div class="display">替换定稿前，先看清影响</div><div class="hero-sub">当前定稿会复制成一份「重开稿」，照常编辑、审稿、修稿；确认替换前不会动原定稿。</div></div>
        <div class="group-title">这次替换会影响</div>
        <div class="impact-list">${impact.map(it => `<div class="impact-item"><span class="impact-ic ${it[4]}">${icon(it[3], 16)}</span><div class="impact-main"><b>${it[0]} <span class="chip chip--neutral" style="margin-left:4px">${it[1]}</span></b><span>${it[2]}</span></div></div>`).join('')}</div>
        <div class="mt-12">${noteLine('原定稿会留在版本历史里，标记为「已被替换的定稿」，只读。', '', 'history')}</div>
      </div>
      <div class="sticky-cta sticky-cta--bordered">
        <button class="btn btn--secondary" data-back>取消</button>
        <button class="btn btn--primary" data-action="reopen-confirm">复制为重开稿</button>
      </div>
    </section>`;
  };
  META.reopen = { title: '重新打开修改 Reopen', phase: 'M2 · 正文', points: ['把“影响清单”做成定稿前的必经屏：后续蓝图、角色状态、线索确认三类影响逐条说明，并强调“先复制成重开稿”。', '原定稿只读保留在版本历史——用户永远不会因为重改而丢掉旧定稿。'] };

  /* ============================================================
     资料页：剧情与伏笔 / 知识库 / 版本 / 回收站 / Skills / 统计
     ============================================================ */
  SCREENS.plot = function () {
    const filters = [['all', '全部 6'], ['due', '到期 2'], ['overdue', '逾期 1'], ['foreshadow', '伏笔 2']];
    const list = D.THREADS.filter(t => {
      if (s.plotFilter === 'all') return true;
      if (s.plotFilter === 'due') return t.status === 'due' || t.status === 'overdue' || t.status === 'assigned';
      if (s.plotFilter === 'overdue') return t.status === 'overdue';
      if (s.plotFilter === 'foreshadow') return t.kind === 'foreshadow';
      return true;
    });
    return `<section class="screen">
      ${plainTopbar('剧情与伏笔', '《灯塔》· 3 主线 · 2 支线 · 4 伏笔', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="tab-scroll" style="padding-left:0;padding-right:0">${filters.map(f => `<button class="tab-pill ${s.plotFilter === f[0] ? 'is-active' : ''}" data-action="plot-filter" data-val="${f[0]}">${f[1]}</button>`).join('')}</div>
        ${list.map(t => `<div class="thread-card">
          <div class="thread-head"><span class="thread-kind thread-kind--${t.kind}">${t.kind === 'foreshadow' ? icon('bookmark', 13) : t.kind === 'main' ? icon('git-branch', 13) : icon('route', 13)} ${t.kindLabel}</span><span class="chip chip--${t.badgeTone}">${t.badge}</span></div>
          <div class="thread-title">${esc(t.title)}</div>
          <div class="thread-desc mt-4">${esc(t.desc)}</div>
          <div class="thread-foot"><span class="thread-chapters">${icon('flag', 13)} 埋设 第 ${t.planted} 章 → 到期 第 ${t.due} 章</span>
            ${t.status === 'due' || t.status === 'overdue' ? `<span class="row-center" style="gap:4px">${t.status === 'overdue' ? `<button class="btn btn--primary btn--xs" data-action="toast" data-msg="已把「${esc(t.title)}」提前到第 3 章">本章推进</button>` : ''}<button class="btn btn--secondary btn--xs" data-action="toast" data-msg="已把「${esc(t.title)}」延后到第 4 章">延后一章</button></span>` : `<span class="chip chip--outline">${t.note}</span>`}
          </div>
        </div>`).join('')}
        ${noteLine('到期、逾期和指派到本章的线索，会自动写进第 3 章提示词并在审稿时核对。', 'accent', 'info')}
      </div>
      <div class="sticky-cta"><button class="btn btn--primary btn--block" data-action="toast" data-msg="新建线索表单（原型示意）">${icon('plus', 17)} 新建线索</button></div>
    </section>`;
  };
  META.plot = { title: '剧情与伏笔 Plot & Threads', phase: 'M2 · 资料', points: ['按“全部 / 到期 / 逾期 / 伏笔”过滤；每张线索卡用色+图标双编码标类型（主线 / 支线 / 伏笔）与到期状态。', '到期/逾期线索在卡片右下直接给操作：延后一章、本章推进，不用进详情页。'] };

  SCREENS.knowledge = function () {
    const filters = [['all', '全部'], ['final', '定稿'], ['ref', '参考资料'], ['split', '拆书']];
    const docs = D.KB_DOCS.filter(d => s.kbFilter === 'all' || (s.kbFilter === 'final' && d.tone === 'final') || (s.kbFilter === 'ref' && d.tag === '参考资料') || (s.kbFilter === 'split' && d.tag === '拆书'));
    const done = s.kbProgress >= 100 || !s.kbBuilding;
    return `<section class="screen">
      ${plainTopbar('知识库', '《灯塔》· 14 文档 · 286 片段', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="input-affix mb-12">${icon('search', 17)}<input placeholder="在知识库里搜索段落或关键词" data-action="toast" data-msg="输入关键词试试（原型示意）" /></div>
        <div class="kb-stats">
          <div class="kb-stat"><b>14</b><span>文档</span></div>
          <div class="kb-stat"><b>286</b><span>片段</span></div>
          <div class="kb-stat"><b>0</b><span>缺向量</span></div>
        </div>
        <div class="rebuild-card">
          <div class="rebuild-top"><span class="rebuild-ic">${icon('refresh-cw', 18)}</span><div class="grow"><div class="row-between"><b style="font-size:14px">${s.kbBuilding ? '向量索引重建中' : (s.kbProgress >= 100 ? '向量索引已建好' : '向量索引已停止')}</b><span class="caption">text-embedding-3-small</span></div><div class="caption mt-4">${s.kbBuilding ? `已建 ${Math.round(286 * s.kbProgress / 100)} / 286 片段 · 可以停止，之后只补剩下的` : (s.kbProgress >= 100 ? '286 个片段全部有向量，可以语义检索' : '进度已保存；点「继续补建」只处理剩下的片段')}</div></div></div>
          <div class="progress mt-12"><i style="width:${s.kbBuilding ? s.kbProgress : 0}%;${s.kbProgress >= 100 ? 'background:var(--ok)' : ''}"></i></div>
          <div class="row-between mt-12"><span class="caption">${icon('info', 13)} 重建时可以照常写作</span>${s.kbBuilding ? `<button class="btn btn--secondary btn--xs" data-action="kb-stop">停止</button>` : `<button class="btn btn--primary btn--xs" data-action="kb-continue">${icon('play', 13)} 继续补建</button>`}</div>
        </div>
        <div class="tab-scroll" style="padding-left:0;padding-right:0">${filters.map(f => `<button class="tab-pill ${s.kbFilter === f[0] ? 'is-active' : ''}" data-action="kb-filter" data-val="${f[0]}">${f[1]}</button>`).join('')}</div>
        <div class="list">${docs.map(d => `<button class="doc-row" data-action="toast" data-msg="查看文档：${esc(d.name)}（原型示意）"><span class="doc-ic ${d.tone === 'ref' ? 'doc-ic--ref' : ''}">${icon(d.tone === 'ref' ? 'book-open' : 'file-text', 17)}</span><span class="grow"><span class="doc-name">${esc(d.name)}</span><span class="doc-meta">${esc(d.meta)}</span></span><span class="chip chip--${d.tone === 'final' ? 'ok' : 'neutral'}">${d.tag}</span></button>`).join('')}</div>
        <div class="mt-12">${noteLine('补写中间章时，不会检索到该章及之后的定稿正文；没有向量模型时自动用本地全文检索。', '', 'shield-check')}</div>
      </div>
    </section>`;
  };
  META.knowledge = { title: '知识库 Knowledge Base', phase: 'M2 · 资料', points: ['顶部搜索 + 三格统计（文档 / 片段 / 缺向量）；重建卡片自带进度、停止、继续，并明确「可以照常写作」。', '文档按 定稿 / 参考资料 / 拆书 过滤；底部常驻时间线隔离说明，告诉作者不会剧透后文。'] };

  SCREENS.versions = function () {
    return `<section class="screen">
      ${plainTopbar('版本历史', '第 3 章 雾钟 · 3 个版本', { cls: 'topbar--surface' })}
      <div class="screen-body">
        ${D.VERSIONS.map(v => `<div class="card mb-12" style="${v.current ? 'box-shadow:0 0 0 1.5px var(--accent-line),var(--shadow-panel)' : ''}">
          <div class="row-between"><div class="row-center"><span class="row-ic ${v.current ? 'row-ic--accent' : ''}">${icon(v.current ? 'pen-line' : v.readonly ? 'lock' : 'history', 17)}</span><div><div class="title" style="font-size:15.5px">${esc(v.name)}</div><div class="caption mt-4">${esc(v.meta)}</div></div></div><span class="chip chip--${v.tone}">${v.badge}</span></div>
          ${v.current ? '' : `<div class="row-center mt-12" style="gap:8px"><button class="btn btn--secondary btn--sm" data-action="version-compare">与当前稿对比</button>${v.readonly ? '' : `<button class="btn btn--ghost btn--sm" data-action="version-restore">回退成新草稿</button>`}</div>`}
        </div>`).join('')}
        ${noteLine('回退会把旧稿复制成一份新草稿，不会删除现有版本，也不会直接覆盖当前稿。', '', 'info')}
      </div>
    </section>`;
  };
  META.versions = { title: '版本历史 Version History', phase: 'M2 · 资料', points: ['当前稿用黛蓝描边 + 标签标出；历史版本给「与当前稿对比」和「回退成新草稿」两个动作。', '被替换的定稿标为只读并注明「已被替换的定稿」。'] };

  SCREENS.trash = function () {
    return `<section class="screen">
      ${plainTopbar('回收站', '《灯塔》· 1 项', { cls: 'topbar--surface' })}
      <div class="screen-body">
        ${noteLine('定稿章删除后，正文与全部版本会进回收站，可以恢复或彻底删除。', '', 'info')}
        <div class="card mt-12">
          <div class="row-between"><div class="row-center"><span class="row-ic">${icon('trash-2', 17)}</span><div><div class="title" style="font-size:15.5px">第 3 章 雾钟（旧稿）</div><div class="caption mt-4">删除于 12-16 21:04 · 2,510 字 · 2 个版本</div></div></div><span class="chip chip--neutral">回收站</span></div>
          <div class="row-center mt-12" style="gap:8px"><button class="btn btn--secondary btn--sm" data-action="toast" data-msg="已恢复到原章节位置（原型示意）">恢复</button><button class="btn btn--ghost btn--sm" style="color:var(--danger)" data-sheet="confirm-delete">彻底删除…</button></div>
        </div>
        <div class="mt-12">${noteLine('蓝图的章节与草稿删除不进回收站，删了不能恢复。', '', 'alert-triangle')}</div>
      </div>
    </section>`;
  };
  META.trash = { title: '回收站 Trash', phase: 'M2 · 资料', points: ['回收站条目显示删除时间、字数、版本数；恢复与彻底删除并列，彻底删除走二次确认。', '明确写出“蓝图/草稿删除不进回收站”，避免误解。'] };

  SCREENS.skills = function () {
    const skills = [
      { name: '去 AI 味', desc: '去掉“仿佛”“不禁”“微微”这类套话，句子更短、更具体。', binds: ['写稿', '修稿'], on: true, src: 'SKILL.md · 1 个 references 文件' },
      { name: '冷硬派推理文风', desc: '克制、少形容词，对话推进情节。', binds: ['写稿'], on: true, src: 'SKILL.md · 2 个 references 文件' },
      { name: '海岸悬疑氛围', desc: '用潮汐、雾、盐霜等意象营造潮湿压抑的氛围。', binds: [], on: false, src: 'GitHub 导入' },
    ];
    return `<section class="screen">
      ${plainTopbar('写作 Skills', '《灯塔》· 2 个已启用', { cls: 'topbar--surface' })}
      <div class="screen-body">
        ${skills.map(k => `<div class="card mb-12">
          <div class="row-between"><div class="row-center"><span class="row-ic row-ic--accent">${icon('sparkles', 17)}</span><div><div class="title" style="font-size:15.5px">${esc(k.name)}</div><div class="caption mt-4">${esc(k.desc)}</div></div></div><span class="chip chip--${k.on ? 'ok' : 'neutral'}">${k.on ? '已启用' : '未启用'}</span></div>
          <div class="row-between mt-12"><div class="chip-row">${k.binds.length ? k.binds.map(b => `<span class="chip chip--accent">${b}</span>`).join('') : '<span class="chip chip--outline">未绑定阶段</span>'}</div><button class="btn btn--ghost btn--xs" data-action="toast" data-msg="Skill 设置（原型示意）">绑定 · 卸载</button></div>
          <div class="caption mt-8">${esc(k.src)}</div>
        </div>`).join('')}
        <div class="group-title mt-16">导入 Skill</div>
        <div class="list list--flat">
          <button class="row" data-action="toast" data-msg="SAF 选择 Skill 文件夹（原型示意）"><span class="row-ic">${icon('folder-open', 17)}</span><span class="row-main"><span class="row-title">从本机选 Skill 文件夹</span><span class="row-sub">文件夹里要有 SKILL.md</span></span><span class="row-chev">${icon('chevron-right', 18)}</span></button>
          <button class="row" data-action="toast" data-msg="SAF 选择单个 SKILL.md（原型示意）"><span class="row-ic">${icon('file-text', 17)}</span><span class="row-main"><span class="row-title">选择单个 SKILL.md</span><span class="row-sub">references 文本会一并装入</span></span><span class="row-chev">${icon('chevron-right', 18)}</span></button>
          <div class="row row--indent" style="align-items:flex-start"><span class="row-ic">${icon('link', 17)}</span><span class="row-main"><span class="row-title" style="margin-bottom:7px">从 GitHub 导入</span><div class="input-affix"><input placeholder="https://github.com/…/SKILL.md" /><button class="btn btn--primary btn--xs" data-action="toast" data-msg="先读取并展示内容，由你确认后再安装（原型示意）">读取</button></div></span></div>
        </div>
        <div class="mt-12">${noteLine('只支持自包含的提示词型 SKILL.md；脚本、hook、子代理和工具调用不会被安装，也不会在你的手机上执行。', '', 'shield-check')}</div>
      </div>
    </section>`;
  };
  META.skills = { title: '写作 Skills', phase: 'M2 · 设置 / 资料', points: ['已装 Skill 用卡片显示：名称、作用、绑定阶段（写稿/审稿/修稿/规划）与启用状态。', '导入入口分为本机文件夹、单个 SKILL.md、GitHub 地址；明确“先读取展示、由你确认、不执行代码”。'] };

  SCREENS.stats = function () {
    const days = [['五', 52], ['六', 68], ['日', 34], ['一', 78], ['二', 94], ['三', 58], ['四', 62]];
    return `<section class="screen">
      ${plainTopbar('写作统计', '《灯塔》· 每日目标 2,000 字', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="card">
          <div class="eyebrow">今日</div>
          <div class="row-between" style="align-items:baseline;margin-top:4px"><div><span class="num" style="font-size:44px">1,240</span><span class="sub" style="margin-left:6px">字</span></div><span class="chip chip--accent">目标 62%</span></div>
          <div class="progress mt-12"><i style="width:62%"></i></div>
          <div class="row-between mt-8"><span class="caption">每日目标 2,000 字</span><span class="caption">还差 760 字</span></div>
          <div class="divider"></div>
          <div class="stat-strip" style="box-shadow:none;background:transparent">
            <div class="stat-cell" style="padding-left:0"><b>6</b><span>连续写作（天）</span></div>
            <div class="stat-cell"><b>11.5k</b><span>本周字数</span></div>
            <div class="stat-cell"><b>${finalCount()}</b><span>定稿章节</span></div>
          </div>
        </div>
        <div class="group-title mt-16">最近 7 天</div>
        <div class="card" style="padding:16px 12px 12px">
          <div style="display:flex;align-items:flex-end;gap:8px;height:118px">
            ${days.map((d, i) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:6px;height:100%;justify-content:flex-end"><div style="width:100%;max-width:22px;height:${d[1]}%;border-radius:6px 6px 3px 3px;background:${i === 6 ? 'var(--accent)' : 'var(--accent-track)'}"></div><span class="caption">${d[0]}</span></div>`).join('')}
          </div>
          <div class="caption tc mt-8">最高峰：周二 1,960 字 · 今天 1,240 字</div>
        </div>
        <div class="group-title mt-16">每日目标</div>
        <div class="segmented"><button data-action="toast" data-msg="每日目标：1,000 字（原型示意）">1,000</button><button class="is-active">2,000</button><button data-action="toast" data-msg="每日目标：3,000 字（原型示意）">3,000</button></div>
      </div>
    </section>`;
  };
  META.stats = { title: '写作统计与每日目标', phase: 'M2 · 设置', points: ['一张卡讲完今天：大号斜体数字 + 目标进度条 + 连续天数 / 本周字数 / 定稿章节。', '7 天柱状图用黛蓝深浅区分今天；每日目标用分段控件快速切换。'] };

  /* ============================================================
     运行中心
     ============================================================ */
  SCREENS.run = function () {
    const tab = s.runTab;
    let body = '';
    if (tab === 'active') {
      if (s.runActive) {
        body = `<div class="run-card">
            <div class="run-card-head"><span class="run-ic" style="width:36px;height:36px;border-radius:10px;background:var(--accent-soft);color:var(--accent);display:grid;place-items:center">${icon('loader-circle', 18)}</span><div class="grow"><div class="run-card-title">写稿 · 第 3 章 雾钟</div><div class="run-card-sub">DeepSeek V3.2 · 用时 12 秒 · 正在流式输出</div></div><span class="run-capsule">${icon('loader-circle', 13)} 生成中</span></div>
            <div class="run-live">雾是从海面上一层一层爬上来的。林岚把潮汐表压在值班室的窗台上……<span class="caret"></span></div>
            <div class="run-foot"><span class="caption">已写 128 字 · 15 秒无进展会提示</span><div class="run-foot-actions"><button class="btn btn--secondary btn--sm" data-action="toast" data-msg="已暂停（原型示意）">暂停</button><button class="btn btn--secondary btn--sm" data-action="cancel-run">取消</button></div></div>
          </div>`;
      } else if (s.demoRun) {
        body = `<div class="run-card">
            <div class="run-card-head"><span style="width:36px;height:36px;border-radius:10px;background:var(--accent-soft);color:var(--accent);display:grid;place-items:center">${icon('list-checks', 18)}</span><div class="grow"><div class="run-card-title">审稿 · 第 3 章 雾钟</div><div class="run-card-sub">DeepSeek V3.2 · 用时 8 秒 · 正在核对人物时间线</div></div><span class="run-capsule">${icon('loader-circle', 13)} 42%</span></div>
            <div class="run-live">正在对照第 3 章人物状态、到期线索与前文摘要，整理审稿意见……<span class="caret"></span></div>
            <div class="progress mt-12"><i style="width:42%"></i></div>
            <div class="run-foot"><span class="caption">实时输出会逐句出现在这里</span><div class="run-foot-actions"><button class="btn btn--secondary btn--sm" data-action="toast" data-msg="已暂停审稿（原型示意）">暂停</button><button class="btn btn--secondary btn--sm" data-action="cancel-run">取消</button></div></div>
          </div>`;
      } else {
        body = `<div class="empty"><div class="empty-ic">${icon('coffee', 26)}</div><b>现在没有进行中的任务</b><span>去写一章，或从历史里点开一次运行看看。</span></div>`;
      }
      if (!s.recoveryDismissed && !s.recoveryUsed) {
        body += `<div class="recovery-card">
            <div class="recovery-head">${icon('alert-triangle', 14)} 上次生成中断 · 已保留 214 字</div>
            <div class="recovery-title">写稿 · 第 3 章 雾钟</div>
            <div class="recovery-excerpt">守塔人说，雾钟是三十年前装上的，从那以后只坏过一次。那一次，北堤外沉了一条船，船名至今没人能在档案里找到……</div>
            <div class="recovery-actions"><button class="btn btn--primary btn--xs" data-action="recovery-use">采用</button><button class="btn btn--secondary btn--xs" data-action="recovery-copy">复制</button><button class="btn btn--ghost btn--xs" data-action="recovery-dismiss">不再恢复</button></div>
          </div>`;
      }
      if (s.recoveryUsed) body += `<div class="mt-12">${noteLine('已采用恢复内容：写第 3 章 · 草稿 v1 已更新。', 'ok', 'circle-check')}</div>`;
      body += `<div class="mt-12">${noteLine('离开应用后，写作、审稿、定稿和批量创作会在前台服务里继续；完成后发通知。', '', 'bell')}</div>`;
      if (!s.runActive && !s.demoRun && (s.recoveryDismissed || s.recoveryUsed)) {
        body += `<div class="mt-12"><button class="btn btn--secondary btn--block" data-action="run-tab" data-val="history">查看运行历史</button></div>`;
      }
    } else if (tab === 'history') {
      body = `<div class="caption mb-12">最近 4 次运行 · 模型调用与 tokens 消耗都能在这里查到</div>` + D.RUN_HISTORY.map(h => `<button class="history-item" data-action="toast" data-msg="打开运行详情：${esc(h.title)}（原型示意）"><span class="hist-ic ${h.tone === 'fail' ? 'hist-ic--fail' : h.tone === 'cancel' ? 'hist-ic--cancel' : ''}">${icon(h.tone === 'cancel' ? 'square' : h.tone === 'ok' && h.icon === 'list-checks' ? 'list-checks' : h.tone === 'ok' && h.icon === 'badge-check' ? 'badge-check' : h.tone === 'ok' ? 'pen-line' : 'x', 16)}</span><span class="grow"><span class="hist-title">${esc(h.title)}</span><span class="hist-sub">${esc(h.sub)}</span></span><span class="hist-cost"><b>${h.cost}</b>${h.costLabel}</span></button>`).join('');
    } else {
      const diag = [['桥接通道', '207 / 207 已实现'], ['IPC 平均往返', '14 ms'], ['1 MB 文本往返', '210 ms'], ['SQLite 引擎', 'node:sqlite · WAL 正常'], ['前台服务', s.runActive || s.demoRun ? '运行中 · dataSync' : '未运行'], ['上次崩溃', '无']];
      body = diag.map(d => `<div class="diag-row"><span>${d[0]}</span><code>${d[1]}</code></div>`).join('') + `<div class="mt-12">${noteLine('诊断不含 API Key、提示词与正文，不会自动上传。', '', 'shield-check')}</div><button class="btn btn--secondary btn--block mt-12" data-action="copy-diag">${icon('copy', 16)} 复制诊断信息</button>`;
    }
    return `<section class="screen">
      <header class="topbar">${s.stack.length ? `<button class="iconbtn" data-back aria-label="返回">${icon('arrow-left', 22)}</button>` : ''}<div class="topbar-main" style="padding-left:${s.stack.length ? '2px' : '10px'}"><div class="topbar-title" style="font:600 22px/1.2 var(--font-display)">运行</div><div class="topbar-sub">所有生成任务都在这里，实时可见、可取消</div></div></header>
      <div class="run-top-tabs"><div class="segmented"><button class="${tab === 'active' ? 'is-active' : ''}" data-action="run-tab" data-val="active">进行中${(s.runActive || s.demoRun) ? ' · 1' : ''}</button><button class="${tab === 'history' ? 'is-active' : ''}" data-action="run-tab" data-val="history">历史</button><button class="${tab === 'diagnostic' ? 'is-active' : ''}" data-action="run-tab" data-val="diagnostic">诊断</button></div></div>
      <div class="screen-body">${body}</div>
      ${bottomNav('run')}
    </section>`;
  };
  META.run = { title: '运行中心 Run Center', phase: '根壳 · 底部导航 2/3', points: ['三页签：进行中 / 历史 / 诊断。进行中显示实时输出、进度与暂停/取消；失败或中断留下恢复卡片（采用 / 复制 / 不再恢复）。', '历史记录展示用时与 tokens；诊断页只放桥接、SQLite、前台服务等健康数据，可一键复制。', '与系统通知配合：后台生成完成/失败发通知，点击回到对应任务。'] };

  /* ============================================================
     设置 / 模型 / 关于 / 参与计划
     ============================================================ */
  SCREENS.settings = function () {
    const setRow = (ic, title, sub, attrs, end) => `<button class="row" ${attrs || ''}><span class="row-ic">${icon(ic, 17)}</span><span class="row-main"><span class="row-title">${title}</span>${sub ? `<span class="row-sub">${sub}</span>` : ''}</span><span class="row-end">${end || ''}${icon('chevron-right', 18) + ''}</span></button>`;
    return `<section class="screen">
      <header class="topbar">${s.stack.length ? `<button class="iconbtn" data-back aria-label="返回">${icon('arrow-left', 22)}</button>` : ''}<div class="topbar-main" style="padding-left:${s.stack.length ? '2px' : '10px'}"><div class="topbar-title" style="font:600 22px/1.2 var(--font-display)">设置</div><div class="topbar-sub">模型、写作、外观与关于</div></div><div class="topbar-actions"><button class="iconbtn" data-go="search" aria-label="搜索">${icon('search', 21)}</button></div></header>
      <div class="screen-body">
        <div class="group">
          <div class="group-title">模型</div>
          <div class="list">
            <button class="row" data-go="models"><span class="row-ic row-ic--accent">${icon('cpu', 17)}</span><span class="row-main"><span class="row-title">AI 模型</span><span class="row-sub">默认 DeepSeek V3.2 · 3 个模型</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
            <button class="row" data-go="models"><span class="row-ic">${icon('layers', 17)}</span><span class="row-main"><span class="row-title">检索与重排模型</span><span class="row-sub">text-embedding-3-small · bge-reranker-v2</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
          </div>
        </div>
        <div class="group">
          <div class="group-title">写作</div>
          <div class="list">
            <button class="row" data-go="skills"><span class="row-ic">${icon('sparkles', 17)}</span><span class="row-main"><span class="row-title">写作 Skills</span><span class="row-sub">2 个已启用 · 去 AI 味、冷硬派推理文风</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
            <button class="row" data-action="toast" data-msg="内置提示词模板 + 自定义提示词（原型示意）"><span class="row-ic">${icon('file-text', 17)}</span><span class="row-main"><span class="row-title">提示词</span><span class="row-sub">内置模板 + 自定义提示词</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
            <button class="row" data-go="stats"><span class="row-ic">${icon('bar-chart-3', 17)}</span><span class="row-main"><span class="row-title">写作统计与每日目标</span><span class="row-sub">今日 1,260 / 2,000 字</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
          </div>
        </div>
        <div class="group">
          <div class="group-title">外观与语言</div>
          <div class="list">
            <div class="row" style="min-height:58px"><span class="row-ic">${icon('palette', 17)}</span><span class="row-main"><span class="row-title">主题</span></span><span class="row-end"><span class="segmented" style="width:156px">${['light', 'dark', 'follow'].map(v => `<button class="${s.themeChoice === v ? 'is-active' : ''}" data-action="set-theme" data-val="${v}">${v === 'light' ? '浅色' : v === 'dark' ? '深色' : '跟随'}</button>`).join('')}</span></span></div>
            <div class="row" style="min-height:58px"><span class="row-ic">${icon('bell', 17)}</span><span class="row-main"><span class="row-title">后台通知</span><span class="row-sub">写作、审稿、定稿和批量完成后提醒我</span></span><button class="switch ${s.notify ? 'is-on' : ''}" data-action="toggle-notify" role="switch" aria-checked="${s.notify}" aria-label="后台通知"></button></div>
            <button class="row" data-action="toast" data-msg="原型仅演示中文界面；实际支持中文 / English / 日本語"><span class="row-ic">${icon('languages', 17)}</span><span class="row-main"><span class="row-title">界面语言</span><span class="row-sub">${esc(s.lang)} · 作品写作语言在「设定」里单独设置</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
          </div>
        </div>
        <div class="group">
          <div class="group-title">其他</div>
          <div class="list">
            <button class="row" data-go="participation"><span class="row-ic">${icon('feather', 17)}</span><span class="row-main"><span class="row-title">参与改进计划</span><span class="row-sub">${s.participate ? '已参与 · 每周匿名发送一次' : '未参与 · 自愿开启，随时退出'}</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
            <button class="row" data-go="about"><span class="row-ic">${icon('info', 17)}</span><span class="row-main"><span class="row-title">关于与更新</span><span class="row-sub">1.5.6-android.1</span></span><span class="row-end"><span class="chip chip--accent">可更新</span>${icon('chevron-right', 18)}</span></button>
            <button class="row" data-action="toast" data-msg="数据保存在应用私有目录；系统自动备份已关闭（原型示意）"><span class="row-ic">${icon('hard-drive', 17)}</span><span class="row-main"><span class="row-title">数据与存储</span><span class="row-sub">应用私有目录 · 系统自动备份已关闭</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
          </div>
        </div>
        <div class="settings-footer">书童 Pagekin · Android 设计原型 v0.1<br/>纸墨设计 · GPL-3.0 · 作品只保存在本机</div>
      </div>
      ${bottomNav('settings')}
    </section>`;
  };
  META.settings = { title: '设置 Settings', phase: '根壳 · 底部导航 3/3', points: ['分组列表（模型 / 写作 / 外观与语言 / 其他）：每行 56dp 高、图标 + 标题 + 一行副标题 + 右侧当前值或开关。', '主题三段控件直接内嵌；后台通知用原生感开关；版本更新在「关于与更新」右侧给「可更新」提示。'] };

  SCREENS.models = function () {
    return `<section class="screen">
      ${plainTopbar('AI 模型', '3 个生成模型 · 2 个检索模型', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="group-title">生成模型</div>
        ${D.MODELS.map(m => `<button class="model-card ${m.default ? 'is-default' : ''}" data-go="model-form" data-model="${m.id}">
          <span class="model-logo model-logo--${m.logo}">${m.mark}</span>
          <span class="grow"><span class="row-between"><b style="font:600 15.5px/1.3 var(--font-display)">${esc(m.name)}</b>${m.default ? `<span class="chip chip--accent">${icon('check', 12, 2.4)} 默认模型</span>` : ''}</span><span class="sub" style="font-size:12px;margin-top:2px">${esc(m.sub)}</span><span class="chip-row mt-8">${m.tags.filter(t => t !== '默认模型').map(t => `<span class="chip chip--neutral">${t}</span>`).join('')}</span></span>
        </button>`).join('')}
        <div class="group-title mt-16">检索与重排</div>
        <button class="model-card" data-go="model-form" data-model="embed"><span class="model-logo model-logo--embed">E</span><span class="grow"><span class="row-between"><b style="font:600 15.5px/1.3 var(--font-display)">text-embedding-3-small</b><span class="chip chip--ok">已连接</span></span><span class="sub" style="font-size:12px;margin-top:2px">向量模型 · OpenAI · 1536 维</span></span></button>
        <button class="model-card" data-go="model-form" data-model="rerank"><span class="model-logo model-logo--rerank">R</span><span class="grow"><span class="row-between"><b style="font:600 15.5px/1.3 var(--font-display)">bge-reranker-v2</b><span class="chip chip--neutral">可选</span></span><span class="sub" style="font-size:12px;margin-top:2px">重排模型 · 先多召回再重排；失败时按原顺序返回</span></span></button>
        <div class="mt-12">${noteLine('向量模型用于知识库语义检索；没有配置时自动使用本地全文检索。', '', 'info')}</div>
      </div>
      <div class="sticky-cta"><button class="btn btn--primary btn--block" data-go="model-form">${icon('plus', 17)} 添加模型</button></div>
    </section>`;
  };
  META.models = { title: 'AI 模型列表', phase: 'M1 · 设置', points: ['生成模型卡：品牌字标 + 名称 + 协议/上下文/地址 + 用途标签（写稿/审稿/修稿…），默认模型带黛蓝描边与勾。', '检索与重排模型单独分组，标注「可选」与失败回退。'] };

  SCREENS['model-form'] = function () {
    const providers = [['deepseek', 'DeepSeek'], ['openai', 'OpenAI 兼容'], ['anthropic', 'Anthropic'], ['gemini', 'Gemini'], ['ollama', 'Ollama']];
    const test = s.modelTest;
    const testBox = test === 'testing'
      ? `<div class="test-result test-result--idle">${icon('loader-circle', 16)} 正在连接 api.deepseek.com…</div>`
      : test === 'ok'
        ? `<div class="test-result test-result--ok">${icon('circle-check', 16)} 连接成功 · 延迟 612 ms · 支持流式输出</div>`
        : `<div class="test-result test-result--idle">${icon('info', 16)} 保存前先测试一下连接；Key 只会保存在本机 Keystore 里。</div>`;
    const isOllama = s.provider === 'ollama';
    const isEmbed = false;
    return `<section class="screen">
      ${plainTopbar('模型配置', '只保存在本机，可用 Keystore 加密', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="group-title">服务商</div>
        <div class="provider-grid">${providers.map(p => `<button class="provider-chip ${s.provider === p[0] ? 'is-on' : ''}" data-action="provider" data-val="${p[0]}">${p[1]}</button>`).join('')}</div>
        <div class="card mt-12">
          <label class="field"><span class="field-label">显示名称</span><input class="input" value="${isOllama ? 'Qwen3 32B（本地）' : 'DeepSeek V3.2'}" /></label>
          <label class="field"><span class="field-label">Base URL <b>允许局域网 HTTP 仅限私有地址</b></span><input class="input" value="${isOllama ? 'http://192.168.1.20:11434/v1' : 'https://api.deepseek.com/v1'}" /></label>
          ${isOllama ? '' : `<label class="field"><span class="field-label">API Key</span><input class="input" type="password" value="sk-demo-not-a-real-key" /></label>`}
          <label class="field"><span class="field-label">模型名</span><input class="input" value="${isOllama ? 'qwen3:32b' : 'deepseek-chat'}" /></label>
          <div class="field"><div class="field-label">生成参数</div>
            <div class="input-row"><div class="input-affix"><span class="unit-tag">上下文</span><input inputmode="numeric" value="64000" /></div><div class="input-affix"><span class="unit-tag">输出上限</span><input inputmode="numeric" value="8192" /></div></div>
          </div>
        </div>
        <button class="btn btn--secondary btn--block mt-12" data-action="model-test">${icon('zap', 16)} ${test === 'testing' ? '正在测试…' : '测试连接'}</button>
        <div id="test-box">${testBox}</div>
        ${noteLine('API Key 使用 Android Keystore 加密保存，不会出现在日志、导出或系统备份里。', '', 'shield-check')}
      </div>
      <div class="sticky-cta"><button class="btn btn--secondary" data-back>取消</button><button class="btn btn--primary" data-action="save-model">保存模型</button></div>
    </section>`;
  };
  META['model-form'] = { title: '模型配置 Model Form', phase: 'M1 · 设置', points: ['服务商用 chip 选择，切换 Ollama 时自动隐藏 API Key 字段；字段分三组：连接（名称/URL/Key/模型名）与参数。', '「测试连接」置于保存之前，并给出内联结果（成功显示延迟与流式支持）；Key 用密码框 + Keystore 说明。'] };

  SCREENS.about = function () {
    return `<section class="screen">
      ${plainTopbar('关于与更新', '书童 Pagekin', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="about-logo"><span class="brand-mark"></span><div class="about-name">书童 Pagekin</div><div class="about-tag">你主笔，书童打下手。</div></div>
        <div class="update-card">
          <div class="row-between"><div class="eyebrow">发现新版本</div><span class="chip chip--accent">可更新</span></div>
          <div class="update-ver mt-8"><b>1.5.7</b><span>· 约 38 MB · 2026-12-16</span></div>
          <div class="sub mt-4">修复了长章节输入时输入法抖动的问题；知识库重建可以断点继续。</div>
          <button class="btn btn--primary btn--sm mt-12" data-action="update-install">${icon('download', 15)} 下载并安装</button>
          <div class="caption mt-8">仅 GitHub 直装版在这里自更新；Play 版由商店负责更新，不申请安装未知应用权限。</div>
        </div>
        <div class="list mt-16">
          <div class="row"><span class="row-ic">${icon('info', 17)}</span><span class="row-main"><span class="row-title">当前版本</span><span class="row-sub">1.5.6-android.1 · 对应桌面 v1.5.6</span></span><span class="row-end">最新</span></div>
          <button class="row" data-action="toast" data-msg="GPL-3.0：随包提供许可证与对应源码获取方式"><span class="row-ic">${icon('scale', 17)}</span><span class="row-main"><span class="row-title">开源许可</span><span class="row-sub">GPL-3.0 · 书童 Pagekin 及其安卓衍生版</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
          <button class="row" data-action="toast" data-msg="第三方声明：字体、Node.js/V8/OpenSSL/ICU/libuv 等"><span class="row-ic">${icon('file-text', 17)}</span><span class="row-main"><span class="row-title">第三方声明</span><span class="row-sub">字体、内嵌运行时与依赖的许可</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
          <button class="row" data-action="toast" data-msg="作品与提示词只在本机；使用云端模型时相关上下文发送给你选择的服务商"><span class="row-ic">${icon('shield-check', 17)}</span><span class="row-main"><span class="row-title">隐私说明</span><span class="row-sub">作品只保存在本机；云端模型的数据流向在这里写明</span></span><span class="row-end">${icon('chevron-right', 18)}</span></button>
        </div>
      </div>
    </section>`;
  };
  META.about = { title: '关于与更新 About', phase: 'M3 · 发布', points: ['品牌区只放 Logo、名字与一句定位；更新卡突出新版本号、体积、更新说明和唯一主按钮「下载并安装」。', '注明直装版自更新 / Play 版商店更新的差异；开源许可、第三方声明与隐私说明均可点开。'] };

  SCREENS.participation = function () {
    return `<section class="screen">
      ${plainTopbar('参与改进计划', '自愿参加，随时退出', { cls: 'topbar--surface' })}
      <div class="screen-body">
        <div class="card">
          <div class="row-between"><div class="row-center"><span class="row-ic row-ic--accent">${icon('feather', 17)}</span><div><div class="title" style="font-size:15.5px">参与改进计划</div><div class="caption mt-4">每周匿名发送一次功能使用情况</div></div></div><button class="switch ${s.participate ? 'is-on' : ''}" data-action="toggle-participate" role="switch" aria-checked="${s.participate}" aria-label="参与改进计划"></button></div>
        </div>
        <div class="sub mt-12">帮我们决定增强什么、去掉什么。参与前可以先看会发送哪些内容；不参与不影响任何功能。</div>
        <div class="group-title mt-16">下次会发送（每周一次）</div>
        <div class="card">
          <div class="checklist">
            <div class="check-row"><span class="st" style="border:0;background:var(--accent-soft);color:var(--accent)">${icon('check', 13, 2.6)}</span><div class="grow"><b>版本与系统概况</b><small>应用版本、Android 版本、设备内存档位</small></div></div>
            <div class="check-row"><span class="st" style="border:0;background:var(--accent-soft);color:var(--accent)">${icon('check', 13, 2.6)}</span><div class="grow"><b>作品规模区间</b><small>章数区间、定稿章数区间、角色数区间</small></div></div>
            <div class="check-row"><span class="st" style="border:0;background:var(--accent-soft);color:var(--accent)">${icon('check', 13, 2.6)}</span><div class="grow"><b>首次配置与进度</b><small>是否完成首次配置、首次写作进度</small></div></div>
          </div>
          <div class="divider"></div>
          <div class="note-line note-line--ok">${icon('shield-check', 14)}<span><b>不会发送：</b>写作内容、书名、提示词、角色名、文件路径、API Key。</span></div>
        </div>
        <button class="btn btn--ghost btn--block mt-8" data-action="toast" data-msg="展示下次将发送的完整原文（原型示意）">查看将要发送的完整原文</button>
        ${noteLine('在「设置 → 参与改进计划」里可以随时退出。', '', 'info')}
      </div>
    </section>`;
  };
  META.participation = { title: '参与改进计划 Participation', phase: 'M2/M3 · 设置', points: ['先给开关，再讲清楚会发什么、绝不发什么；用勾选列表把“匿名”落到具体字段。', '提供“查看完整原文”入口与随时退出说明，不默认勾选。'] };

  /* ============================================================
     底部抽屉
     ============================================================ */
  function sheetFrame(opts) {
    return `<div class="sheet-scrim" data-scrim>
      <div class="sheet ${opts.tall ? 'sheet--tall' : ''}" role="dialog" aria-modal="true" aria-label="${esc(opts.title)}">
        <div class="sheet-handle"></div>
        <div class="sheet-head"><div class="sheet-head-main"><div class="sheet-title">${opts.title}</div>${opts.sub ? `<div class="sheet-sub">${opts.sub}</div>` : ''}</div><button class="iconbtn sheet-close" data-close-sheet aria-label="关闭">${icon('x', 21)}</button></div>
        <div class="sheet-body">${opts.body}</div>
        ${opts.foot ? `<div class="sheet-foot">${opts.foot}</div>` : ''}
      </div>
    </div>`;
  }

  SHEETS['write-options'] = function () {
    const n = s.viewChapter || 3;
    const c = D.CHAPTERS[n - 1] || D.CHAPTERS[2];
    const models = [
      ['deepseek', 'DeepSeek V3.2', '默认 · 写稿最稳 · 64k 上下文', 'deepseek', 'DS'],
      ['claude', 'Claude Sonnet 4.5', '更擅长长段落与人物语气', 'anthropic', 'C'],
      ['ollama', 'Qwen3 32B', '本地局域网模型 · 不花 token', 'embed', 'Q'],
    ];
    const threadBox = s.threadDelayed
      ? `<div class="card card--sunken card--pad-sm"><div class="row-between"><span class="row-center" style="font-size:13px">${icon('git-branch', 16)} 到期线索已延后到第 ${3 + s.threadDelayed} 章</span><button class="btn btn--ghost btn--xs" data-action="thread-delay" data-val="undo">撤销</button></div><div class="caption mt-4">本章只处理：伏笔 · 钟绳上的纸条（本章埋设）</div></div>`
      : `<div class="card card--sunken card--pad-sm"><div class="row-between"><span class="row-center" style="font-size:13px;font-weight:600">${icon('git-branch', 16)} 本章要处理 2 条线索</span><span class="row-center" style="gap:4px"><button class="btn btn--secondary btn--xs" data-action="thread-delay" data-val="1">延后一章</button><button class="btn btn--secondary btn--xs" data-action="thread-delay" data-val="3">延后三章</button></span></div><div class="caption mt-8">主线 · 雾钟为何提前敲响 <span class="chip chip--accent">到期</span> · 伏笔 · 钟绳上的纸条 <span class="chip chip--warn">本章埋设</span></div></div>`;
    return sheetFrame({
      title: `写第 ${n} 章 · ${esc(c.title)}`,
      sub: '按第 ' + n + ' 章时间线组装上下文：蓝图、角色、前文摘要与相关线索',
      body: `<div class="field-label">用哪个模型写</div>
        <div>${models.map(m => `<button class="opt ${s.writeModel === m[0] ? 'is-on' : ''}" data-action="write-model" data-val="${m[0]}"><span class="opt-radio"></span><span class="opt-main"><span class="opt-title">${m[1]}</span><span class="opt-desc">${m[2]}</span></span></button>`).join('')}</div>
        <div class="field mt-12"><div class="field-label">作者指导 <b>可选</b></div><textarea class="textarea" id="write-guide" rows="3" placeholder="比如：雾钟的异常写得再克制一点，别急着解释。">${esc(s.writeGuide)}</textarea></div>
        <div class="mt-12">${threadBox}</div>
        ${noteLine('生成结果先成为草稿，不会覆盖任何已有内容；可随时停止。', '', 'shield-check').replace('note-line', 'note-line mt-12')}`,
      foot: `<button class="btn btn--secondary" data-close-sheet>取消</button><button class="btn btn--primary" data-action="start-writing">${icon('pen-line', 16)} 开始写第 ${n} 章</button>`,
    });
  };

  SHEETS.finalize = function () {
    return sheetFrame({
      title: '定稿第 3 章？',
      sub: '定稿后正文只读；先确认这次定稿会带来的影响。',
      body: `<div class="impact-list">
          <div class="impact-item"><span class="impact-ic">${icon('book-marked', 16)}</span><div class="impact-main"><b>后续蓝图 <span class="chip chip--neutral" style="margin-left:4px">第 4–12 章 · 9 章</span></b><span>定稿后，AI 会给未定稿的后续章提蓝图修改建议，逐条由你接受或不用；不会直接改正文。</span></div></div>
          <div class="impact-item"><span class="impact-ic">${icon('users', 16)}</span><div class="impact-main"><b>角色状态与关系</b><span>林岚、守塔人更新到第 3 章时间线；和设定不一致时进入待处理建议。</span></div></div>
          <div class="impact-item"><span class="impact-ic impact-ic--warn">${icon('git-branch', 16)}</span><div class="impact-main"><b>线索确认 <span class="chip chip--neutral" style="margin-left:4px">2 条</span></b><span>审稿判定在本章回收的线索，定稿后由你确认。</span></div></div>
        </div>
        <div class="mt-12">${noteLine('定稿后仍可「重新打开修改」；原定稿会留在版本历史里，只读。', '', 'history')}</div>`,
      foot: `<button class="btn btn--secondary" data-close-sheet>再想想</button><button class="btn btn--primary" data-action="confirm-finalize">${icon('badge-check', 16)} 确认定稿</button>`,
    });
  };

  SHEETS.find = function () {
    return sheetFrame({
      title: '查找与替换',
      sub: '第 3 章 雾钟 · 共 ' + s.findTotal + ' 处',
      body: `<div class="input-affix"><span class="row-ic row-ic--plain">${icon('search', 17)}</span><input id="find-input" value="雾" aria-label="查找内容" /></div>
        <div class="row-between mt-8"><span class="caption">第 ${s.findIndex} / ${s.findTotal} 处</span><span class="row-center"><button class="iconbtn" data-action="find-prev" aria-label="上一处" style="width:36px;height:36px">${icon('chevron-up', 18)}</button><button class="iconbtn" data-action="find-next" aria-label="下一处" style="width:36px;height:36px">${icon('chevron-down', 18)}</button></span></div>
        <div class="divider"></div>
        <div class="input-affix"><input id="replace-input" placeholder="替换为…" aria-label="替换内容" /></div>
        <div class="row-center mt-12"><button class="btn btn--secondary btn--sm" data-action="find-replace-one">替换</button><button class="btn btn--secondary btn--sm" data-action="find-replace-all">全部替换</button></div>
        ${noteLine('定稿章只能查找；替换后可以用撤销恢复。', '', 'info').replace('note-line', 'note-line mt-12')}`,
      foot: `<button class="btn btn--secondary" data-close-sheet>关闭</button><button class="btn btn--primary" data-action="find-next">查找下一处 ${icon('arrow-right', 15)}</button>`,
    });
  };

  SHEETS.annotations = function () {
    return sheetFrame({
      title: '批注',
      sub: '第 3 章 雾钟 · 2 条批注',
      body: `<div class="card card--flat mb-12"><div class="quote">林岚把潮汐表压在值班室的窗台上，用铅笔圈出昨夜的那一格。</div><div class="row-between mt-8"><span class="chip chip--accent">批注 1 · 林岚的疲惫感</span><button class="btn btn--ghost btn--xs" data-action="toast" data-msg="编辑批注（原型示意）">编辑</button></div><div class="sub mt-8">这里可以补一句她手的状态，让疲惫更具体。</div></div>
        <div class="card card--flat"><div class="quote">守塔人说，雾钟是三十年前装上的，从那以后只坏过一次。</div><div class="row-between mt-8"><span class="chip chip--accent">批注 2 · 守塔人的语气</span><button class="btn btn--ghost btn--xs" data-action="toast" data-msg="编辑批注（原型示意）">编辑</button></div><div class="sub mt-8">守塔人太干脆了，加一个小动作。</div></div>
        <button class="add-opinion" style="color:var(--accent)" data-action="toast" data-msg="在正文选中文字后点「添加批注」（原型示意）">${icon('plus', 16)} 添加批注</button>
        ${noteLine('一章里有多处批注时，可以交给模型一起改，结果按处给你逐处确认。', '', 'info')}`,
      foot: `<button class="btn btn--secondary" data-action="annotations-history">批注历史版本</button><button class="btn btn--primary" data-action="annotate-unify">统一修改（2 处）</button>`,
    });
  };

  SHEETS['chapter-more'] = function () {
    const row = (ic, title, sub, attrs, danger) => `<button class="row row--indent" ${attrs} style="${danger ? 'color:var(--danger)' : ''}"><span class="row-ic" style="${danger ? 'color:var(--danger);background:var(--danger-soft)' : ''}">${icon(ic, 17)}</span><span class="row-main"><span class="row-title">${title}</span><span class="row-sub">${sub}</span></span><span class="row-chev">${icon('chevron-right', 18)}</span></button>`;
    return sheetFrame({
      title: '第 3 章 · 雾钟',
      sub: (s.chapterPhase === 'final' ? '定稿' : esc(s.versionLabel)) + ' · ' + c3words() + ' 字 · ' + (s.chapterPhase === 'final' ? '只读' : '草稿'),
      body: `<div class="list list--flat">
          ${row('history', '版本历史', '查看历次稿件、对比或回退成新草稿', 'data-go="versions"')}
          ${row('search', '查找与替换', '当前章 · 共 3 处', 'data-sheet="find"')}
          ${row('message-square-text', '批注', '2 条批注 · 可统一修改', 'data-sheet="annotations"')}
          ${row('rotate-ccw', '重新打开修改', '定稿后可用 · 先复制成重开稿', 'data-go="reopen"')}
          ${row('trash-2', '移入回收站', '仅定稿章可恢复；草稿删除不可恢复', 'data-action="toast" data-msg="原型：移入回收站需二次确认（见回收站页面）"', true)}
        </div>`,
    });
  };

  SHEETS.hub = function () {
    const items = [
      ['users', '角色名单', '4 位角色', 'data-action="open-cast"'],
      ['git-branch', '剧情与伏笔', '3 主线 · 4 伏笔', 'data-go="plot"'],
      ['library', '知识库', '14 文档 · 286 片段', 'data-go="knowledge"'],
      ['history', '版本历史', '3 个版本', 'data-go="versions"'],
      ['trash-2', '回收站', '1 项', 'data-go="trash"'],
      ['archive', '导出与备份', 'Markdown / 归档 / WebDAV', 'data-sheet="export-backup"'],
      ['sparkles', '写作 Skills', '2 个已启用', 'data-go="skills"'],
      ['bar-chart-3', '写作统计', '今日 1,260 字', 'data-go="stats"'],
    ];
    return sheetFrame({
      title: '作品资料',
      sub: '《灯塔》· 角色、线索、知识与数据都在这里，不离开作品上下文',
      body: `<div class="hub-grid">${items.map(it => `<button class="hub-item" ${it[3]}><span class="row-ic row-ic--accent">${icon(it[0], 17)}</span><span class="grow"><b>${it[1]}</b><small>${it[2]}</small></span></button>`).join('')}</div>
        ${noteLine('桌面左侧的「作品资料」区在手机上收进这个抽屉；蓝图与正文里也会在上下文里直达线索和版本。', '', 'info').replace('note-line', 'note-line mt-16')}`,
    });
  };

  SHEETS['export-backup'] = function () {
    const exp = [
      ['file-text', '合并 Markdown', '合并为一本，带目录与分章标题', '合并 Markdown 已导出成功（原型示意）'],
      ['files', '分章 Markdown', '每章一个 .md 文件，打包为 zip', '分章 Markdown 打包完成（原型示意）'],
      ['scroll-text', 'TXT 纯文本', '适合投稿与纯文本备份', 'TXT 已导出成功（原型示意）'],
    ];
    return sheetFrame({
      title: '导出与备份',
      sub: '《灯塔》· 12 章规划 · ' + finalCount() + ' 章定稿',
      body: `<div class="group-title">导出</div>
        <div>${exp.map(e => `<button class="exp-opt" data-action="export-kind" data-msg="${e[3]}"><span class="row-ic">${icon(e[0] === 'files' ? 'layers' : e[0], 17)}</span><span class="grow"><b>${e[1]}</b><small>${e[2]}</small></span><span class="row-chev">${icon('download', 17)}</span></button>`).join('')}</div>
        <div class="group-title mt-16">备份与云</div>
        <div>
          <button class="exp-opt" data-action="export-kind" data-msg="已打包为便携归档 .pagekin.zip（原型示意）"><span class="row-ic row-ic--accent">${icon('archive', 17)}</span><span class="grow"><b>本机备份（便携归档）</b><small>打包为 .pagekin.zip；可以在电脑或另一台手机恢复</small></span><span class="row-chev">${icon('chevron-right', 18)}</span></button>
          <button class="exp-opt" data-action="export-kind" data-msg="WebDAV 备份已完成（原型示意）"><span class="row-ic row-ic--accent">${icon('cloud-upload', 17)}</span><span class="grow"><b>WebDAV 云备份</b><small>上次备份：今天 12:40 · 坚果云 /dav/pagekin · 保留 5 代</small></span><span class="chip chip--ok">已绑定</span></button>
        </div>
        ${noteLine('恢复总是另存为一份新副本，不覆盖现有作品。', '', 'shield-check').replace('note-line', 'note-line mt-12')}`,
      foot: `<button class="btn btn--secondary btn--block" data-close-sheet>关闭</button>`,
    });
  };

  SHEETS['work-menu'] = function () {
    const row = (ic, title, sub, attrs, danger) => `<button class="row row--indent" ${attrs} style="${danger ? 'color:var(--danger)' : ''}"><span class="row-ic" style="${danger ? 'color:var(--danger);background:var(--danger-soft)' : ''}">${icon(ic, 17)}</span><span class="row-main"><span class="row-title">${title}</span><span class="row-sub">${sub}</span></span><span class="row-chev">${icon('chevron-right', 18)}</span></button>`;
    return sheetFrame({
      title: '《灯塔》',
      sub: '悬疑 · 12 章 · 正文 ' + finalCount() + '/12 定稿 · 今天 13:32 更新',
      body: `<div class="list list--flat">
          ${row('book-open', '作品设定', '类型、受众、写作语言与规模', 'data-go="setup"')}
          ${row('archive', '导出与备份', 'Markdown / TXT / 便携归档 / WebDAV', 'data-sheet="export-backup"')}
          ${row('bar-chart-3', '写作统计', '今日 1,260 / 2,000 字', 'data-go="stats"')}
          ${row('pen-line', '重命名作品', '只改显示名，不影响作品数据', 'data-action="toast" data-msg="重命名作品（原型示意）"')}
          ${row('trash-2', '删除作品…', '需要二次确认；本地作品删除后不可恢复', 'data-sheet="confirm-delete"', true)}
        </div>`,
    });
  };

  SHEETS['confirm-delete'] = function () {
    return sheetFrame({
      title: '彻底删除这一项？',
      sub: '删除后无法恢复：章节正文与它的全部版本都会消失。',
      body: `<div class="card card--sunken card--pad-sm"><div class="row-center">${icon('trash-2', 17)}<b>第 3 章 雾钟（旧稿）</b><span class="chip chip--neutral" style="margin-left:auto">2,510 字 · 2 个版本</span></div></div>
        ${noteLine('如果只是想让定稿保持原样，直接返回即可，不会产生任何改动。', '', 'info').replace('note-line', 'note-line mt-12')}`,
      foot: `<button class="btn btn--secondary" data-close-sheet>取消</button><button class="btn btn--danger" data-action="confirm-trash">彻底删除</button>`,
    });
  };

  window.PK_SCREENS = { SCREENS, SHEETS, META };
})();
