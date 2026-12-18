import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../stage.css'
import '../../../../styles/mobile.css'
import type { ModelProfile, ProjectData } from '../../../../shared/ipc-channels'
import type { ProjectOverview } from '../../../../shared/project-overview'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDailyGoalStore } from '../../../../stores/daily-goal-store'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import StageShell from '../../StageShell'
import { refreshStageWork } from '../../use-stage-work'
import StageLibrary from '../StageLibrary'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useDailyGoalStore, useDraftStore, useEditorStore, useLayoutStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore, useWorkflowStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const SESSION = Object.freeze({ projectId: 'lighthouse', leaseId: 'lease-1', projectPath: 'C:\\novels\\lighthouse' })
const ISLAND_PATH = 'C:\\novels\\island'
const LONG_ZH = '雾钟提前一刻响起的那个漫长冬夜与守塔人未寄出的第十三封信'
const LONG_ZH_PATH = 'C:\\novels\\long-zh'
const LONG_EN = 'The Extraordinarily Long Chronicle of the Lighthouse Keeper’s Daughter and the Clockwork Sea'

const LIGHTHOUSE_PROJECT = {
  id: 'lighthouse', sessionLease: 'lease-1', name: '灯塔', path: SESSION.projectPath,
  novelConfig: { genre: '悬疑', totalChapters: 12, wordsPerChapter: 3000, coreOutline: '雾钟提前一刻响起。', targetAudience: '成年读者', writingLanguage: 'zh-CN' },
} as unknown as ProjectData

const GENERATION_MODEL = {
  id: 'flash', name: 'DeepSeek V4 Flash', provider: 'deepseek', protocol: 'openai', modelName: 'deepseek-v4-flash',
  apiKey: 'k', baseUrl: 'https://api.deepseek.com', temperature: 0.7, maxTokens: 4096, purposes: ['generation'],
} as ModelProfile

const BLUEPRINTS = [
  { chapterNumber: 1, title: '起雾' },
  { chapterNumber: 2, title: '雾钟' },
  { chapterNumber: 3, title: '灯塔' },
]

type DraftRow = { id: number; chapterNumber: number; version: number; status: 'draft' | 'finalized'; wordCount: number; source: string; createdAt: string; updatedAt: string }
const draftMeta = (chapterNumber: number, wordCount: number, status: DraftRow['status'] = 'draft'): DraftRow => ({
  id: chapterNumber * 10, chapterNumber, version: 1, status, wordCount, source: 'write',
  createdAt: '2026-12-17 20:00:00', updatedAt: '2026-12-18 20:00:00',
})
const DRAFTS: DraftRow[] = [draftMeta(1, 1800), draftMeta(2, 2400), draftMeta(3, 3014, 'finalized')]

const CURRENT_OVERVIEW: ProjectOverview = {
  state: 'ready', projectId: 'lighthouse', revision: 'r1', name: '灯塔', totalWords: 6214, characters: 3, finalizedChapters: 1,
  setupReady: true, plannedChapters: 12, excerpt: '守塔人把灯又擦了一遍。',
  stages: [
    { id: 'configuration', status: 'completed', count: 4 }, { id: 'architecture', status: 'in-progress', count: 2 },
    { id: 'blueprint', status: 'in-progress', count: 12 }, { id: 'drafting', status: 'in-progress', count: 3 },
    { id: 'review', status: 'not-started', count: 0 }, { id: 'finalization', status: 'in-progress', count: 1 },
  ],
}

const ISLAND_OVERVIEW: ProjectOverview = {
  state: 'ready', projectId: 'island', revision: 'r1', name: '雾岛', totalWords: 3200, characters: 2, finalizedChapters: 0,
  setupReady: false, plannedChapters: 24, excerpt: '潮水退去，钟声早了一刻。',
  stages: [
    { id: 'configuration', status: 'in-progress', count: 5 }, { id: 'architecture', status: 'completed', count: 4 },
    { id: 'blueprint', status: 'in-progress', count: 12 }, { id: 'drafting', status: 'in-progress', count: 3 },
    { id: 'review', status: 'not-started', count: 0 }, { id: 'finalization', status: 'in-progress', count: 2 },
  ],
}

const UPDATE_DISABLED = { status: 'disabled', currentVersion: '1.2.2', isReminderDeferred: false }
const STATS = {
  today: '2026-12-18',
  recent: [
    { day: '2026-12-17', author: 500, ai: 0 },
    { day: '2026-12-18', author: 1260, ai: 0 },
  ],
}

interface Row { name: string; path: string; updatedAt: string; previewCapabilityId: string }

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>

function ipcReply(channel: string, args: unknown[]): unknown {
  if (channel === 'project:overview-current') return CURRENT_OVERVIEW
  if (channel === 'project:peek-overview') return ISLAND_OVERVIEW
  if (channel === 'update:get-state') return UPDATE_DISABLED
  if (channel === 'writing-stats:read') return STATS
  if (channel === 'config:get') return {}
  if (channel === 'chapter:trash-list') return { success: true, entries: [], damaged: [] }
  if (channel === 'chapter:list-incomplete-deletions') return { success: true, operations: [] }
  if (channel === 'llm:list-models') return useLLMStore.getState().models
  if (channel === 'db:project-core-get') return null
  if (channel === 'db:character-roster-read') return { status: 'empty' }
  if (channel === 'fs:read-json') return { success: false }
  if (channel === 'db:blueprint-get-all') return BLUEPRINTS
  if (channel === 'db:blueprint-get') return BLUEPRINTS.find(item => item.chapterNumber === Number(args[0])) ?? null
  if (channel === 'db:draft-list-all') return DRAFTS
  if (channel === 'db:draft-list') return DRAFTS.filter(draft => draft.chapterNumber === Number(args[0]))
  if (channel === 'db:draft-get-full') {
    const draft = DRAFTS.find(candidate => candidate.id === Number(args[0]))
    return draft ? { ...draft, content: '雾钟响了三下，林岚回头。' } : null
  }
  if (channel === 'db:revision-list' || channel === 'db:review-list' || channel === 'db:annotation-list' || channel === 'db:review-cycle-get') return []
  if (channel.endsWith('-list') || channel.endsWith('get-all')) return []
  return undefined
}

