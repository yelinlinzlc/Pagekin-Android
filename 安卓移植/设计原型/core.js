/* 书童 Pagekin · Android 设计原型 — 核心状态与工具 */
(function () {
  const D = window.PK_DATA;
  const ICONS = window.PK_ICONS || {};
  const ROOTS = ['library', 'run', 'settings'];

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function icon(name, size, stroke) {
    const body = ICONS[name] || '';
    const s = size || 20;
    const sw = stroke || 1.75;
    return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  const state = {
    theme: 'light',
    themeChoice: 'light',
    screen: 'library',
    stack: [],
    sheet: null,
    toastSeq: 0,

    book: '灯塔',
    currentChapter: 3,
    // review（待审稿）| revision（修稿中）| revised（待定稿）| final（已定稿）
    chapterPhase: 'review',
    versionLabel: '草稿 v1',
    draftParagraphs: D.DRAFT_3.slice(),
    isReopened: false,

    writing: false,
    writeDone: false,
    streamText: '',

    selectedFindings: { f1: true, f2: true, f3: false },
    revState: { r1: 'accepted', r2: 'accepted', r3: 'original' },
    revView: { r1: 'new', r2: 'new', r3: 'new' },
    openParagraph: null,
    reviewRunPct: 42,

    archTab: 'premise',
    archConfirmed: { premise: true, cast: true, world: true, outline: true },

    charId: 'linlan',
    charTab: 'status',
    suggestResolved: false,

    threadDelayed: null,
    writeModel: 'deepseek',
    writeGuide: '',

    runActive: false,
    demoRun: true,
    runTab: 'active',
    recoveryDismissed: false,
    recoveryUsed: false,

    plotFilter: 'all',
    kbProgress: 68,
    kbBuilding: true,
    kbFilter: 'all',

    modelTest: 'idle',
    provider: 'deepseek',
    notify: true,
    participate: false,
    lang: '简体中文',

    batchPaused: false,
    batchStart: 4,
    batchEnd: 8,

    importStep: 1,
    importPurpose: 'reference',
    importOptions: { setup: true, world: true, cast: true, blueprints: true },
    importProgress: 0,
    importDone: false,

    findIndex: 1,
    findTotal: 3,

    updating: false,
    updatePct: 0,
    finalizeStep: 0,
    finalizePcts: [0, 0, 0],
  };

  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }

  window.PK = { D, ROOTS, icon, esc, state, clamp };
})();
