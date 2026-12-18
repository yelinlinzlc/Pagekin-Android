import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../../stage/stage.css'
import '../../../styles/mobile.css'
import type { ProjectData } from '../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { useCharacterStore } from '../../../stores/character-store'
import { useDailyGoalStore } from '../../../stores/daily-goal-store'
import { useDraftStore } from '../../../stores/draft-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useKnowledgeRebuildStore } from '../../../stores/knowledge-rebuild-store'
import { useKnowledgeTidyStore } from '../../../stores/knowledge-tidy-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import { useThemeStore } from '../../../stores/theme-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { useSettingsLeave } from '../../settings/unsaved-settings'
import StageShell from '../../stage/StageShell'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [
  useCharacterStore, useDailyGoalStore, useDraftStore, useEditorStore, useKnowledgeRebuildStore, useKnowledgeTidyStore,
  useLayoutStore, useLLMStore, useLocaleStore, useProjectStore, useSettingsLeave, useStageStore, useThemeStore, useWorkflowStore,
].map(store => snapshot(store as StoreApi<unknown>))

const SESSION = Object.freeze({ projectId: 'lighthouse', leaseId: 'lease-1', projectPath: 'C:\\novels\\lighthouse' })
const NOW = new Date()
const LIGHTHOUSE = {
  id: 'lighthouse', sessionLease: 'lease-1', name: '灯塔', path: SESSION.projectPath,
  novelConfig: {
    genre: '悬疑', totalChapters: 12, wordsPerChapter: 3000, coreOutline: '雾钟提前一刻响起。',
    targetAudience: '成年读者', writingLanguage: 'zh-CN',
  },
  createdAt: new Date(NOW.getTime() - 3 * 86_400_000).toISOString(),
  updatedAt: NOW.toISOString(),
} as unknown as ProjectData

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

const UPDATE_DISABLED = { status: 'disabled', currentVersion: '1.2.2', isReminderDeferred: false }

function makeStats(today: { author: number; ai: number } | null): { today: string; recent: Array<{ day: string; author: number; ai: number }> } {
  return {
    today: '2026-12-18',
    recent: Array.from({ length: 14 }, (_, index) => {
      const day = `2026-12-${String(5 + index).padStart(2, '0')}`
      if (index === 13) return { day, author: today?.author ?? 0, ai: today?.ai ?? 0 }
      if (index === 12) return { day, author: 1800, ai: 200 }
      if (index === 11) return { day, author: 600, ai: 100 }
      return { day, author: 0, ai: 0 }
    }),
  }
}
const STATS_14 = makeStats({ author: 1000, ai: 260 })

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let statsReply: unknown
let statsShouldFail: boolean
let configSetSuccess: boolean
let configSetCalls: number[]

function ipcReply(channel: string, args: unknown[]): unknown {
  if (channel === 'writing-stats:read') {
    if (statsShouldFail) throw new Error('IPC_HANDLER_FAILED')
    return statsReply
  }
  if (channel === 'config:get') return { dailyWordGoal: 2000 }
  if (channel === 'config:set') {
    const payload = args[0] as { dailyWordGoal?: number } | undefined
    if (typeof payload?.dailyWordGoal === 'number') configSetCalls.push(payload.dailyWordGoal)
    return { success: configSetSuccess }
  }
  if (channel === 'update:get-state') return UPDATE_DISABLED
  if (channel === 'project:overview-current') return { state: 'unavailable' }
  if (channel === 'chapter:trash-list') return { success: true, entries: [], damaged: [] }
  if (channel === 'chapter:list-incomplete-deletions') return { success: true, operations: [] }
  if (channel === 'llm:list-models') return []
  if (channel === 'db:project-core-get') return null
  if (channel === 'db:character-roster-read') return { status: 'empty' }
  if (channel === 'db:blueprint-get-all') return BLUEPRINTS
  if (channel === 'db:blueprint-get') return BLUEPRINTS.find(item => item.chapterNumber === Number(args[0])) ?? null
  if (channel === 'db:draft-list-all') return DRAFTS
  if (channel === 'db:draft-list') return DRAFTS.filter(draft => draft.chapterNumber === Number(args[0]))
  if (channel === 'db:draft-get-full') {
    const draft = DRAFTS.find(candidate => candidate.id === Number(args[0]))
    return draft ? { ...draft, content: '雾钟响了三下，林岚回头。' } : null
  }
  if (channel === 'db:revision-list' || channel === 'db:review-list' || channel === 'db:annotation-list' || channel === 'db:review-cycle-get') return []
  if (channel === 'fs:read-json' || channel === 'fs:check-exists') return channel === 'fs:read-json' ? { success: false } : false
  if (channel === 'dialog:select-folder') return null
  if (channel === 'db:recovery-candidate-list') return []
  if (channel === 'generation:list-recovery') return { planning: [], editors: [], reviews: [], drafts: [], batches: [], partial: false }
  if (channel === 'db:get-llm-stats') return { totalCalls: 0, successfulCalls: 0, failedCalls: 0, knownUsageCalls: 0, totalTokens: 0, totalPromptTokens: 0, totalCompletionTokens: 0 }
  if (channel === 'db:get-llm-history') return []
  if (channel === 'kb:stats') return { documentCount: 0, totalChunks: 0, vectorDimension: 0 }
  if (channel === 'kb:get-vector-rebuild-status') return { embeddingConfigured: false, canRebuild: false, totalChunks: 0, vectorlessCount: 0, resumable: false, activeVectorDimension: 0 }
  if (channel.endsWith('-list') || channel.endsWith('get-all')) return []
  return { success: true }
}