beforeEach(() => {
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => ipcReply(channel, args))
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => undefined } })
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useLLMStore.setState({ loaded: true, models: [GENERATION_MODEL], defaultModelId: 'flash' })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useStageStore.setState({ sheet: null, focus: false, palette: null, work: null, spineFacts: null, chapterFacts: null, proseFind: null, writeRequest: null, chapterRequest: null, postProcessRequest: null, selectionRequest: null })
  useDraftStore.setState({ draftsByChapter: {}, dataProjectSession: null, loading: false })
  useDailyGoalStore.setState({ saved: 0, pending: null, failed: false, loaded: null })
  useWorkflowStore.setState({ activeRuns: [], history: [] })
  useLayoutStore.setState({ sidebarView: 'home', settingsOpen: false, settingsSection: 'llm', addModelRequested: false, newProjectOpen: false, importNovelOpen: false, exportOpen: false })
  useProjectStore.setState({
    currentProject: null,
    recentProjects: [],
    recentProjectsLoaded: true,
    legacyImportBusy: false,
    legacyImportNotice: '',
    openProject: vi.fn(async () => true),
    removeRecentProject: vi.fn(async () => true),
    deleteProject: vi.fn(async () => true),
  } as never)
})

afterEach(async () => {
  await unmount()
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

async function unmount() {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.querySelectorAll('.pk-m-sheet-scrim').forEach(node => node.remove())
}

async function mountShell(width: number, height = 844, theme: 'light' | 'dark' = 'light') {
  await page.viewport(width, height)
  host = document.createElement('div')
  host.style.cssText = `width: ${width}px; height: ${height}px; display: flex;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageShell theme={theme} />))
  await vi.waitFor(() => expect(host!.querySelector('.stage-shell')).not.toBeNull())
}

function seedLibrary(options: { currentName?: string; recent?: Row[] } = {}) {
  const name = options.currentName ?? '灯塔'
  const now = Date.now()
  const recent: Row[] = options.recent ?? [
    { name, path: SESSION.projectPath, updatedAt: new Date(now).toISOString(), previewCapabilityId: 'cap-lighthouse' },
    { name: '雾岛', path: ISLAND_PATH, updatedAt: new Date(now - 86_400_000).toISOString(), previewCapabilityId: 'cap-island' },
  ]
  setActiveProjectSessionContext(SESSION)
  useProjectStore.setState({
    currentProject: { ...LIGHTHOUSE_PROJECT, name },
    recentProjects: recent,
    recentProjectsLoaded: true,
    legacyImportBusy: false,
    legacyImportNotice: '',
    openProject: vi.fn(async () => true),
    removeRecentProject: vi.fn(async () => true),
    deleteProject: vi.fn(async () => true),
  } as never)
  useLayoutStore.setState({ sidebarView: 'home', settingsOpen: false, newProjectOpen: false, importNovelOpen: false })
  // 预置一个当前作品标签，避免 StageShell 的 useLandingPage 把书房自动带进工作区
  useEditorStore.setState({ tabs: [{ id: 't1', name: '设定', type: 'config', projectKey: SESSION.projectPath } as never], activeTabId: 't1' })
}

function seedEmpty() {
  setActiveProjectSessionContext(null)
  useProjectStore.setState({
    currentProject: null,
    recentProjects: [],
    recentProjectsLoaded: true,
    legacyImportBusy: false,
    legacyImportNotice: '',
    openProject: vi.fn(async () => true),
    removeRecentProject: vi.fn(async () => true),
    deleteProject: vi.fn(async () => true),
  } as never)
  useLayoutStore.setState({ sidebarView: 'home', settingsOpen: false, newProjectOpen: false, importNovelOpen: false })
}

const q = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = host!) => scope.querySelector<T>(selector)
const qa = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = host!) => [...scope.querySelectorAll<T>(selector)]
const visible = (element: Element) => element.getClientRects().length > 0

async function click(element: Element | null | undefined) {
  expect(element, '要点击的元素存在').toBeTruthy()
  await act(async () => { (element as HTMLElement).click() })
}

async function pressEscape(target: EventTarget) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
}

function expectNoHorizontalOverflow(width: number) {
  const shell = q('.stage-shell')
  const lib = q('.pk-ml')!
  const body = q('.pk-ml-body')!
  if (shell) expect(shell.scrollWidth, 'StageShell 不横向溢出').toBeLessThanOrEqual(shell.clientWidth + 1)
  expect(lib.scrollWidth, '移动书房不横向溢出').toBeLessThanOrEqual(lib.clientWidth + 1)
  expect(body.scrollWidth, '书房内容区不横向溢出').toBeLessThanOrEqual(body.clientWidth + 1)
  const overflowing = qa('.pk-ml *')
    .filter(element => visible(element) && !element.closest('.pk-m-sheet-scrim'))
    .filter(element => {
      const rect = element.getBoundingClientRect()
      return rect.left < -0.5 || rect.right > width + 0.5
    })
    .map(element => `${element.tagName.toLowerCase()}.${element.className}`)
  expect(overflowing, `无元素越过 ${width}px 视口`).toEqual([])
}

function expectTouchTargets(width: number, scope: ParentNode = q('.pk-ml')!) {
  const buttons = qa<HTMLButtonElement>('button', scope).filter(visible)
  expect(buttons.length, '有可点按钮').toBeGreaterThan(0)
  for (const button of buttons) {
    const rect = button.getBoundingClientRect()
    const label = button.getAttribute('aria-label') ?? button.textContent ?? ''
    expect(rect.height, `触控高度 ≥44：${label}`).toBeGreaterThanOrEqual(44)
    expect(rect.left, `按钮不越左边界：${label}`).toBeGreaterThanOrEqual(-0.5)
    expect(rect.right, `按钮不越右边界：${label}`).toBeLessThanOrEqual(width + 0.5)
    expect(button.scrollWidth, `按钮文字不截断：${label}`).toBeLessThanOrEqual(button.clientWidth + 1)
  }
}

async function openMobileLibrary(width: number, height = 844) {
  await mountShell(width, height)
  await vi.waitFor(() => expect(q('.pk-ml')).not.toBeNull())
}

async function mountLibraryStandalone(width: number, options: { shell?: boolean; mobileAttr?: boolean } = {}) {
  await page.viewport(width, 844)
  host = document.createElement('div')
  host.className = options.shell === false ? 'paper-ink' : 'paper-ink stage-shell'
  if (options.mobileAttr) host.dataset.mobile = 'true'
  host.style.cssText = `width: ${width}px; height: 844px; display: flex; flex-direction: column;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<div className="stage-library"><StageLibrary /></div>))
  await act(async () => { await refreshStageWork(useLocaleStore.getState().text) })
}

describe('书房首页移动化（D3-4c，≤820px 移动壳）', () => {
  it('390px 有作品：品牌行 + 日期问候 + 继续写作卡 + 3 个快捷卡 + 2 列书架 + 新建占位卡 + 底部提示，无横向溢出且触控 ≥44px', async () => {
    seedLibrary()
    await openMobileLibrary(390)
    const shell = q('.stage-shell')!
    expect(shell.dataset.mobile).toBe('true')
    await vi.waitFor(() => expect(q('.pk-ml-continue-step')?.textContent).toContain('第 2 章 · 雾钟'))

    // 移动壳：桌面顶栏/流程脊隐藏；书房根页由页内品牌行承担，壳顶栏去重；底栏 3 项仍在
    expect(q('.stage-topbar')).toBeNull()
    expect(q('.stage-spine')).toBeNull()
    expect(getComputedStyle(q('.pk-m-topbar')!).display).toBe('none')
    const navItems = qa<HTMLButtonElement>('.pk-m-nav-item')
    expect(navItems.map(item => item.dataset.tab)).toEqual(['library', 'run', 'settings'])
    expect(navItems[0].getAttribute('aria-current')).toBe('page')
    expect(qa('.pk-m-rail')).toHaveLength(0)

    // 品牌行：书童 + Pagekin · 掌中书卷 + 搜索/设置入口
    const top = q('.pk-ml-top')!
    expect(top.textContent).toContain('书童')
    expect(top.textContent).toContain('Pagekin · 掌中书卷')
    const searchBtn = q<HTMLButtonElement>('.pk-ml-top button[aria-label="搜索作品、章节、角色"]')!
    const settingsBtn = q<HTMLButtonElement>('.pk-ml-top button[aria-label="设置"]')!
    expect(searchBtn).not.toBeNull()
    expect(settingsBtn).not.toBeNull()
    expect(top.getBoundingClientRect().top).toBeGreaterThanOrEqual(-0.5)
    expect(top.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)

    // 日期/标题
    expect(q('.pk-ml-date')?.textContent).toMatch(/\d+ 月 \d+ 日 · 星期[日一二三四五六]/)
    expect(q('.pk-ml-greeting-title')?.textContent).toMatch(/^(今天|今晚)写哪一部？$/)

    // 继续写作卡：迷你书封 + 眉标 + 书名 + 当前章/状态 + 字数/元信息 + 定稿进度 + 主/次按钮
    const card = q('.pk-ml-continue')!
    expect(card.getAttribute('aria-label')).toBe('继续写作《灯塔》')
    expect(q('.pk-ml-mini-cover .stage-book-title')?.textContent).toBe('灯塔')
    expect(q('.pk-ml-mini-cover .stage-book-title')?.dataset.script).toBe('cjk')
    expect(q('.pk-ml-continue-kicker')?.textContent).toBe('继续写作 · 正文')
    expect(q('.pk-ml-continue-title')?.textContent).toBe('灯塔')
    expect(q('.pk-ml-continue-title')?.getAttribute('title')).toBe('灯塔')
    const step = q('.pk-ml-continue-step')!
    expect(step.querySelector('.pk-ml-continue-step-text')?.textContent).toBe('第 2 章 · 雾钟')
    const status = step.querySelector<HTMLElement>('.pk-ml-status')!
    expect(status.textContent).toBe('待审稿')
    expect(status.dataset.tone).toBe('accent')
    const meta = q('.pk-ml-continue-meta')!.textContent!
    expect(meta).toContain('6,214 字')
    expect(meta).toContain('悬疑')
    expect(meta).toContain('12 章')
    expect(q('.pk-ml-progress-label')?.textContent).toBe('1/12 定稿')
    const primary = q<HTMLButtonElement>('.pk-ml-continue-primary')!
    const secondary = q<HTMLButtonElement>('.pk-ml-continue-secondary')!
    expect(primary.textContent?.trim()).toBe('继续写作 · 第 2 章 · 待审稿')
    expect(primary.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(secondary.textContent?.trim()).toBe('蓝图')
    expect(secondary.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    // 令牌取色：纸面卡片与强调色眉标来自 paper-ink tokens
    expect(getComputedStyle(card).backgroundColor).toBe('rgb(255, 254, 251)')
    expect(getComputedStyle(q('.pk-ml-continue-kicker')!).color).toBe('rgb(44, 74, 140)')
    expect(getComputedStyle(q('.pk-ml-brand-mark')!).backgroundColor).toBe('rgb(44, 74, 140)')

    // 快捷入口 3 卡：新建作品 / 导入拆书 / 写作统计（整卡按钮，摘要取真实 writing-stats:read）
    const quick = qa<HTMLButtonElement>('.pk-ml-quick-card')
    expect(quick.map(item => item.dataset.action)).toEqual(['new-project', 'import-novel', 'writing-stats'])
    expect(getComputedStyle(q('.pk-ml-quick')!).gridTemplateColumns.split(' ').filter(Boolean)).toHaveLength(3)
    expect(quick[0].textContent).toContain('新建作品')
    expect(quick[0].textContent).toContain('从设定开始')
    expect(quick[1].textContent).toContain('导入拆书')
    expect(quick[1].textContent).toContain('小说 / 原稿')
    expect(quick[2].textContent).toContain('写作统计')
    await vi.waitFor(() => expect(q('.pk-ml-quick-card--stat .pk-ml-quick-stat')?.textContent).toBe('今日 1,260 字'))
    expect(quick.every(item => item.tagName === 'BUTTON')).toBe(true)
    expect(quick.map(item => Math.round(item.getBoundingClientRect().height)).every(height => height >= 44)).toBe(true)
    expect(qa('.pk-ml-quick-card .pk-ml-quick-icon')).toHaveLength(3)

    // 书架：标题 + 2 列网格；当前作品卡带「正在写」眉标、进度条与「1/12 定稿 · 6,214 字」
    expect(q('.pk-ml-shelf-title')?.textContent).toBe('书架')
    expect(q('.pk-ml-shelf-hint')?.textContent).toBe('共 2 部作品 · 点封面看概览')
    const grid = q('.pk-ml-shelf-grid')!
    expect(getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean)).toHaveLength(2)
    const cards = qa(':scope > .stage-book', grid)
    expect(cards).toHaveLength(2)
    expect(qa(':scope > .pk-ml-add-card', grid)).toHaveLength(1)
    const [first, second] = cards.map(item => item.getBoundingClientRect())
    expect(Math.abs(first.top - second.top)).toBeLessThanOrEqual(1)
    expect(second.left).toBeGreaterThanOrEqual(first.right - 1)
    expect(Math.abs(first.width - (390 - 32 - 12) / 2)).toBeLessThanOrEqual(1.5)

    const current = cards[0]
    expect(current.dataset.selected).toBeDefined()
    expect(current.textContent).toContain('悬疑 · 正在写')
    expect(current.textContent).toContain('1/12 定稿 · 6,214 字')
    const cover = current.querySelector<HTMLElement>('.stage-book-cover')!
    const coverRect = cover.getBoundingClientRect()
    expect(coverRect.height / coverRect.width).toBeCloseTo(4 / 3, 1)
    const track = current.querySelector<HTMLElement>('.stage-book-progress')!
    const fill = track.querySelector<HTMLElement>('span')!
    expect(fill.getBoundingClientRect().width / track.getBoundingClientRect().width).toBeCloseTo(1 / 12, 1)
    expect(current.querySelector<HTMLButtonElement>('button[aria-label="《灯塔》更多操作"]')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)

    const other = cards[1]
    expect(other.dataset.selected).toBeUndefined()
    expect(other.textContent).toContain('雾岛')
    expect(other.querySelector('.stage-book-progress')).toBeNull()
    expect(other.querySelector('.stage-book-cover')?.getAttribute('aria-label')).toBe('预览《雾岛》')

    // 新建占位卡 + 底部提示
    const add = q<HTMLButtonElement>('.pk-ml-add')!
    expect(add.textContent).toContain('新建作品')
    expect(add.getAttribute('aria-label')).toBe('新建作品')
    expect(add.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(q('.pk-ml-note')?.textContent).toContain('作品只保存在这台设备上')
    expect(q('.pi-notice')).toBeNull()
    expect(q('.stage-update')).toBeNull()

    // 无横向溢出 + 所有可见按钮 ≥44 且不越界/不截断
    expectNoHorizontalOverflow(390)
    expectTouchTargets(390)
    const height = q('.pk-ml')!.clientHeight
    expect(height).toBeGreaterThan(0)
    expect(q('.pk-m-bottomnav')!.getBoundingClientRect().bottom).toBeLessThanOrEqual(844.5)
  })

  it('390px 关键动作复用上游入口：新建作品/导入拆书/写作统计页/品牌搜索与设置/继续写作/蓝图', async () => {
    seedLibrary()
    await openMobileLibrary(390)
    await vi.waitFor(() => expect(q('.pk-ml-continue-step')?.textContent).toContain('第 2 章 · 雾钟'))

    // 新建作品 → 现有 openNewProject + NewWorkDialog（窄屏可用、按钮 ≥44）
    await click(q('[data-action="new-project"]'))
    await vi.waitFor(() => expect(useLayoutStore.getState().newProjectOpen).toBe(true))
    await vi.waitFor(() => expect([...document.querySelectorAll<HTMLElement>('[role="dialog"]')].some(node => node.querySelector('h2')?.textContent === '新建作品')).toBe(true))
    const newDialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(node => node.querySelector('h2')?.textContent === '新建作品')!
    const newRect = newDialog.getBoundingClientRect()
    expect(newRect.left).toBeGreaterThanOrEqual(0)
    expect(newRect.right).toBeLessThanOrEqual(390.5)
    expect(newDialog.scrollWidth).toBeLessThanOrEqual(newDialog.clientWidth + 1)
    const cancelNew = [...newDialog.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === '取消')!
    expect(cancelNew.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await click(cancelNew)
    await vi.waitFor(() => expect(useLayoutStore.getState().newProjectOpen).toBe(false))

    // 导入拆书 → 现有 openImportNovel（App 级导入向导由 importNovelOpen 驱动）
    await click(q('[data-action="import-novel"]'))
    expect(useLayoutStore.getState().importNovelOpen).toBe(true)
    await act(async () => useLayoutStore.setState({ importNovelOpen: false }))

    // 写作统计 → 整卡按钮打开移动写作统计页（G-07 全屏 MobileSheet，今日字数 + 每日目标 + 近期记录）
    const statTrigger = q<HTMLButtonElement>('.pk-ml-quick-card--stat')!
    expect(statTrigger.tagName).toBe('BUTTON')
    expect(statTrigger.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await click(statTrigger)
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).not.toBeNull())
    expect(q('.pi-popover')).toBeNull()
    const statsSheet = q<HTMLElement>('.pk-m-stats-sheet')!
    expect(statsSheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('写作统计与每日目标')
    await vi.waitFor(() => expect(statsSheet.querySelector('.pk-m-stats-today-num')?.textContent).toContain('1,260'))
    expect(statsSheet.querySelector('.pk-m-stats-today-num')?.textContent).not.toContain('—')
    expect(statsSheet.querySelector('.pk-m-stats-goal-input')).not.toBeNull()
    expect(statsSheet.querySelector<HTMLElement>('.pk-m-stats-goal-input')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await vi.waitFor(() => expect(statsSheet.querySelectorAll('.pk-m-stats-day').length).toBe(2))
    const statsRect = statsSheet.getBoundingClientRect()
    expect(statsRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(statsRect.right).toBeLessThanOrEqual(390.5)
    await pressEscape(statsSheet)
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).toBeNull())

    // 品牌行搜索 → 复用现有命令面板 StagePalette（palette: 'commands'），移动端选项 ≥48
    await click(searchBtnIn())
    expect(useStageStore.getState().palette).toBe('commands')
    await vi.waitFor(() => expect(q('.stage-palette')).not.toBeNull())
    const palette = q('.stage-palette')!
    const paletteRect = palette.getBoundingClientRect()
    expect(paletteRect.left).toBeGreaterThanOrEqual(0)
    expect(paletteRect.right).toBeLessThanOrEqual(390.5)
    const options = qa<HTMLElement>('.stage-palette-option')
    expect(options.length).toBeGreaterThan(0)
    expect(options.every(option => option.getBoundingClientRect().height >= 44)).toBe(true)
    await pressEscape(palette)
    await vi.waitFor(() => expect(useStageStore.getState().palette).toBeNull())

    // 品牌行设置 → 现有 navigate({ kind: 'settings', section: 'llm' })，打开设置壳（移动顶栏恢复显示）
    await click(q('.pk-ml-top button[aria-label="设置"]'))
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: 'llm' })
    await vi.waitFor(() => expect(q('.stage-settings')).not.toBeNull())
    await vi.waitFor(() => expect(q('.pk-m-topbar-title')?.textContent).toBe('设置'))
    expect(getComputedStyle(q('.pk-m-topbar')!).display).not.toBe('none')
  })

  it('继续写作/蓝图动作与独立容器判定：主按钮走现有 navigate 章节落点、次按钮进蓝图；无 StageShell 时按容器 ≤820px 切移动、>820px 保持桌面', async () => {
    seedLibrary()
    await mountLibraryStandalone(390, { mobileAttr: true })
    await vi.waitFor(() => expect(q('.pk-ml-continue-step')?.textContent).toContain('第 2 章 · 雾钟'))
    expect(q('.pk-ml')).not.toBeNull()
    expect(q('.stage-topbar')).toBeNull()
    expect(q('.pk-m-topbar')).toBeNull()
    expectNoHorizontalOverflow(390)
    expectTouchTargets(390)
    // 主按钮「继续写作 · 第 2 章 · 待审稿」→ 现有 navigate(next.intent)（章节落点，进入工作区）
    await click(q('.pk-ml-continue-primary'))
    expect(useLayoutStore.getState().sidebarView).toBe('project')
    await unmount()

    seedLibrary()
    await mountLibraryStandalone(390, { mobileAttr: true })
    await vi.waitFor(() => expect(q('.pk-ml-continue-step')?.textContent).toContain('第 2 章 · 雾钟'))
    // 次按钮「蓝图」→ 现有 navigate({ kind: 'stage', stage: 'blueprint' })
    await click(q('.pk-ml-continue-secondary'))
    expect(useLayoutStore.getState().sidebarView).toBe('project')
    await unmount()

    // 独立挂载（无 .stage-shell 祖先）：容器 390px 走移动书房，容器 1280px 保持桌面书房
    seedLibrary()
    await mountLibraryStandalone(390, { shell: false })
    await vi.waitFor(() => expect(q('.pk-ml-continue-step')?.textContent).toContain('第 2 章 · 雾钟'))
    expect(q('.pk-ml')).not.toBeNull()
    expect(q('.pk-ml-continue')).not.toBeNull()
    expect(q('.stage-lib-aside')).toBeNull()
    expectNoHorizontalOverflow(390)
    expectTouchTargets(390)
    await unmount()

    seedLibrary()
    await mountLibraryStandalone(1280, { shell: false })
    await vi.waitFor(() => expect(q('.stage-lib')).not.toBeNull())
    expect(q('.pk-ml')).toBeNull()
    expect(q('.stage-lib-aside')).not.toBeNull()
    expect(qa('.stage-lib .stage-book-progress')).toHaveLength(0)
  })

  it('390px 点封面打开作品概览抽屉（不直接打开作品），抽屉内「打开《X》」走现有 openProject；当前作品封面打开当前概览；书架 ⋮ 菜单与移除确认可用', async () => {
    seedLibrary()
    await openMobileLibrary(390)
    await vi.waitFor(() => expect(q('.pk-ml-continue-step')?.textContent).toContain('第 2 章 · 雾钟'))

    // 点非当前作品封面 → 只预览（peek-overview），不打开作品；复用 MobileSheet + BookOverview 作为作品概览抽屉
    await click(q('button[aria-label="预览《雾岛》"]'))
    expect(invoke).toHaveBeenCalledWith('project:peek-overview', 'cap-island')
    expect(useProjectStore.getState().openProject).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(q('.pk-m-sheet-scrim [role="dialog"]')).not.toBeNull())
    const dialog = q('.pk-m-sheet-scrim [role="dialog"]')!
    expect(dialog.querySelector('.pk-m-sheet-title')?.textContent).toBe('作品概览')
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(document.documentElement.style.overflow).toBe('hidden')
    await vi.waitFor(() => expect(Math.round(dialog.getBoundingClientRect().bottom)).toBe(window.innerHeight))
    const sheetRect = dialog.getBoundingClientRect()
    expect(sheetRect.left).toBeGreaterThanOrEqual(0)
    expect(sheetRect.right).toBeLessThanOrEqual(390.5)
    await vi.waitFor(() => expect(dialog.querySelector('.stage-ov')?.getAttribute('aria-busy')).toBe('false'))
    const overview = dialog.querySelector<HTMLElement>('.stage-ov')!
    expect(overview.getAttribute('aria-label')).toBe('《雾岛》概览')
    expect(overview.textContent).toContain('雾岛')
    expect(overview.textContent).toContain('3,200')
    expect(overview.textContent).toContain('潮水退去，钟声早了一刻。')
    const openBtn = [...overview.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim().startsWith('打开《雾岛》'))!
    expect(openBtn.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(openBtn.getBoundingClientRect().right).toBeLessThanOrEqual(dialog.getBoundingClientRect().right + 0.5)
    expect(dialog.querySelector('.pk-m-sheet-body')!.scrollWidth).toBeLessThanOrEqual(dialog.querySelector<HTMLElement>('.pk-m-sheet-body')!.clientWidth + 1)
    expect(dialog.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(q('button[aria-label="预览《雾岛》"]')?.getAttribute('aria-pressed')).toBe('true')

    // 打开《雾岛》→ 现有 openProject(path)，抽屉关闭
    await click(openBtn)
    expect(useProjectStore.getState().openProject).toHaveBeenCalledWith(ISLAND_PATH)
    await vi.waitFor(() => expect(q('.pk-m-sheet-scrim')).toBeNull())
    expect(document.documentElement.style.overflow).toBe('')

    // 点当前作品封面 → 当前作品概览抽屉（复用 BookOverview mode=current），主按钮为继续写作
    await click(q('button[aria-label="预览《灯塔》"]'))
    await vi.waitFor(() => expect(q('.pk-m-sheet-scrim .stage-ov')).not.toBeNull())
    await vi.waitFor(() => expect(q('.pk-m-sheet-scrim .stage-ov')?.getAttribute('aria-busy')).toBe('false'))
    const currentOverview = q('.pk-m-sheet-scrim .stage-ov')!
    expect(currentOverview.getAttribute('aria-label')).toBe('《灯塔》概览')
    expect(currentOverview.textContent).toContain('守塔人把灯又擦了一遍。')
    const continueBtn = [...currentOverview.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim().startsWith('继续写作 · 第 2 章 · 待审稿'))!
    expect(continueBtn).toBeTruthy()
    expect(continueBtn.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    await click(q('.pk-m-sheet-close'))
    await vi.waitFor(() => expect(q('.pk-m-sheet-scrim')).toBeNull())
    expect(q('button[aria-label="预览《灯塔》"]')?.getAttribute('aria-pressed')).toBe('true')

    // 书架 ⋮ 菜单：菜单项 ≥44、不超出 390；从最近项目移除…先确认，取消不移除，确认后走现有 removeRecentProject
    await click(q('button[aria-label="《雾岛》更多操作"]'))
    await vi.waitFor(() => expect(q('[role="menu"]')).not.toBeNull())
    const menu = q('[role="menu"]')!
    const menuRect = menu.getBoundingClientRect()
    expect(menuRect.left).toBeGreaterThanOrEqual(0)
    expect(menuRect.right).toBeLessThanOrEqual(390.5)
    const menuItems = qa<HTMLButtonElement>('[role="menuitem"]', menu)
    expect(menuItems.map(item => item.textContent)).toEqual(['打开作品', '从最近项目移除…', '删除作品（先打开这部作品）'])
    expect(menuItems.every(item => item.getBoundingClientRect().height >= 44)).toBe(true)
    await click(menuItems[1])
    await vi.waitFor(() => expect([...document.querySelectorAll<HTMLElement>('[role="dialog"]')].some(node => node.querySelector('h2')?.textContent === '从书架移除《雾岛》？')).toBe(true))
    const removeDialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(node => node.querySelector('h2')?.textContent === '从书架移除《雾岛》？')!
    const removeRect = removeDialog.getBoundingClientRect()
    expect(removeRect.left).toBeGreaterThanOrEqual(0)
    expect(removeRect.right).toBeLessThanOrEqual(390.5)
    const removeButtons = [...removeDialog.querySelectorAll<HTMLButtonElement>('.pi-dialog-foot button')]
    expect(removeButtons.map(button => button.textContent)).toEqual(['取消', '移除记录'])
    expect(removeButtons.every(button => button.getBoundingClientRect().height >= 44)).toBe(true)
    await click(removeButtons[0])
    await vi.waitFor(() => expect(document.querySelectorAll('[role="dialog"]').length).toBe(0))
    expect(useProjectStore.getState().removeRecentProject).not.toHaveBeenCalled()

    await click(q('button[aria-label="《雾岛》更多操作"]'))
    await vi.waitFor(() => expect(q('[role="menu"]')).not.toBeNull())
    const removeItem = qa<HTMLButtonElement>('[role="menuitem"]').find(item => item.textContent === '从最近项目移除…')!
    await click(removeItem)
    await vi.waitFor(() => expect(document.querySelectorAll('[role="dialog"]').length).toBeGreaterThan(0))
    const confirmRemove = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] .pi-dialog-foot button')].find(button => button.textContent === '移除记录')!
    await click(confirmRemove)
    expect(useProjectStore.getState().removeRecentProject).toHaveBeenCalledWith(ISLAND_PATH)
    expect(useProjectStore.getState().deleteProject).not.toHaveBeenCalled()
  })

  it('390px 无作品空书房：书架还是空的 + 新建作品主按钮 + 导入拆书/从备份恢复/打开作品/导入旧项目副本 + 模型提示；加载中不显示空书房', async () => {
    useLLMStore.setState({ loaded: true, models: [], defaultModelId: null })
    seedEmpty()
    await openMobileLibrary(390)
    await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())
    expect(q('.pk-ml-greeting-title')).toBeNull()
    expect(q('.pk-ml-continue')).toBeNull()
    expect(q('.pk-ml-quick')).toBeNull()
    expect(q('.pk-ml-shelf-grid')).toBeNull()
    expect(q('.pk-ml-empty-title')?.textContent).toBe('书架还是空的')
    expect(q('.pk-ml-empty-lede')?.textContent).toContain('新建一部作品，从设定开始写')
    const emptyPrimary = q<HTMLButtonElement>('.pk-ml-empty-card .pk-m-btn--primary')!
    expect(emptyPrimary.textContent).toContain('新建作品')
    expect(emptyPrimary.getBoundingClientRect().height).toBeGreaterThanOrEqual(52)
    expect(emptyPrimary.getBoundingClientRect().width).toBeGreaterThanOrEqual(300)

    // 其他起手路径：导入拆书 / 从备份恢复（现有设置-项目备份）/ 打开作品（现有目录选择）/ 导入旧项目副本
    const alt = qa<HTMLButtonElement>('.pk-ml-empty-alt button')
    expect(alt.map(button => button.textContent?.trim())).toEqual(['导入拆书', '从备份恢复', '打开作品', '导入旧项目副本'])
    await click(alt[0])
    expect(useLayoutStore.getState().importNovelOpen).toBe(true)
    await act(async () => useLayoutStore.setState({ importNovelOpen: false }))
    await click(alt[2])
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('dialog:select-folder', 'project-open'))

    // 模型未配置提示 + 添加入口（复用 ModelMissingNotice）
    const notice = q('.pk-ml .pi-notice')!
    expect(notice.textContent).toContain('还没有配置 AI 模型')
    const addModel = [...notice.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '添加模型')!
    expect(addModel.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(q('.pk-ml-note')?.textContent).toContain('作品只保存在这台设备上')

    // 主按钮新建作品 → 现有 NewWorkDialog
    await click(emptyPrimary)
    await vi.waitFor(() => expect(useLayoutStore.getState().newProjectOpen).toBe(true))
    await vi.waitFor(() => expect([...document.querySelectorAll<HTMLElement>('[role="dialog"]')].some(node => node.querySelector('h2')?.textContent === '新建作品')).toBe(true))
    const cancel = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] .pi-dialog-foot button')].find(button => button.textContent === '取消')!
    await click(cancel)
    await vi.waitFor(() => expect(useLayoutStore.getState().newProjectOpen).toBe(false))

    // 从备份恢复 → 现有设置「项目备份」页
    await click(alt[1])
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: 'backup' })
    await vi.waitFor(() => expect(q('.stage-settings')).not.toBeNull())
    await act(async () => useLayoutStore.setState({ settingsOpen: false, sidebarView: 'home', settingsSection: 'llm' }))
    await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())

    // 添加模型 → 现有 navigate({ kind: 'settings', section: 'llm', addModel: true })，进入设置壳 AI 模型页
    const addModelAgain = [...q('.pk-ml .pi-notice')!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '添加模型')!
    await click(addModelAgain)
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: 'llm' })
    await vi.waitFor(() => expect(q('.stage-settings')).not.toBeNull())
    await act(async () => useLayoutStore.setState({ settingsOpen: false, sidebarView: 'home', addModelRequested: false }))

    expectNoHorizontalOverflow(390)
    expectTouchTargets(390)

    // 最近项目还没读到时不显示空书房，只显示品牌行 + 快捷入口 + 读取中状态
    await unmount()
    seedEmpty()
    useProjectStore.setState({ recentProjectsLoaded: false } as never)
    await openMobileLibrary(390)
    expect(q('.pk-ml--empty')).toBeNull()
    expect(host!.textContent).not.toContain('书架还是空的')
    const loading = q('.pk-ml-loading')!
    expect(loading.getAttribute('role')).toBe('status')
    expect(loading.textContent).toBe('正在读取书架…')
    expect(qa('.pk-ml-quick-card').map(item => item.dataset.action)).toEqual(['new-project', 'import-novel', 'writing-stats'])
    expectNoHorizontalOverflow(390)
    expectTouchTargets(390)
  })

  it('英文 + 超长书名（390px）：继续写作卡书名单行省略、书架书名省略/说明换行、概览抽屉长书名换行，均不横向溢出；英文空书房可用', async () => {
    useLocaleStore.setState({ interfaceLocale: 'en-US', locale: 'en-US' })
    const now = Date.now()
    seedLibrary({
      currentName: LONG_EN,
      recent: [
        { name: LONG_EN, path: SESSION.projectPath, updatedAt: new Date(now).toISOString(), previewCapabilityId: 'cap-long' },
        { name: LONG_ZH, path: LONG_ZH_PATH, updatedAt: new Date(now - 86_400_000).toISOString(), previewCapabilityId: 'cap-long-zh' },
        { name: '雾岛', path: ISLAND_PATH, updatedAt: new Date(now - 2 * 86_400_000).toISOString(), previewCapabilityId: 'cap-island' },
      ],
    })
    await openMobileLibrary(390)
    await vi.waitFor(() => expect(q('.pk-ml-continue-step')?.textContent).toContain('Chapter 2'))
    expect(q('.pk-ml-brand-word')?.textContent).toBe('Pagekin')
    expect(q('.pk-ml-greeting-title')?.textContent).toMatch(/^What are we writing (today|tonight)\?$/)
    expect(q('.pk-ml-date')?.textContent).toMatch(/^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday) · \d+\/\d+$/)

    // 继续写作卡：英文长书名单行省略，不撑破卡片
    const title = q('.pk-ml-continue-title')!
    expect(title.textContent).toBe(LONG_EN)
    expect(title.getAttribute('title')).toBe(LONG_EN)
    expect(getComputedStyle(title).whiteSpace).toBe('nowrap')
    expect(getComputedStyle(title).textOverflow).toBe('ellipsis')
    expect(getComputedStyle(title).overflow).toBe('hidden')
    const cardRect = q('.pk-ml-continue')!.getBoundingClientRect()
    expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(cardRect.right - 13)
    const primary = q<HTMLButtonElement>('.pk-ml-continue-primary')!
    expect(primary.textContent).toContain('Continue · ')
    expect(primary.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(getComputedStyle(primary).whiteSpace).toBe('normal')

    // 书架 3 本书 + 占位卡 = 2×2：长英文/中文书名省略，不越出各自列；meta 换行不撑破
    const grid = q('.pk-ml-shelf-grid')!
    const cards = qa(':scope > .stage-book', grid)
    expect(cards).toHaveLength(3)
    expect(getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean)).toHaveLength(2)
    for (const item of cards) {
      const itemRect = item.getBoundingClientRect()
      const name = item.querySelector<HTMLElement>('.stage-book-name')!
      expect(getComputedStyle(name).whiteSpace).toBe('nowrap')
      expect(getComputedStyle(name).textOverflow).toBe('ellipsis')
      expect(name.getBoundingClientRect().right).toBeLessThanOrEqual(itemRect.right + 0.5)
      const meta = item.querySelector<HTMLElement>('.stage-book-meta')!
      expect(getComputedStyle(meta).whiteSpace).toBe('normal')
      expect(meta.getBoundingClientRect().right).toBeLessThanOrEqual(itemRect.right + 0.5)
      const coverTitle = item.querySelector<HTMLElement>('.stage-book-title')!
      const coverRect = item.querySelector<HTMLElement>('.stage-book-cover')!.getBoundingClientRect()
      expect(coverTitle.getBoundingClientRect().right).toBeLessThanOrEqual(coverRect.right + 0.5)
      expect(coverTitle.getBoundingClientRect().left).toBeGreaterThanOrEqual(coverRect.left - 0.5)
      expect(coverTitle.getBoundingClientRect().bottom).toBeLessThanOrEqual(coverRect.bottom + 0.5)
    }
    expectNoHorizontalOverflow(390)
    expectTouchTargets(390)

    // 点长中文书名封面 → 概览抽屉长书名换行、不超出抽屉/视口
    const longZhItem = cards.find(item => item.textContent?.includes(LONG_ZH))!
    await click(longZhItem.querySelector('.stage-book-cover'))
    await vi.waitFor(() => expect(q('.pk-m-sheet-scrim .stage-ov')).not.toBeNull())
    await vi.waitFor(() => expect(q('.pk-m-sheet-scrim .stage-ov')?.getAttribute('aria-busy')).toBe('false'))
    const dialog = q('.pk-m-sheet-scrim [role="dialog"]')!
    const sheetTitle = dialog.querySelector<HTMLElement>('.stage-ov-title')!
    expect(sheetTitle.textContent).toBe(LONG_ZH)
    const dialogRect = dialog.getBoundingClientRect()
    expect(dialogRect.left).toBeGreaterThanOrEqual(0)
    expect(dialogRect.right).toBeLessThanOrEqual(390.5)
    expect(sheetTitle.getBoundingClientRect().right).toBeLessThanOrEqual(dialogRect.right + 0.5)
    const sheetBody = dialog.querySelector<HTMLElement>('.pk-m-sheet-body')!
    expect(sheetBody.scrollWidth).toBeLessThanOrEqual(sheetBody.clientWidth + 1)
    const openButton = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes(LONG_ZH))!
    expect(openButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(openButton.getBoundingClientRect().right).toBeLessThanOrEqual(dialogRect.right + 0.5)
    expect(openButton.scrollWidth).toBeLessThanOrEqual(openButton.clientWidth + 1)
    await pressEscape(dialog)
    await vi.waitFor(() => expect(q('.pk-m-sheet-scrim')).toBeNull())

    // 英文空书房
    await unmount()
    useLocaleStore.setState({ interfaceLocale: 'en-US', locale: 'en-US' })
    seedEmpty()
    await openMobileLibrary(390)
    await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())
    expect(q('.pk-ml-empty-title')?.textContent).toBe('Your shelf is empty')
    expect(q('.pk-ml-empty-card .pk-m-btn--primary')?.textContent).toContain('New book')
    const alt = qa<HTMLButtonElement>('.pk-ml-empty-alt button')
    expect(alt.map(button => button.textContent?.trim())).toEqual(['Import novel', 'Restore from backup', 'Open a book', 'Import an old project copy'])
    expectNoHorizontalOverflow(390)
    expectTouchTargets(390)
  })

  it('360 / 480px 宽度：保持 2 列书架、无横向溢出、触控 ≥44px', async () => {
    for (const width of [360, 480]) {
      seedLibrary()
      await openMobileLibrary(width, 800)
      await vi.waitFor(() => expect(q('.pk-ml-continue-step')?.textContent).toContain('第 2 章 · 雾钟'))
      expect(q('.stage-shell')!.dataset.mobile).toBe('true')
      const grid = q('.pk-ml-shelf-grid')!
      expect(getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean)).toHaveLength(2)
      const [first, second] = qa(':scope > .stage-book', grid).map(item => item.getBoundingClientRect())
      expect(Math.abs(first.width - (width - 32 - 12) / 2)).toBeLessThanOrEqual(1.5)
      expect(Math.abs(first.top - second.top)).toBeLessThanOrEqual(1)
      expect(second.left).toBeGreaterThanOrEqual(first.right - 1)
      expect(q('.pk-ml-continue-primary')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
      expectNoHorizontalOverflow(width)
      expectTouchTargets(width)
      await unmount()
    }
  })

  it('1.3× 字体缩放（--font-scale: 1.3，390px）：标题/继续写作卡/快捷卡/书架仍不横向溢出，按钮高度只增不减', async () => {
    seedLibrary()
    await openMobileLibrary(390)
    await vi.waitFor(() => expect(q('.pk-ml-continue-step')?.textContent).toContain('第 2 章 · 雾钟'))
    const shell = q('.stage-shell')!
    await act(async () => { shell.style.setProperty('--font-scale', '1.3') })
    expectNoHorizontalOverflow(390)
    expectTouchTargets(390)
    expect(parseFloat(getComputedStyle(q('.pk-ml-greeting-title')!).fontSize)).toBeCloseTo(26 * 1.3, 1)
    expect(q('.pk-ml-continue-primary')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(q('.pk-ml-quick-card--stat')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
  })

  it('深色主题：移动书房随 data-theme 切换纸墨令牌（卡片/强调色/说明文字），仍无横向溢出且触控 ≥44px', async () => {
    seedLibrary()
    await mountShell(390, 844, 'dark')
    await vi.waitFor(() => expect(q('.pk-ml')).not.toBeNull())
    await vi.waitFor(() => expect(q('.pk-ml-continue-step')?.textContent).toContain('第 2 章 · 雾钟'))
    expect(q('.stage-shell')!.dataset.theme).toBe('dark')
    expect(getComputedStyle(q('.pk-ml')!).backgroundColor).toBe('rgb(24, 24, 28)')
    expect(getComputedStyle(q('.pk-ml-continue')!).backgroundColor).toBe('rgb(29, 29, 34)')
    expect(getComputedStyle(q('.pk-ml-continue-kicker')!).color).toBe('rgb(169, 190, 240)')
    expect(getComputedStyle(q('.pk-ml-brand-mark')!).backgroundColor).toBe('rgb(169, 190, 240)')
    expect(getComputedStyle(q('.pk-ml-date')!).color).toBe('rgb(139, 138, 147)')
    expect(getComputedStyle(q('.pk-ml-continue-title')!).color).toBe('rgb(230, 228, 223)')
    expectNoHorizontalOverflow(390)
    expectTouchTargets(390)
  })

  it('1280px 桌面书房零回归：不写 data-mobile、无任何 .pk-ml 节点，保留桌面顶栏/双栏书房/侧栏概览与点封面预览行为；900px 窄桌面同样保持桌面', async () => {
    seedLibrary()
    await mountShell(1280, 800)
    await vi.waitFor(() => expect(q('.stage-lib')).not.toBeNull())
    await vi.waitFor(() => expect(q('.stage-lib-aside .stage-ov')?.getAttribute('aria-busy')).toBe('false'))
    expect(q('.stage-shell')!.dataset.mobile).toBeUndefined()
    expect(q('.pk-ml')).toBeNull()
    expect(qa('.pk-ml-top, .pk-ml-continue, .pk-ml-quick, .pk-ml-shelf, .pk-ml-add, .pk-ml-note')).toHaveLength(0)
    expect(q('.pk-m-topbar')).toBeNull()
    expect(q('.pk-m-bottomnav')).toBeNull()
    expect(q('.stage-topbar')).not.toBeNull()
    expect(q('.stage-spine')).toBeNull()
    expect(q('.stage-window-controls')).not.toBeNull()

    // 桌面双栏结构：左书架 + 右侧栏概览，桌面网格列数 > 2，不输出移动进度条
    const lib = q('.stage-lib')!
    expect(getComputedStyle(lib).maxWidth).toBe('1180px')
    expect(getComputedStyle(lib).paddingTop).toBe('48px')
    expect(qa('.stage-lib > .stage-lib-main')).toHaveLength(1)
    expect(q('.stage-lib-aside')).not.toBeNull()
    expect(qa('.stage-starts .stage-start')).toHaveLength(3)
    const grid = q('.stage-lib .stage-shelf-grid')!
    expect(getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length).toBeGreaterThan(2)
    expect(qa('.stage-lib .stage-book')).toHaveLength(2)
    expect(qa('.stage-lib .stage-book-progress')).toHaveLength(0)
    const desktopCover = q('.stage-lib .stage-book-cover')!
    expect(getComputedStyle(desktopCover).paddingTop).toBe('16px')
    expect(getComputedStyle(q('.stage-library-title')!).fontSize).toBe('40px')
    const aside = q('.stage-lib-aside .stage-ov')!
    expect(aside.textContent).toContain('守塔人把灯又擦了一遍。')
    expect(aside.textContent).toContain('继续写作 · 第 2 章 · 待审稿')

    // 桌面点封面仍在右侧栏预览，不弹 MobileSheet/对话框；主按钮才打开作品
    await click(q('button[aria-label="预览《雾岛》"]'))
    await vi.waitFor(() => expect(q('.stage-lib-aside .stage-ov')?.getAttribute('aria-label')).toBe('《雾岛》概览'))
    await vi.waitFor(() => expect(q('.stage-lib-aside .stage-ov')?.getAttribute('aria-busy')).toBe('false'))
    expect(document.querySelector('.pk-m-sheet-scrim')).toBeNull()
    expect(document.querySelector('.pk-ml-sheet')).toBeNull()
    expect(useProjectStore.getState().openProject).not.toHaveBeenCalled()
    await click([...q('.stage-lib-aside')!.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim().startsWith('打开《雾岛》')))
    expect(useProjectStore.getState().openProject).toHaveBeenCalledWith(ISLAND_PATH)

    // 900px 窄桌面窗口（>820px）：StageShell 仍为桌面分支，不会被误切进移动书房
    await unmount()
    seedLibrary()
    await mountShell(900, 800)
    await vi.waitFor(() => expect(q('.stage-lib')).not.toBeNull())
    expect(q('.stage-shell')!.dataset.mobile).toBeUndefined()
    expect(q('.pk-ml')).toBeNull()
    expect(q('.stage-topbar')).not.toBeNull()
    expect(q('.pk-m-topbar')).toBeNull()
    expect(q('.stage-lib-aside')).not.toBeNull()
  })
})

function searchBtnIn() {
  return q<HTMLButtonElement>('.pk-ml-top button[aria-label="搜索作品、章节、角色"]')
}