function seedWorkspace(options: { sidebarView?: 'home' | 'project' } = {}) {
  setActiveProjectSessionContext(SESSION)
  useProjectStore.setState({
    currentProject: LIGHTHOUSE,
    recentProjects: [{ name: '灯塔', path: SESSION.projectPath, updatedAt: NOW.toISOString(), previewCapabilityId: 'cap-lighthouse' }],
    recentProjectsLoaded: true,
    legacyImportBusy: false,
    legacyImportNotice: '',
    openProject: vi.fn(async () => true),
    removeRecentProject: vi.fn(async () => true),
    deleteProject: vi.fn(async () => true),
  } as never)
  useEditorStore.setState({
    tabs: [{ id: 'tab-config', name: '设定', type: 'config', projectKey: SESSION.projectPath } as never],
    activeTabId: 'tab-config',
  })
  useLayoutStore.setState({
    sidebarView: options.sidebarView ?? 'project', settingsOpen: false, settingsSection: 'llm',
    exportOpen: false, newProjectOpen: false, importNovelOpen: false,
  })
  useDailyGoalStore.setState({ saved: 2000, pending: null, failed: false, loaded: Promise.resolve() })
}

async function mountShell(width: number, height = 844) {
  await page.viewport(width, height)
  await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([width, height]))
  host = document.createElement('div')
  host.style.cssText = `width: ${width}px; height: ${height}px; display: flex;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageShell theme="light" />))
  await vi.waitFor(() => expect(q('.stage-shell')).not.toBeNull())
}

async function unmount() {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.querySelectorAll('.pk-m-sheet-scrim').forEach(node => node.remove())
  document.getElementById('ai-novel-ink-overlay')?.remove()
}

beforeEach(() => {
  statsReply = STATS_14
  statsShouldFail = false
  configSetSuccess = true
  configSetCalls = []
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => ipcReply(channel, args))
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: {
      invoke,
      on: () => () => undefined,
      once: vi.fn(),
      send: vi.fn(),
      setZoomLevel: vi.fn(),
      setZoomFactor: vi.fn(),
      getZoomLevel: vi.fn(() => 0),
    },
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useLLMStore.setState({ loaded: true, models: [], defaultModelId: null, defaultEmbeddingModelId: null })
  useThemeStore.setState({ theme: 'light', resolvedTheme: 'light' })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useDraftStore.setState({ draftsByChapter: {}, dataProjectSession: null, loading: false })
  useDailyGoalStore.setState({ saved: 0, pending: null, failed: false, loaded: null })
  useCharacterStore.setState({ characters: [] } as never)
  useKnowledgeRebuildStore.setState({ byProject: new Map() })
  useKnowledgeTidyStore.setState({ byProject: new Map() })
  useWorkflowStore.setState({ activeRuns: [], history: [], waitingRuns: {}, globalLogs: [] })
  useSettingsLeave.setState({ pending: null, kind: 'leave' })
  useStageStore.setState({
    sheet: null, focus: false, palette: null, work: null, closingTabId: null, proseFind: null,
    chapterFacts: null, spineFacts: null, writeRequest: null, chapterRequest: null, postProcessRequest: null,
    selectionRequest: null, coveredProseFile: null, mergeChoices: {},
  })
  setActiveProjectSessionContext(null)
  useProjectStore.setState({
    currentProject: null, recentProjects: [], recentProjectsLoaded: true, legacyImportBusy: false, legacyImportNotice: '',
    openProject: vi.fn(async () => true), removeRecentProject: vi.fn(async () => true), deleteProject: vi.fn(async () => true),
  } as never)
  useLayoutStore.setState({ sidebarView: 'home', settingsOpen: false, settingsSection: 'llm', exportOpen: false, newProjectOpen: false, importNovelOpen: false })
})

afterEach(async () => {
  await unmount()
  setActiveProjectSessionContext(null)
  Reflect.deleteProperty(window, 'aiNovelAPI')
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

const q = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = host ?? document) => scope.querySelector<T>(selector)
const qa = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = host ?? document) => [...scope.querySelectorAll<T>(selector)]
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

async function typeInto(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function expectNoOverflow(element: HTMLElement, label: string) {
  expect(element.scrollWidth, `${label} 不横向溢出`).toBeLessThanOrEqual(element.clientWidth + 1)
}

function expectWithinViewport(element: HTMLElement, width: number, height: number, label: string) {
  const rect = element.getBoundingClientRect()
  expect(rect.left, `${label} 不越左`).toBeGreaterThanOrEqual(-0.5)
  expect(rect.right, `${label} 不越右`).toBeLessThanOrEqual(width + 0.5)
  expect(rect.top, `${label} 不越上`).toBeGreaterThanOrEqual(-0.5)
  expect(rect.bottom, `${label} 不越下`).toBeLessThanOrEqual(height + 0.5)
}

function expectTouchTargetsIn(scope: HTMLElement, label: string, width: number) {
  const buttons = [...scope.querySelectorAll<HTMLButtonElement>('button')].filter(visible)
  expect(buttons.length, `${label} 有按钮`).toBeGreaterThan(0)
  for (const button of buttons) {
    const rect = button.getBoundingClientRect()
    const name = (button.getAttribute('aria-label') ?? button.textContent ?? '').trim().slice(0, 32)
    expect(rect.height, `${label} 按钮高度 ≥44：${name}`).toBeGreaterThanOrEqual(43.5)
    expect(rect.left, `${label} 按钮不越左：${name}`).toBeGreaterThanOrEqual(-0.5)
    expect(rect.right, `${label} 按钮不越右：${name}`).toBeLessThanOrEqual(width + 0.5)
    expect(button.scrollWidth, `${label} 按钮文字不截断：${name}`).toBeLessThanOrEqual(button.clientWidth + 1)
  }
}

function workRow(action: string) {
  return q<HTMLButtonElement>(`.pk-m-work-item[data-action="${action}"]`)
}

async function openWorkMenu() {
  await click(q('.pk-m-topbar button[aria-label="作品菜单"]'))
  await vi.waitFor(() => expect(q('.pk-m-work-sheet')).not.toBeNull())
  return q<HTMLElement>('.pk-m-work-sheet')!
}

async function waitWorkspaceReady() {
  await vi.waitFor(() => expect(q('.pk-m-rail')?.textContent).toContain('1/12 定稿'))
}

describe('D3-4i 移动作品菜单底部抽屉（H-06，390px）', () => {
  it('底部抽屉：标题/副标题/分组行项/危险项独立危险色/触控 ≥48px/无溢出；点遮罩、Esc 关闭；动作保持原入口与确认流程', async () => {
    seedWorkspace({ sidebarView: 'project' })
    await mountShell(390, 844)
    await waitWorkspaceReady()

    const more = q<HTMLButtonElement>('.pk-m-topbar button[aria-label="作品菜单"]')!
    expect(more.getAttribute('aria-haspopup')).toBe('dialog')

    // 打开：MobileSheet 底部抽屉（不再是桌面锚定 [role=menu]）
    const sheet = await openWorkMenu()
    expect(q('[role="menu"]')).toBeNull()
    expect(sheet.getAttribute('role')).toBe('dialog')
    expect(sheet.getAttribute('aria-modal')).toBe('true')
    expect(sheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('《灯塔》')
    await vi.waitFor(() => expect(sheet.querySelector('.pk-m-sheet-sub')?.textContent).toMatch(/^悬疑 · 12 章 · 正文 1\/12 定稿 · 今天 \d{2}:\d{2} 更新$/))
    await vi.waitFor(() => expect(Math.round(sheet.getBoundingClientRect().bottom)).toBe(844))
    expect(sheet.getBoundingClientRect().left).toBeGreaterThanOrEqual(-0.5)
    expect(sheet.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)
    expectWithinViewport(sheet, 390, 844, '作品菜单抽屉')
    expectNoOverflow(sheet, '作品菜单抽屉 sheet')
    expectNoOverflow(sheet.querySelector<HTMLElement>('.pk-m-work-body')!, '作品菜单抽屉 body')

    // 分组、行项顺序与来源（workMenu + 移动端写作统计/设置）
    const groups = qa<HTMLElement>('.pk-m-work-group', sheet)
    expect(groups.map(group => group.dataset.group)).toEqual(['work', 'files', 'danger'])
    expect(groups.map(group => group.querySelector('.pk-m-work-group-title')?.textContent)).toEqual(['作品', '写作与数据', '危险操作'])
    const items = qa<HTMLButtonElement>('.pk-m-work-item', sheet)
    expect(items.map(item => item.querySelector('.pk-m-work-label')?.textContent)).toEqual([
      '回到书房', '打开其他作品…', '新建作品…', '设置', '写作统计', '导出…', '项目备份', '小说拆解与仿写…', '清除生成内容…', '删除作品…',
    ])
    const sheetRect = sheet.getBoundingClientRect()
    for (const item of items) {
      const rect = item.getBoundingClientRect()
      expect(rect.height, `行高 ≥48：${item.textContent}`).toBeGreaterThanOrEqual(48)
      expect(rect.left).toBeGreaterThanOrEqual(sheetRect.left - 0.5)
      expect(rect.right).toBeLessThanOrEqual(sheetRect.right + 0.5)
      expect(rect.bottom, `行完整可见：${item.textContent}`).toBeLessThanOrEqual(sheetRect.bottom + 0.5)
      expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + 1)
      expect(item.querySelector('.pk-m-work-ic svg')).not.toBeNull()
      expect(item.querySelector('.pk-m-work-chev svg')).not.toBeNull()
    }
    expectTouchTargetsIn(sheet, '作品菜单抽屉', 390)

    // 写作统计行动态摘要来自真实 writing-stats:read + 每日目标
    await vi.waitFor(() => expect(workRow('stats')?.querySelector('.pk-m-work-summary')?.textContent).toBe('今日 1,260 / 2,000 字'))
    expect(workRow('stats')?.getAttribute('data-tone')).toBeNull()
    // 危险项：独立分组 + data-tone + 危险色文字/图标，不使用强调色
    expect(groups[2].dataset.tone).toBe('danger')
    expect(groups[2].querySelectorAll('.pk-m-work-item')).toHaveLength(2)
    const danger = workRow('clear')!
    expect(danger.dataset.tone).toBe('danger')
    expect(groups[1].contains(danger)).toBe(false)
    expect(getComputedStyle(danger.querySelector<HTMLElement>('.pk-m-work-label')!).color).toBe('rgb(180, 35, 24)')
    expect(getComputedStyle(danger.querySelector<HTMLElement>('.pk-m-work-ic')!).backgroundColor).not.toBe(getComputedStyle(workRow('library')!.querySelector<HTMLElement>('.pk-m-work-ic')!).backgroundColor)
    expect(getComputedStyle(groups[2]).backgroundColor).not.toBe(getComputedStyle(groups[0]).backgroundColor)

    // 点抽屉内部不关闭；点遮罩关闭并解锁滚动
    await click(sheet.querySelector('.pk-m-work-body'))
    expect(q('.pk-m-work-sheet')).not.toBeNull()
    await click(q('.pk-m-sheet-scrim'))
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).toBeNull())
    expect(document.documentElement.style.overflow).toBe('')

    // Esc 关闭
    await openWorkMenu()
    await pressEscape(q('.pk-m-work-sheet')!)
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).toBeNull())

    // 动作：新建作品… → 现有 openNewProject + NewWorkDialog
    await openWorkMenu()
    await click(workRow('new'))
    await vi.waitFor(() => expect(useLayoutStore.getState().newProjectOpen).toBe(true))
    expect(q('.pk-m-work-sheet')).toBeNull()
    await vi.waitFor(() => expect(qa<HTMLElement>('[role="dialog"]').some(dialog => dialog.querySelector('h2')?.textContent === '新建作品')).toBe(true))
    const newDialog = qa<HTMLElement>('[role="dialog"]').find(dialog => dialog.querySelector('h2')?.textContent === '新建作品')!
    await click([...newDialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消'))
    await vi.waitFor(() => expect(useLayoutStore.getState().newProjectOpen).toBe(false))

    // 导出… → 现有 openExport
    await openWorkMenu()
    await click(workRow('export'))
    await vi.waitFor(() => expect(useLayoutStore.getState().exportOpen).toBe(true))
    expect(q('.pk-m-work-sheet')).toBeNull()
    await act(async () => useLayoutStore.setState({ exportOpen: false }))

    // 项目备份 → 现有 navigate(settings backup)
    await openWorkMenu()
    await click(workRow('backup'))
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: 'backup' })
    expect(q('.pk-m-work-sheet')).toBeNull()
    await act(async () => useLayoutStore.setState({ settingsOpen: false, settingsSection: 'llm' }))
    await waitWorkspaceReady()

    // 小说拆解与仿写… → 现有 openImportNovel
    await openWorkMenu()
    await click(workRow('import'))
    await vi.waitFor(() => expect(useLayoutStore.getState().importNovelOpen).toBe(true))
    expect(q('.pk-m-work-sheet')).toBeNull()
    await act(async () => useLayoutStore.setState({ importNovelOpen: false }))

    // 打开其他作品… → 现有目录选择（dialog:select-folder project-open）
    await openWorkMenu()
    await click(workRow('open'))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('dialog:select-folder', 'project-open'))
    expect(q('.pk-m-work-sheet')).toBeNull()

    // 设置 → 现有设置壳（工作区进入设置）
    await openWorkMenu()
    await click(workRow('settings'))
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: 'llm' })
    expect(q('.pk-m-work-sheet')).toBeNull()
    await act(async () => useLayoutStore.setState({ settingsOpen: false, settingsSection: 'llm' }))
    await waitWorkspaceReady()

    // 写作统计 → 移动写作统计页（G-07）
    await openWorkMenu()
    await click(workRow('stats'))
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).not.toBeNull())
    expect(q('.pk-m-work-sheet')).toBeNull()
    expect(q('.pk-m-stats-sheet .pk-m-sheet-title')?.textContent).toBe('写作统计与每日目标')
    await click(q('.pk-m-stats-sheet .pk-m-sheet-close'))
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).toBeNull())

    // 危险项「清除生成内容…」：先关抽屉，再弹现有清除确认框（不叠两层模态）；取消后回工作区
    await openWorkMenu()
    await click(workRow('clear'))
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).toBeNull())
    await vi.waitFor(() => expect(qa<HTMLElement>('[role="dialog"]').some(dialog => dialog.querySelector('h2')?.textContent === '清除项目生成内容')).toBe(true))
    const clearDialog = qa<HTMLElement>('[role="dialog"]').find(dialog => dialog.querySelector('h2')?.textContent === '清除项目生成内容')!
    expect(clearDialog.closest('.pk-m-sheet-scrim')).toBeNull()
    expect(clearDialog.querySelector('.pi-btn--danger-solid')?.textContent).toBe('清除所选')
    await click([...clearDialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消'))
    await vi.waitFor(() => expect(qa<HTMLElement>('[role="dialog"]').some(dialog => dialog.querySelector('h2')?.textContent === '清除项目生成内容')).toBe(false))

    // 回到书房 → 现有 backToLibrary，书房根页与底栏恢复
    await openWorkMenu()
    await click(workRow('library'))
    await vi.waitFor(() => expect(useLayoutStore.getState().sidebarView).toBe('home'))
    await vi.waitFor(() => expect(q('.pk-m-bottomnav')).not.toBeNull())
    await vi.waitFor(() => expect(q('.pk-ml')).not.toBeNull())
    expect(q('.pk-m-work-sheet')).toBeNull()
  })
})

describe('D3-4i 移动写作统计页（G-07，390px）', () => {
  it('书房快捷卡 / 作品菜单 / 资料抽屉三个入口打开同一全屏统计页；真实数据（今日/拆分/目标/14 天/汇总/明细/定稿）与目标保存；无溢出且触控 ≥44px', async () => {
    seedWorkspace({ sidebarView: 'home' })
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.pk-ml')).not.toBeNull())
    await vi.waitFor(() => expect(q('.pk-ml-progress-label')?.textContent).toBe('1/12 定稿'))
    await vi.waitFor(() => expect(q('.pk-ml-quick-card--stat .pk-ml-quick-stat')?.textContent).toBe('今日 1,260 / 2,000 字'))

    // 入口 1：书房快捷卡
    const quickCard = q<HTMLButtonElement>('.pk-ml-quick-card[data-action="writing-stats"]')!
    expect(quickCard.tagName).toBe('BUTTON')
    expect(quickCard.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await click(quickCard)
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).not.toBeNull())
    const sheet = q<HTMLElement>('.pk-m-stats-sheet')!
    expect(sheet.getAttribute('role')).toBe('dialog')
    expect(sheet.getAttribute('aria-modal')).toBe('true')
    expect(sheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('写作统计与每日目标')
    expect(sheet.querySelector('.pk-m-sheet-sub')?.textContent).toBe('《灯塔》 · 按本机日期计。导入的稿子不计入。')
    await vi.waitFor(() => expect(Math.round(sheet.getBoundingClientRect().bottom)).toBe(844))
    const sheetRect = sheet.getBoundingClientRect()
    expect(Math.round(sheetRect.left)).toBe(0)
    expect(Math.round(sheetRect.width)).toBe(390)
    expect(Math.round(sheetRect.height)).toBe(844)
    expectWithinViewport(sheet, 390, 844, '写作统计页')
    expectNoOverflow(sheet, '写作统计页 sheet')
    const body = sheet.querySelector<HTMLElement>('.pk-m-stats-body')!
    expectNoOverflow(body, '写作统计页 body')
    expectTouchTargetsIn(sheet, '写作统计页', 390)
    expect(document.documentElement.style.overflow).toBe('hidden')

    // 今日卡：1,260 / 2,000 字（63%），还差 740；手写/AI 拆分
    await vi.waitFor(() => expect(sheet.querySelector('.pk-m-stats-today-num strong')?.textContent).toBe('1,260 / 2,000'))
    expect(sheet.querySelector('.pk-m-stats-today-num')?.textContent).toContain('字')
    expect(sheet.querySelector('.pk-m-stats-chip')?.textContent).toBe('目标 63%')
    const todayText = sheet.querySelector('.pk-m-stats-today')?.textContent ?? ''
    expect(todayText).toContain('每日目标 2,000 字')
    expect(todayText).toContain('还差 740 字')
    expect(todayText).toContain('手写 1,000 字（含编辑器里采用的改写）')
    expect(todayText).toContain('AI 260 字（AI 整章生成与修稿合并）')

    // 每日目标输入
    const goalInput = sheet.querySelector<HTMLInputElement>('.pk-m-stats-goal-input')!
    expect(goalInput.value).toBe('2000')
    expect(goalInput.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(sheet.querySelector('.pk-m-stats-goal-save')?.textContent).toBe('保存目标')

    // 近 14 天：14 行、今天行 aria-current=date、图例、汇总与参考达标
    const days = qa<HTMLElement>('.pk-m-stats-day', sheet)
    expect(days).toHaveLength(14)
    expect(days[13].getAttribute('aria-current')).toBe('date')
    expect(days[13].querySelector('.pk-m-stats-day-label')?.textContent).toContain('今天')
    expect(days[13].querySelector('.pk-m-stats-day-count')?.textContent).toBe('1,260')
    expect(days[12].querySelector('.pk-m-stats-day-count')?.textContent).toBe('2,000')
    expect(days[0].querySelector('.pk-m-stats-day-count')?.textContent).toBe('0')
    expect(days[13].querySelector('.pk-m-stats-day-bar [data-side="author"]')).not.toBeNull()
    expect(days[13].querySelector('.pk-m-stats-day-bar [data-side="ai"]')).not.toBeNull()
    expect(days[13].querySelector('.pk-m-stats-visually-hidden')?.textContent).toContain('手写 1,000，AI 260，合计 1,260')
    const legend = sheet.querySelector('.pk-m-stats-legend')?.textContent ?? ''
    expect(legend).toContain('手写（含编辑器里采用的改写）')
    expect(legend).toContain('AI 整章生成与修稿合并')
    const totals = sheet.querySelector('.pk-m-stats-totals')?.textContent ?? ''
    expect(totals).toContain('近 14 天合计 3,960 字 · 日均（近 14 天） 283 字')
    expect(totals).toContain('参考达标 1 天（按当前目标估算）')

    // 按天明细折叠列表（键盘/原生 details 可访问）
    const details = sheet.querySelector<HTMLDetailsElement>('.pk-m-stats-details')!
    expect(details.open).toBe(false)
    const summary = details.querySelector('summary')!
    expect(summary.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(summary.textContent).toContain('按天明细（手写 / AI / 合计）')
    await click(summary)
    expect(details.open).toBe(true)
    const detailRows = qa<HTMLElement>('.pk-m-stats-detail-row', details)
    expect(detailRows).toHaveLength(14)
    expect(detailRows[13].textContent).toContain('今天')
    expect(detailRows[13].textContent).toContain('手写 1,000')
    expect(detailRows[13].textContent).toContain('AI 260')
    expect(detailRows[13].textContent).toContain('合计 1,260')

    // 定稿统计（来自 useStageView manuscript 阶段）
    const book = sheet.querySelector('.pk-m-stats-book')!
    expect(book.querySelector('.pk-m-stats-book-figure')?.textContent).toContain('1 / 12')
    expect(book.textContent).toContain('共 12 章，已定稿 1 章')
    await click(q('.pk-m-stats-sheet .pk-m-sheet-close'))
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).toBeNull())
    expect(document.documentElement.style.overflow).toBe('')

    // 入口 2：工作区「更多」作品菜单 → 写作统计
    await act(async () => useLayoutStore.setState({ sidebarView: 'project' }))
    await waitWorkspaceReady()
    const menuSheet = await openWorkMenu()
    await vi.waitFor(() => expect(workRow('stats')?.querySelector('.pk-m-work-summary')?.textContent).toBe('今日 1,260 / 2,000 字'))
    await click(workRow('stats'))
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).not.toBeNull())
    expect(q('.pk-m-work-sheet')).toBeNull()
    expect(menuSheet.isConnected).toBe(false)
    const fromMenu = q<HTMLElement>('.pk-m-stats-sheet')!
    await vi.waitFor(() => expect(fromMenu.querySelector('.pk-m-stats-today-num strong')?.textContent).toBe('1,260 / 2,000'))

    // 目标调整：输入 3000 并点「保存目标」→ config:set，今日卡/摘要即时更新，提示「已保存」
    const input = fromMenu.querySelector<HTMLInputElement>('.pk-m-stats-goal-input')!
    await typeInto(input, '3000')
    expect(configSetCalls).toEqual([])
    await click(fromMenu.querySelector('.pk-m-stats-goal-save'))
    await vi.waitFor(() => expect(configSetCalls).toEqual([3000]))
    await vi.waitFor(() => expect(fromMenu.querySelector('.pk-m-stats-today-num strong')?.textContent).toBe('1,260 / 3,000'))
    expect(fromMenu.querySelector('.pk-m-stats-chip')?.textContent).toBe('目标 42%')
    expect(fromMenu.querySelector('.pk-m-stats-today')?.textContent).toContain('每日目标 3,000 字')
    expect(fromMenu.querySelector('.pk-m-stats-today')?.textContent).toContain('还差 1,740 字')
    await vi.waitFor(() => expect(fromMenu.querySelector('.pk-m-stats-save-state')?.textContent).toBe('已保存'))
    expect(useDailyGoalStore.getState().saved).toBe(3000)
    expect(useDailyGoalStore.getState().pending).toBeNull()
    // 再次保存失败：恢复到刚才保存成功的 3000，不残留「已保存」提示
    configSetSuccess = false
    await typeInto(input, '4000')
    await click(fromMenu.querySelector('.pk-m-stats-goal-save'))
    await vi.waitFor(() => expect(fromMenu.querySelector('[role="alert"]')?.textContent).toBe('目标没能保存，已恢复原来的目标。请稍后再改一次。'))
    await vi.waitFor(() => expect(input.value).toBe('3000'))
    expect(useDailyGoalStore.getState()).toMatchObject({ saved: 3000, pending: null, failed: true })
    expect(fromMenu.querySelector('.pk-m-stats-today-num strong')?.textContent).toBe('1,260 / 3,000')
    expect(fromMenu.querySelector('.pk-m-stats-save-state')).toBeNull()
    await pressEscape(fromMenu)
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).toBeNull())
    expect(q('.pk-m-rail')).not.toBeNull()

    // 入口 3：工作区顶栏「资料」→ 写作统计
    await click(q('.pk-m-topbar button[aria-label="作品资料"]'))
    await vi.waitFor(() => expect(q('.pk-m-hub-grid')).not.toBeNull())
    await click(q('[data-resource="stats"]'))
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).not.toBeNull())
    expect(q('.pk-m-hub-grid')).toBeNull()
    const fromResource = q<HTMLElement>('.pk-m-stats-sheet')!
    await vi.waitFor(() => expect(fromResource.querySelector('.pk-m-stats-today-num strong')?.textContent).toBe('1,260 / 3,000'))
    expect(fromResource.querySelector('.pk-m-stats-chip')?.textContent).toBe('目标 42%')
    // 点遮罩关闭统计页，不自动重开资料抽屉
    await click(q('.pk-m-sheet-scrim'))
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).toBeNull())
    expect(q('.pk-m-hub-grid')).toBeNull()
    expect(q('.pk-m-rail')).not.toBeNull()
    expectNoOverflow(q('.stage-shell')!, '390px 移动壳')
  })

  it('空态：近 14 天全 0 显示行动空态（不画空条/不显示假汇总），今日 0 与目标表单仍可用；非法输入恢复原值；目标保存失败回滚并显示桌面错误句', async () => {
    statsReply = {
      today: '2026-12-18',
      recent: Array.from({ length: 14 }, (_, index) => ({ day: `2026-12-${String(5 + index).padStart(2, '0')}`, author: 0, ai: 0 })),
    }
    seedWorkspace({ sidebarView: 'home' })
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.pk-ml-quick-stat')?.textContent).toBe('今日 0 / 2,000 字'))
    await click(q('.pk-ml-quick-card--stat'))
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).not.toBeNull())
    const sheet = q<HTMLElement>('.pk-m-stats-sheet')!
    await vi.waitFor(() => expect(sheet.querySelector('.pk-m-stats-empty')?.textContent).toBe('今天还没开始写。保存正文后，这里会按天记下字数。'))
    expect(sheet.querySelector('.pk-m-stats-today-num strong')?.textContent).toBe('0 / 2,000')
    expect(sheet.querySelector('.pk-m-stats-chip')?.textContent).toBe('目标 0%')
    expect(qa('.pk-m-stats-day', sheet)).toHaveLength(0)
    expect(sheet.querySelector('.pk-m-stats-totals')).toBeNull()
    expect(sheet.querySelector('.pk-m-stats-details')).toBeNull()
    expect(sheet.querySelector('.pk-m-stats-legend')).toBeNull()
    expectNoOverflow(sheet, '空态统计页 sheet')
    expectNoOverflow(bodyOf(sheet), '空态统计页 body')
    expectTouchTargetsIn(sheet, '空态统计页', 390)

    const input = sheet.querySelector<HTMLInputElement>('.pk-m-stats-goal-input')!
    const save = sheet.querySelector<HTMLButtonElement>('.pk-m-stats-goal-save')!
    // 非法输入（负数 / 小数 / 超上限 / 空）恢复原值，不提交
    for (const invalid of ['-5', '12.5', '1000001', '']) {
      await typeInto(input, invalid)
      await click(save)
      await vi.waitFor(() => expect(input.value).toBe('2000'))
    }
    expect(configSetCalls).toEqual([])
    expect(useDailyGoalStore.getState().saved).toBe(2000)

    // 保存失败：恢复原目标 + 显示桌面同款错误句
    configSetSuccess = false
    await typeInto(input, '3000')
    await click(save)
    await vi.waitFor(() => expect(configSetCalls).toEqual([3000]))
    await vi.waitFor(() => expect(sheet.querySelector('[role="alert"]')?.textContent).toBe('目标没能保存，已恢复原来的目标。请稍后再改一次。'))
    expect(input.value).toBe('2000')
    expect(useDailyGoalStore.getState()).toMatchObject({ saved: 2000, pending: null, failed: true })
    expect(sheet.querySelector('.pk-m-stats-chip')?.textContent).toBe('目标 0%')
    // 关闭时清掉失败提示
    await click(sheet.querySelector('.pk-m-sheet-close'))
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).toBeNull())
    expect(useDailyGoalStore.getState().failed).toBe(false)
  })

  it('读取失败：今日显示 —（不显示假 0）、显示失败句与重试按钮，失败时目标仍可保存；重试后恢复真实图表', async () => {
    statsShouldFail = true
    seedWorkspace({ sidebarView: 'home' })
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.pk-ml-quick-stat')?.textContent).toBe('暂时读不到写作统计'))
    await click(q('.pk-ml-quick-card--stat'))
    await vi.waitFor(() => expect(q('.pk-m-stats-state--failed')).not.toBeNull())
    const sheet = q<HTMLElement>('.pk-m-stats-sheet')!
    expect(sheet.querySelector('.pk-m-stats-today-num strong')?.textContent).toBe('—')
    expect(sheet.querySelector('.pk-m-stats-today-num')?.textContent).not.toContain('0')
    expect(sheet.querySelector('.pk-m-stats-state--failed')?.textContent).toContain('暂时读不到写作统计，稍后再打开看看。')
    expect(qa('.pk-m-stats-day', sheet)).toHaveLength(0)
    expect(sheet.querySelector('.pk-m-stats-split')).toBeNull()
    const retry = sheet.querySelector<HTMLButtonElement>('.pk-m-stats-retry')!
    expect(retry.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expectNoOverflow(sheet, '失败态统计页 sheet')
    expectNoOverflow(bodyOf(sheet), '失败态统计页 body')

    // 失败态仍可编辑并保存目标
    const input = sheet.querySelector<HTMLInputElement>('.pk-m-stats-goal-input')!
    await typeInto(input, '2500')
    await click(sheet.querySelector('.pk-m-stats-goal-save'))
    await vi.waitFor(() => expect(configSetCalls).toEqual([2500]))
    await vi.waitFor(() => expect(useDailyGoalStore.getState().saved).toBe(2500))
    await vi.waitFor(() => expect(sheet.querySelector('.pk-m-stats-save-state')?.textContent).toBe('已保存'))
    // 仍处于统计读取失败态，不显示 0
    expect(sheet.querySelector('.pk-m-stats-today-num strong')?.textContent).toBe('—')

    // 重试成功：图表/今日数据恢复，目标为新值 2500
    statsShouldFail = false
    await click(retry)
    await vi.waitFor(() => expect(qa('.pk-m-stats-day', sheet)).toHaveLength(14))
    expect(sheet.querySelector('.pk-m-stats-state--failed')).toBeNull()
    expect(sheet.querySelector('.pk-m-stats-today-num strong')?.textContent).toBe('1,260 / 2,500')
    expect(sheet.querySelector('.pk-m-stats-chip')?.textContent).toBe('目标 50%')
    expect(sheet.querySelector('.pk-m-stats-today')?.textContent).toContain('还差 1,240 字')
    expect(sheet.querySelector('.pk-m-stats-totals')?.textContent).toContain('参考达标 0 天（按当前目标估算）')
    expectNoOverflow(sheet, '重试后统计页 sheet')
    await pressEscape(sheet)
    await vi.waitFor(() => expect(q('.pk-m-stats-sheet')).toBeNull())
  })
})

function bodyOf(sheet: HTMLElement): HTMLElement {
  return sheet.querySelector<HTMLElement>('.pk-m-stats-body')!
}

describe('D3-4i 桌面 1280px 零回归', () => {
  it('桌面工作区仍是原 StageTopBar Menu 弹出菜单（7 项、无移动统计/设置行）与原 DailyGoal 弹层；桌面书房无任何移动节点/抽屉', async () => {
    seedWorkspace({ sidebarView: 'project' })
    await mountShell(1280, 800)
    await vi.waitFor(() => expect(q('.stage-topbar')).not.toBeNull())
    const shell = q<HTMLElement>('.stage-shell')!
    expect(shell.dataset.mobile).toBeUndefined()
    expect(q('.pk-m-topbar')).toBeNull()
    expect(q('.pk-m-rail')).toBeNull()
    expect(q('.pk-ml')).toBeNull()
    expect(q('.pk-m-work-sheet')).toBeNull()
    expect(q('.pk-m-stats-sheet')).toBeNull()
    expect(q('.pk-m-sheet-scrim')).toBeNull()

    // 桌面作品菜单：原 Menu 弹出 7 项，顺序/文案与改动前一致
    const workMenuTrigger = q<HTMLButtonElement>('button[aria-label="《灯塔》作品菜单"]')!
    expect(workMenuTrigger).not.toBeNull()
    await click(workMenuTrigger)
    await vi.waitFor(() => expect(q('[role="menu"]')).not.toBeNull())
    const items = qa<HTMLButtonElement>('[role="menu"] [role="menuitem"]')
    expect(items.map(item => item.textContent)).toEqual([
      '回到书房', '打开其他作品…', '新建作品…', '导出…', '项目备份', '小说拆解与仿写…', '清除生成内容…',
    ])
    expect(items.some(item => item.textContent === '写作统计' || item.textContent === '设置')).toBe(false)
    expect(q('.pk-m-work-sheet')).toBeNull()
    expect(q('[role="dialog"]')).toBeNull()
    await pressEscape(q('[role="menu"]')!)
    await vi.waitFor(() => expect(q('[role="menu"]')).toBeNull())

    // 桌面 DailyGoal：仍是原「每日写作」Popover（今日 1,260 / 2,000 字 + 目标输入 + 14 天记录）
    const goal = q<HTMLButtonElement>('.stage-goal')!
    await vi.waitFor(() => expect(goal.textContent).toContain('今日 1,260 / 2,000 字'))
    await click(goal)
    await vi.waitFor(() => expect(q('.pi-popover')).not.toBeNull())
    const popover = q<HTMLElement>('.pi-popover')!
    expect(popover.querySelector('.pi-popover-title')?.textContent).toBe('每日写作')
    expect(popover.querySelector<HTMLInputElement>('.stage-goal-setting input')?.value).toBe('2000')
    expect(qa('.stage-goal-row', popover)).toHaveLength(14)
    expect(q('.pk-m-stats-sheet')).toBeNull()
    expect(q('.pk-m-work-sheet')).toBeNull()
    await pressEscape(popover)
    await vi.waitFor(() => expect(q('.pi-popover')).toBeNull())

    // 桌面书房：原双栏书房，不渲染移动快捷卡/统计页
    await act(async () => useLayoutStore.setState({ sidebarView: 'home' }))
    await vi.waitFor(() => expect(q('.stage-library')).not.toBeNull())
    expect(shell.dataset.mobile).toBeUndefined()
    expect(q('.pk-ml')).toBeNull()
    expect(q('.pk-ml-quick-card')).toBeNull()
    expect(q('.pk-m-stats-sheet')).toBeNull()
    expect(q('.pk-m-sheet-scrim')).toBeNull()
    expect(q('.stage-topbar')).not.toBeNull()
    expect(q('.stage-lib-aside')).not.toBeNull()
  })
})
