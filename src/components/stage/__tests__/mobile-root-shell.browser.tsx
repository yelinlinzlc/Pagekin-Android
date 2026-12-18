import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../stage.css'
import '../../../styles/mobile.css'
import mobileLibraryCss from '../../../styles/mobile-library.css?raw'
import type { ProjectData } from '../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { useCharacterStore } from '../../../stores/character-store'
import { useDailyGoalStore } from '../../../stores/daily-goal-store'
import { useDraftStore } from '../../../stores/draft-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useKnowledgeRebuildStore } from '../../../stores/knowledge-rebuild-store'
import { useKnowledgeTidyStore } from '../../../stores/knowledge-tidy-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import { useThemeStore } from '../../../stores/theme-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { useSettingsLeave } from '../../settings/unsaved-settings'
import ExitGuardDialog from '../ExitGuardDialog'
import StageShell from '../StageShell'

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
const LIGHTHOUSE = {
  id: 'lighthouse', sessionLease: 'lease-1', name: '灯塔', path: SESSION.projectPath, novelConfig: {},
} as unknown as ProjectData
const UPDATE_DISABLED = { status: 'disabled', currentVersion: '1.2.2', isReminderDeferred: false }
const STATS = { today: '2026-12-18', recent: [{ day: '2026-12-18', author: 1260, ai: 0 }] }

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>

function ipcReply(channel: string): unknown {
  if (channel === 'update:get-state') return UPDATE_DISABLED
  if (channel === 'project:overview-current') return { state: 'unavailable' }
  if (channel === 'writing-stats:read') return STATS
  if (channel === 'config:get') return {}
  if (channel === 'chapter:trash-list') return { success: true, entries: [], damaged: [] }
  if (channel === 'chapter:list-incomplete-deletions') return { success: true, operations: [] }
  if (channel === 'db:project-core-get') return null
  if (channel === 'db:blueprint-get' || channel === 'db:draft-get-full') return null
  if (channel === 'db:character-roster-read') return { status: 'empty' }
  if (channel === 'db:recovery-candidate-list') return []
  if (channel === 'generation:list-recovery') return { planning: [], editors: [], reviews: [], drafts: [], batches: [], partial: false }
  if (channel === 'db:get-llm-stats') return { totalCalls: 0, successfulCalls: 0, failedCalls: 0, knownUsageCalls: 0, totalTokens: 0, totalPromptTokens: 0, totalCompletionTokens: 0 }
  if (channel === 'db:get-llm-history') return []
  if (channel === 'kb:stats') return { documentCount: 0, totalChunks: 0, vectorDimension: 0 }
  if (channel === 'kb:get-vector-rebuild-status') return { embeddingConfigured: false, canRebuild: false, totalChunks: 0, vectorlessCount: 0, resumable: false, activeVectorDimension: 0 }
  if (channel === 'fs:read-json' || channel === 'fs:check-exists') return channel === 'fs:read-json' ? { success: false } : false
  if (channel === 'llm:list-models') return []
  if (channel.endsWith('-list') || channel.endsWith('get-all')) return []
  return { success: true }
}

function seedEmptyLibrary() {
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
  useLayoutStore.setState({ sidebarView: 'home', settingsOpen: false, settingsSection: 'llm', exportOpen: false })
}

function seedProjectWorkspace(options: { sidebarView?: 'home' | 'project' } = {}) {
  setActiveProjectSessionContext(SESSION)
  useProjectStore.setState({
    currentProject: LIGHTHOUSE,
    recentProjects: [],
    recentProjectsLoaded: true,
    legacyImportBusy: false,
    legacyImportNotice: '',
    openProject: vi.fn(async () => true),
    removeRecentProject: vi.fn(async () => true),
    deleteProject: vi.fn(async () => true),
  } as never)
  // 预置一个设定标签（有效类型），避免 useLandingPage 在书房里自动改落点把测试带进工作区
  useEditorStore.setState({
    tabs: [{ id: 'tab-config', name: '设定', type: 'config', projectKey: SESSION.projectPath } as never],
    activeTabId: 'tab-config',
  })
  useLayoutStore.setState({ sidebarView: options.sidebarView ?? 'project', settingsOpen: false, settingsSection: 'llm', exportOpen: false })
}

async function mountShell(width: number, height = 844) {
  await page.viewport(width, height)
  await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([width, height]))
  host = document.createElement('div')
  host.style.cssText = `width: ${width}px; height: ${height}px; display: flex;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageShell theme="light" />))
  await vi.waitFor(() => expect(host!.querySelector('.stage-shell')).not.toBeNull())
}

async function unmount() {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.getElementById('ai-novel-ink-overlay')?.remove()
}

beforeEach(() => {
  invoke = vi.fn(async (channel: string) => ipcReply(channel))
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
  seedEmptyLibrary()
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
const buttonByText = (scope: ParentNode, name: string) => [...scope.querySelectorAll<HTMLButtonElement>('button')]
  .find(button => button.textContent?.trim() === name)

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

describe('移动根壳收尾（D3-4h，≤820px 移动壳 / ≥821px 桌面零回归）', () => {
  it('无作品时根页「运行」：底部导航打开复用 RunSheet 的全屏页（进行中/历史/诊断空态）、关闭与切回书房、390px 不溢出且触控 ≥44px', async () => {
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.pk-m-bottomnav')).not.toBeNull())
    await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())

    expect(q('.stage-panel')?.getAttribute('data-page')).toBe('library')
    expect(q('.pk-m-topbar')).not.toBeNull()
    expect(qa('.pk-m-nav-item').map(item => item.dataset.tab)).toEqual(['library', 'run', 'settings'])
    expect(q('[data-tab="library"]')?.getAttribute('aria-current')).toBe('page')

    await click(q('[data-tab="run"]'))
    await vi.waitFor(() => expect(q('.pk-m-root-run .pi-sheet.pk-m-run-sheet')).not.toBeNull())
    const rootRun = q('.pk-m-root-run')!
    const sheet = q<HTMLElement>('.pk-m-root-run .pi-sheet')!
    expect(sheet.classList.contains('pk-m-root-run-sheet')).toBe(true)
    expect(q('.pk-m-topbar')).toBeNull()
    expect(q('.stage-panel[data-page="library"]')).toBeNull()
    expect(q('.pi-sheet-title')?.textContent).toBe('运行')
    expect(qa('.pi-sheet-tab').map(tab => tab.textContent)).toEqual(['进行中', '历史', '诊断'])
    expect(q('.pi-sheet-tab[aria-selected="true"]')?.textContent).toBe('进行中')
    expect(q('.pi-sheet-body .pi-empty-title')?.textContent).toBe('没有进行中的运行')
    expect(q('.pi-sheet-body')?.textContent).toContain('没有进行中的运行')
    const closeButton = q<HTMLButtonElement>('.pk-m-root-run .pi-sheet-head button[aria-label="返回书房"]')!
    expect(closeButton).not.toBeNull()
    expect(buttonByText(sheet, '回到书房')).toBeTruthy()
    expect(q('[data-tab="run"]')?.getAttribute('aria-current')).toBe('page')
    expect(q('.pk-m-bottomnav')).not.toBeNull()

    // 390px 几何：根运行页铺满宽度、内容与按钮不横向溢出、触控 ≥44px
    const rootRect = rootRun.getBoundingClientRect()
    expect(Math.round(rootRect.left)).toBe(0)
    expect(Math.round(rootRect.width)).toBe(390)
    expectNoOverflow(sheet, '根运行页 sheet')
    expectNoOverflow(q('.pi-sheet-body')!, '根运行页 body')
    expectNoOverflow(rootRun, '根运行页')
    expectWithinViewport(sheet, 390, Math.min(844, window.innerHeight), '根运行页 sheet')
    expectTouchTargetsIn(sheet, '根运行页-进行中', 390)
    expect(q('.pk-m-bottomnav')!.getBoundingClientRect().bottom).toBeLessThanOrEqual(844.5)

    // 历史空态
    const tabButton = (name: string) => qa<HTMLButtonElement>('.pi-sheet-tab').find(tab => tab.textContent === name)!
    await click(tabButton('历史'))
    await vi.waitFor(() => expect(q('.pi-sheet-body .pi-empty-title')?.textContent).toBe('还没有运行记录'))
    expect(buttonByText(q('.pi-sheet-body')!, '回到书房')).toBeTruthy()
    expectNoOverflow(q('.pi-sheet-body')!, '根运行页-历史 body')
    expectTouchTargetsIn(q('.pi-sheet-body')!, '根运行页-历史', 390)

    // 诊断空态（复用 RunDiagnostics：日志 + AI 调用记录）
    await click(tabButton('诊断'))
    await vi.waitFor(() => expect(q('.pk-m-root-run .run-diagnostics')).not.toBeNull())
    expect(q('.pi-sheet-body')?.textContent).toContain('还没有日志。')
    expect(q('.pi-sheet-body')?.textContent).toContain('还没有调用记录。')
    expectNoOverflow(q('.pi-sheet-body')!, '根运行页-诊断 body')
    expectTouchTargetsIn(q('.pi-sheet-body')!, '根运行页-诊断', 390)

    // Esc 关闭：回书房根页 + 底栏回到书房
    await pressEscape(q('.pk-m-root-run .pi-sheet')!)
    await vi.waitFor(() => expect(q('.pk-m-root-run')).toBeNull())
    expect(useStageStore.getState().sheet).toBeNull()
    await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())
    expect(q('[data-tab="library"]')?.getAttribute('aria-current')).toBe('page')

    // 打开后点「返回书房」关闭按钮
    await click(q('[data-tab="run"]'))
    await vi.waitFor(() => expect(q('.pk-m-root-run .pi-sheet')).not.toBeNull())
    await click(q('.pk-m-root-run .pi-sheet-head button[aria-label="返回书房"]'))
    await vi.waitFor(() => expect(q('.pk-m-root-run')).toBeNull())
    await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())

    // 打开后点底栏「书房」切回书房
    await click(q('[data-tab="run"]'))
    await vi.waitFor(() => expect(q('.pk-m-root-run .pi-sheet')).not.toBeNull())
    await click(q('[data-tab="library"]'))
    await vi.waitFor(() => expect(q('.pk-m-root-run')).toBeNull())
    expect(useStageStore.getState().sheet).toBeNull()
    expect(useLayoutStore.getState().sidebarView).toBe('home')
    await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())
    expect(q('[data-tab="library"]')?.getAttribute('aria-current')).toBe('page')

    // 设置 → 运行：无作品时关闭设置并展示根运行页
    await click(q('[data-tab="settings"]'))
    await vi.waitFor(() => expect(q('.stage-settings')).not.toBeNull())
    expect(q('.pk-m-root-run')).toBeNull()
    await click(q('[data-tab="run"]'))
    await vi.waitFor(() => expect(q('.pk-m-root-run .pi-sheet')).not.toBeNull())
    expect(useLayoutStore.getState().settingsOpen).toBe(false)
    expect(q('[data-tab="run"]')?.getAttribute('aria-current')).toBe('page')

    // 已在根运行页（sidebarView=project）→ 设置 → 运行：同样关闭设置回到根运行页
    await click(q('[data-tab="settings"]'))
    await vi.waitFor(() => expect(q('.stage-settings')).not.toBeNull())
    expect(q('.pk-m-root-run')).toBeNull()
    await click(q('[data-tab="run"]'))
    await vi.waitFor(() => expect(q('.pk-m-root-run .pi-sheet')).not.toBeNull())
    expect(useLayoutStore.getState().settingsOpen).toBe(false)
    expect(useStageStore.getState().sheet).toEqual({ kind: 'run', tab: 'active' })
  })

  it('有作品时保持原行为：书房点「运行」进入工作区侧页（不渲染根运行页、底栏隐藏），关闭侧页仍在工作区', async () => {
    seedProjectWorkspace({ sidebarView: 'home' })
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.pk-m-bottomnav')).not.toBeNull())
    await vi.waitFor(() => expect(q('.pk-ml')).not.toBeNull())

    await click(q('[data-tab="run"]'))
    await vi.waitFor(() => expect(q('.pk-m-rail')).not.toBeNull())
    await vi.waitFor(() => expect(q('.stage-sheet-slot > .pi-sheet.pk-m-run-sheet')).not.toBeNull())
    expect(q('.pk-m-root-run')).toBeNull()
    expect(q('.pk-m-bottomnav')).toBeNull()
    expect(useLayoutStore.getState().sidebarView).toBe('project')
    const close = q<HTMLButtonElement>('.stage-sheet-slot .pi-sheet-head button[aria-label="收起运行侧页"]')!
    expect(close).not.toBeNull()
    await click(close)
    await vi.waitFor(() => expect(useStageStore.getState().sheet).toBeNull())
    expect(q('.stage-sheet-slot')).toBeNull()
    expect(q('.pk-m-rail')).not.toBeNull()
    expect(q('.pk-m-bottomnav')).toBeNull()
  })

  it('顶栏去重改为 JS 判定（data-library-home，不用 :has()）：390/480 书房隐藏、设置/工作区恢复，1280 桌面无 data-mobile 且不输出新属性', async () => {
    expect(mobileLibraryCss).not.toContain(":has(.stage-panel[data-page='library'])")
    expect(mobileLibraryCss).toContain("[data-library-home='true'] > .pk-m-topbar")

    for (const width of [390, 480]) {
      await mountShell(width, 844)
      await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())
      const shell = q<HTMLElement>('.stage-shell')!
      expect(shell.dataset.mobile).toBe('true')
      expect(shell.dataset.libraryHome).toBe('true')
      expect(getComputedStyle(q('.pk-m-topbar')!).display).toBe('none')
      expectNoOverflow(shell, `${width} 书房根页壳`)

      await click(q('[data-tab="settings"]'))
      await vi.waitFor(() => expect(q('.stage-settings')).not.toBeNull())
      expect(shell.dataset.libraryHome).toBeUndefined()
      expect(getComputedStyle(q('.pk-m-topbar')!).display).not.toBe('none')
      expect(q('.pk-m-topbar-title')?.textContent).toBe('设置')

      await click(q('.pk-m-topbar button[aria-label="返回书房"]'))
      await vi.waitFor(() => expect(q('.stage-settings')).toBeNull())
      await vi.waitFor(() => expect(shell.dataset.libraryHome).toBe('true'))
      expect(getComputedStyle(q('.pk-m-topbar')!).display).toBe('none')
      await unmount()
    }

    // 工作区：不隐藏顶栏（MobileTopBar 由 data-rail-below 处理与阶段轨的接缝，不依赖 :has）
    seedProjectWorkspace()
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.pk-m-rail')).not.toBeNull())
    const workShell = q<HTMLElement>('.stage-shell')!
    expect(workShell.dataset.libraryHome).toBeUndefined()
    expect(q('.pk-m-topbar')?.hasAttribute('data-rail-below')).toBe(true)
    expect(getComputedStyle(q('.pk-m-topbar')!).display).not.toBe('none')
    await unmount()

    // 1280 桌面：无 data-mobile / data-library-home，无任何 pk-m-* 节点
    seedProjectWorkspace()
    await mountShell(1280, 800)
    await vi.waitFor(() => expect(q('.stage-topbar')).not.toBeNull())
    const desktop = q<HTMLElement>('.stage-shell')!
    expect(desktop.dataset.mobile).toBeUndefined()
    expect(desktop.dataset.libraryHome).toBeUndefined()
    expect(q('.pk-m-topbar')).toBeNull()
    expect(q('.pk-m-rail')).toBeNull()
    expect(q('.pk-m-bottomnav')).toBeNull()
    expect(q('.pk-m-root-run')).toBeNull()
    expect(q('.stage-spine')).not.toBeNull()
    await unmount()

    seedEmptyLibrary()
    await mountShell(1280, 800)
    await vi.waitFor(() => expect(q('.stage-topbar')).not.toBeNull())
    const desktopLibrary = q<HTMLElement>('.stage-shell')!
    expect(desktopLibrary.dataset.mobile).toBeUndefined()
    expect(desktopLibrary.dataset.libraryHome).toBeUndefined()
    expect(q('.pk-m-topbar')).toBeNull()
    expect(q('.pk-ml')).toBeNull()
    expect(q('.stage-library')).not.toBeNull()
  })

  it('移动搜索（StagePalette）390px：近全屏单列、输入过滤/无结果可读、点结果跳转、取消与 Esc 关闭；1280 桌面保持原 580px 居中面板', async () => {
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())
    const searchButton = q<HTMLButtonElement>('.pk-ml-top button[aria-label="搜索作品、章节、角色"]')!
    expect(searchButton).not.toBeNull()
    await click(searchButton)
    await vi.waitFor(() => expect(q('.stage-palette')).not.toBeNull())

    await vi.waitFor(() => expect(Math.round(q('.stage-palette')!.getBoundingClientRect().top)).toBe(8))
    const palette = q('.stage-palette')!
    const paletteRect = palette.getBoundingClientRect()
    const viewportHeight = window.innerHeight
    expect(paletteRect.left).toBeGreaterThanOrEqual(7.5)
    expect(paletteRect.right).toBeLessThanOrEqual(382.5)
    expect(paletteRect.top).toBeGreaterThanOrEqual(7.5)
    expect(paletteRect.bottom).toBeLessThanOrEqual(viewportHeight - 7.5 + 0.5)
    expect(paletteRect.width).toBeGreaterThanOrEqual(360)
    expect(paletteRect.height).toBeGreaterThanOrEqual(viewportHeight - 20)
    expectNoOverflow(palette, '移动搜索面板')
    expectNoOverflow(q('.stage-palette-list')!, '移动搜索列表')

    const input = q<HTMLInputElement>('.stage-palette-input input')!
    await vi.waitFor(() => expect(document.activeElement).toBe(input))
    const cancel = q<HTMLButtonElement>('.stage-palette-cancel')!
    expect(cancel.textContent).toBe('取消')
    expect(cancel.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    expect(cancel.getBoundingClientRect().left).toBeGreaterThanOrEqual(paletteRect.left)
    expect(cancel.getBoundingClientRect().right).toBeLessThanOrEqual(paletteRect.right + 0.5)
    expect(getComputedStyle(q('.stage-palette-input kbd')!).display).toBe('none')
    expect(getComputedStyle(q('.stage-palette-foot')!).display).toBe('none')

    const options = () => qa<HTMLElement>('.stage-palette-option')
    expect(options().length).toBeGreaterThan(0)
    for (const option of options()) {
      const rect = option.getBoundingClientRect()
      expect(rect.height).toBeGreaterThanOrEqual(43.5)
      expect(rect.left).toBeGreaterThanOrEqual(paletteRect.left - 0.5)
      expect(rect.right).toBeLessThanOrEqual(paletteRect.right + 0.5)
      expect(option.scrollWidth).toBeLessThanOrEqual(option.clientWidth + 1)
    }
    const firstRowLeft = options()[0].getBoundingClientRect().left
    expect(options().every(option => Math.abs(option.getBoundingClientRect().left - firstRowLeft) <= 1)).toBe(true)

    // 输入过滤：只剩「设置」
    await typeInto(input, '设置')
    await vi.waitFor(() => expect(options().length).toBe(1))
    expect(options()[0].textContent).toContain('设置')

    // 无结果空态可读、不溢出
    await typeInto(input, 'zzzz-no-match')
    await vi.waitFor(() => expect(q('.stage-palette-empty')).not.toBeNull())
    const empty = q('.stage-palette-empty')!
    expect(empty.textContent).toBe('没有找到匹配的内容')
    expect(parseFloat(getComputedStyle(empty).fontSize)).toBeGreaterThanOrEqual(13)
    expect(empty.getBoundingClientRect().width).toBeGreaterThan(200)
    expect(empty.getBoundingClientRect().right).toBeLessThanOrEqual(paletteRect.right + 0.5)
    expect(empty.scrollWidth).toBeLessThanOrEqual(empty.clientWidth + 1)

    // 点结果「设置」：关闭面板并走现有 navigate(settings)
    await typeInto(input, '设置')
    await vi.waitFor(() => expect(options().length).toBe(1))
    await click(options()[0])
    await vi.waitFor(() => expect(useStageStore.getState().palette).toBeNull())
    await vi.waitFor(() => expect(useLayoutStore.getState().settingsOpen).toBe(true))
    await vi.waitFor(() => expect(q('.stage-settings')).not.toBeNull())

    // 取消按钮关闭
    await act(async () => useStageStore.setState({ palette: 'commands' }))
    await vi.waitFor(() => expect(q('.stage-palette')).not.toBeNull())
    expect(q('.stage-palette-cancel')).not.toBeNull()
    await click(q('.stage-palette-cancel'))
    await vi.waitFor(() => expect(useStageStore.getState().palette).toBeNull())

    // Esc 关闭
    await act(async () => useStageStore.setState({ palette: 'commands' }))
    await vi.waitFor(() => expect(q('.stage-palette')).not.toBeNull())
    await pressEscape(q('.stage-palette')!)
    await vi.waitFor(() => expect(useStageStore.getState().palette).toBeNull())
    expectNoOverflow(q('.stage-shell')!, '390px 移动壳')
    await unmount()

    // 1280 桌面：原居中面板 580px、无移动取消按钮/无隐藏 kbd/foot
    seedProjectWorkspace()
    await mountShell(1280, 800)
    await vi.waitFor(() => expect(q('.stage-topbar')).not.toBeNull())
    await act(async () => useStageStore.setState({ palette: 'commands' }))
    await vi.waitFor(() => expect(q('.stage-palette')).not.toBeNull())
    await vi.waitFor(() => expect(q('.stage-palette')!.getBoundingClientRect().top).toBeCloseTo(800 * 0.14, 0))
    const desktopPalette = q('.stage-palette')!
    const desktopRect = desktopPalette.getBoundingClientRect()
    expect(desktopRect.width).toBeCloseTo(580, 0)
    expect(desktopRect.top).toBeCloseTo(800 * 0.14, 0)
    expect(q('.stage-palette-cancel')).toBeNull()
    expect(getComputedStyle(q('.stage-palette-input kbd')!).display).not.toBe('none')
    expect(getComputedStyle(q('.stage-palette-foot')!).display).not.toBe('none')
    const desktopInput = q<HTMLInputElement>('.stage-palette-input input')!
    await typeInto(desktopInput, '设置')
    await vi.waitFor(() => expect(options().length).toBeGreaterThan(0))
    await pressEscape(desktopPalette)
    await vi.waitFor(() => expect(useStageStore.getState().palette).toBeNull())
  })

  it('移动顶栏「更多」作品菜单底部抽屉 390px：行项 ≥48px、危险项分组/危险色、动作触发与确认、Esc/遮罩关闭；无作品根页不挂载资料抽屉', async () => {
    seedProjectWorkspace()
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.pk-m-rail')).not.toBeNull())
    expect(q('.pk-m-topbar button[aria-label="作品资料"]')).not.toBeNull()
    expect(q('.pk-m-hub-grid')).toBeNull()

    const more = q<HTMLButtonElement>('.pk-m-topbar button[aria-label="作品菜单"]')!
    await click(more)
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).not.toBeNull())
    expect(q('[role="menu"]')).toBeNull()
    const sheet = q<HTMLElement>('.pk-m-work-sheet')!
    expect(sheet.getAttribute('role')).toBe('dialog')
    expect(sheet.getAttribute('aria-modal')).toBe('true')
    expect(sheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('《灯塔》')
    expect(sheet.querySelector('.pk-m-sheet-sub')?.textContent).toBe('作品菜单')
    await vi.waitFor(() => expect(Math.round(sheet.getBoundingClientRect().bottom)).toBe(844))
    expectWithinViewport(sheet, 390, 844, '作品菜单抽屉')
    expectNoOverflow(sheet, '作品菜单抽屉')
    expectNoOverflow(sheet.querySelector<HTMLElement>('.pk-m-work-body')!, '作品菜单 body')
    const items = [...sheet.querySelectorAll<HTMLButtonElement>('.pk-m-work-item')]
    expect(items.map(item => item.querySelector('.pk-m-work-label')?.textContent)).toEqual([
      '回到书房', '打开其他作品…', '新建作品…', '设置', '写作统计', '导出…', '项目备份', '小说拆解与仿写…', '清除生成内容…', '删除作品…',
    ])
    const sheetRect = sheet.getBoundingClientRect()
    for (const item of items) {
      const rect = item.getBoundingClientRect()
      expect(rect.height, `菜单行高度：${item.textContent}`).toBeGreaterThanOrEqual(47.5)
      expect(rect.left).toBeGreaterThanOrEqual(sheetRect.left - 0.5)
      expect(rect.right).toBeLessThanOrEqual(sheetRect.right + 0.5)
      expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + 1)
      expect(item.querySelector('.pk-m-work-ic svg')).not.toBeNull()
    }
    const danger = items.find(item => item.dataset.action === 'clear')!
    expect(danger.dataset.tone).toBe('danger')
    expect(getComputedStyle(danger.querySelector<HTMLElement>('.pk-m-work-label')!).color).toBe('rgb(180, 35, 24)')
    expect(sheet.querySelector('[data-group="danger"]')?.getAttribute('data-tone')).toBe('danger')
    expect(items.find(item => item.dataset.action === 'stats')?.querySelector('.pk-m-work-summary')?.textContent).toBe('今日 1,260 字')

    // 点「导出…」：先关闭抽屉并复用现有 openExport
    await click(items.find(item => item.dataset.action === 'export'))
    await vi.waitFor(() => expect(useLayoutStore.getState().exportOpen).toBe(true))
    expect(q('.pk-m-work-sheet')).toBeNull()
    await act(async () => useLayoutStore.setState({ exportOpen: false }))

    // 危险项「清除生成内容…」：先关抽屉，再弹现有清除确认框（不叠两层模态）；取消后回到工作区
    await click(more)
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).not.toBeNull())
    await click(q('.pk-m-work-item[data-action="clear"]'))
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).toBeNull())
    await vi.waitFor(() => expect(qa<HTMLElement>('[role="dialog"]').some(dialog => dialog.querySelector('h2')?.textContent === '清除项目生成内容')).toBe(true))
    const clearDialog = qa<HTMLElement>('[role="dialog"]').find(dialog => dialog.querySelector('h2')?.textContent === '清除项目生成内容')!
    expect(clearDialog.closest('.pk-m-sheet-scrim')).toBeNull()
    expect(clearDialog.querySelector<HTMLButtonElement>('.pi-btn--danger-solid')).not.toBeNull()
    await click([...clearDialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '取消'))
    await vi.waitFor(() => expect(qa<HTMLElement>('[role="dialog"]').some(dialog => dialog.querySelector('h2')?.textContent === '清除项目生成内容')).toBe(false))

    // 点「回到书房」回书房根页（底栏出现）
    await click(more)
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).not.toBeNull())
    await click(q('.pk-m-work-item[data-action="library"]'))
    await vi.waitFor(() => expect(useLayoutStore.getState().sidebarView).toBe('home'))
    await vi.waitFor(() => expect(q('.pk-m-bottomnav')).not.toBeNull())
    await vi.waitFor(() => expect(q('.pk-ml')).not.toBeNull())
    expect(q('.pk-m-work-sheet')).toBeNull()

    // Esc 关闭；重开点遮罩关闭
    await act(async () => useLayoutStore.setState({ sidebarView: 'project' }))
    await vi.waitFor(() => expect(q('.pk-m-rail')).not.toBeNull())
    await click(q('.pk-m-topbar button[aria-label="作品菜单"]'))
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).not.toBeNull())
    await pressEscape(q('.pk-m-work-sheet')!)
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).toBeNull())
    await click(q('.pk-m-topbar button[aria-label="作品菜单"]'))
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).not.toBeNull())
    await click(q('.pk-m-sheet-scrim'))
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).toBeNull())
    await unmount()

    // 无作品书房根页：无资料按钮、不挂载资料抽屉（8 项不会因无当前作品报错）
    seedEmptyLibrary()
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())
    expect(q('.pk-m-topbar button[aria-label="作品资料"]')).toBeNull()
    expect(q('.pk-m-hub-grid')).toBeNull()
    expect(q('.pk-m-sheet-scrim')).toBeNull()
    await click(q('[data-tab="settings"]'))
    await vi.waitFor(() => expect(q('.stage-settings')).not.toBeNull())
    expect(q('.pk-m-hub-grid')).toBeNull()
    await click(q('[data-tab="library"]'))
    await vi.waitFor(() => expect(q('.pk-ml--empty')).not.toBeNull())
    expect(q('.pk-m-hub-grid')).toBeNull()
  })

  it('退出保护/未保存确认 390px：关未保存标签页确认、设置页未保存离开确认、退出确认对话框都在视口内且按钮 ≥44px', async () => {
    // A. 关闭有未保存修改的标签页
    seedProjectWorkspace()
    useEditorStore.setState({
      tabs: [
        { id: 'tab-a', name: '第 3 章 雾钟', type: 'chapter', projectKey: SESSION.projectPath, dirty: true, content: '草稿内容', savedContent: '已保存内容' },
        { id: 'tab-b', name: '设定', type: 'config', projectKey: SESSION.projectPath },
      ] as never,
      activeTabId: 'tab-a',
    })
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.stage-tabs')).not.toBeNull())
    const tabClose = q<HTMLButtonElement>('.stage-tab-close')!
    expect(tabClose.getAttribute('aria-label')).toContain('有未保存的修改')
    await click(tabClose)
    await vi.waitFor(() => expect(q('[role="dialog"]')).not.toBeNull())
    const discardDialog = q<HTMLElement>('[role="dialog"]')!
    expect(discardDialog.querySelector('h2')?.textContent).toBe('放弃未保存的修改？')
    expect(discardDialog.textContent).toContain('第 3 章 雾钟')
    expectWithinViewport(discardDialog, 390, 844, '关标签确认框')
    expectNoOverflow(discardDialog, '关标签确认框')
    expectNoOverflow(discardDialog.querySelector<HTMLElement>('.pi-dialog-body')!, '关标签确认框 body')
    const keepEditing = buttonByText(discardDialog, '继续编辑')!
    const discardClose = buttonByText(discardDialog, '放弃并关闭')!
    expect(keepEditing).toBeTruthy()
    expect(discardClose).toBeTruthy()
    for (const button of [keepEditing, discardClose]) {
      const rect = button.getBoundingClientRect()
      expect(rect.height).toBeGreaterThanOrEqual(43.5)
      expect(rect.left).toBeGreaterThanOrEqual(-0.5)
      expect(rect.right).toBeLessThanOrEqual(390.5)
      expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth + 1)
    }
    await click(keepEditing)
    await vi.waitFor(() => expect(q('[role="dialog"]')).toBeNull())
    expect(useEditorStore.getState().tabs.some(tab => tab.id === 'tab-a')).toBe(true)
    expect(useStageStore.getState().closingTabId).toBeNull()
    await click(tabClose)
    await vi.waitFor(() => expect(q('[role="dialog"]')).not.toBeNull())
    await click(buttonByText(q('[role="dialog"]')!, '放弃并关闭'))
    await vi.waitFor(() => expect(q('[role="dialog"]')).toBeNull())
    await vi.waitFor(() => expect(useEditorStore.getState().tabs.some(tab => tab.id === 'tab-a')).toBe(false))
    await unmount()

    // B. 设置页有未保存输入离开确认
    useEditorStore.setState({ tabs: [], activeTabId: null })
    seedEmptyLibrary()
    useLayoutStore.setState({ sidebarView: 'home', settingsOpen: true, settingsSection: 'skills' })
    await mountShell(390, 844)
    await vi.waitFor(() => expect(q('.stage-settings')).not.toBeNull())
    const skillUrl = await vi.waitFor(() => {
      const input = q<HTMLInputElement>('input[aria-label="GitHub Skill 地址"]')
      expect(input).not.toBeNull()
      return input!
    })
    await typeInto(skillUrl, 'https://github.com/owner/skill')
    await click(q('.stage-set-back'))
    await vi.waitFor(() => expect(q('[role="dialog"]')).not.toBeNull())
    const settingsDialog = q<HTMLElement>('[role="dialog"]')!
    expect(settingsDialog.querySelector('h2')?.textContent).toBe('放弃未保存的修改？')
    expect(settingsDialog.textContent).toContain('这一页有还没保存的修改，离开后会丢失。')
    expectWithinViewport(settingsDialog, 390, 844, '设置离开确认框')
    expectNoOverflow(settingsDialog, '设置离开确认框')
    expectNoOverflow(settingsDialog.querySelector<HTMLElement>('.pi-dialog-body')!, '设置离开确认框 body')
    const keepEditingSettings = buttonByText(settingsDialog, '继续编辑')!
    const discardChanges = buttonByText(settingsDialog, '放弃修改')!
    for (const button of [keepEditingSettings, discardChanges]) {
      const rect = button.getBoundingClientRect()
      expect(rect.height).toBeGreaterThanOrEqual(43.5)
      expect(rect.left).toBeGreaterThanOrEqual(-0.5)
      expect(rect.right).toBeLessThanOrEqual(390.5)
      expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth + 1)
    }
    await click(keepEditingSettings)
    await vi.waitFor(() => expect(q('[role="dialog"]')).toBeNull())
    expect(useLayoutStore.getState().settingsOpen).toBe(true)
    expect(skillUrl.value).toBe('https://github.com/owner/skill')
    await click(q('.stage-set-back'))
    await vi.waitFor(() => expect(q('[role="dialog"]')).not.toBeNull())
    await click(buttonByText(q('[role="dialog"]')!, '放弃修改'))
    await vi.waitFor(() => expect(useLayoutStore.getState().settingsOpen).toBe(false))
    await vi.waitFor(() => expect(q('.pk-ml')).not.toBeNull())
    await unmount()

    // C. 退出保护对话框（Portal 到 .pi-overlay-host，不受 data-mobile 影响；窄屏样式在 mobile.css）
    const cancelExit = vi.fn(async () => undefined)
    const discardAndExit = vi.fn(async () => undefined)
    const saveAndExit = vi.fn(async () => undefined)
    await page.viewport(390, 844)
    host = document.createElement('div')
    host.style.cssText = 'width: 390px; height: 844px; display: flex;'
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(
      <div className="paper-ink stage-root" data-theme="light">
        <ExitGuardDialog guard={{ exitRequest: { requestId: 'close-1' }, exitBusy: false, exitError: null, cancelExit, discardAndExit, saveAndExit }} />
      </div>,
    ))
    await vi.waitFor(() => expect(document.querySelector('.pi-dialog.stage-exit-dialog')).not.toBeNull())
    const exitDialog = document.querySelector<HTMLElement>('.pi-dialog.stage-exit-dialog')!
    expect(exitDialog.querySelector('h2')?.textContent).toBe('退出前处理未保存的内容')
    expectWithinViewport(exitDialog, 390, 844, '退出保护对话框')
    expectNoOverflow(exitDialog, '退出保护对话框')
    expectNoOverflow(exitDialog.querySelector<HTMLElement>('.pi-dialog-body')!, '退出保护对话框 body')
    const exitButtons = [...exitDialog.querySelectorAll<HTMLButtonElement>('.pi-dialog-foot .pi-btn')]
    expect(exitButtons.map(button => button.textContent)).toEqual(['取消', '放弃并退出', '保存并退出'])
    for (const button of exitButtons) {
      const rect = button.getBoundingClientRect()
      expect(rect.height).toBeGreaterThanOrEqual(43.5)
      expect(rect.left).toBeGreaterThanOrEqual(-0.5)
      expect(rect.right).toBeLessThanOrEqual(390.5)
      expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth + 1)
    }
    await click(exitButtons[2])
    expect(saveAndExit).toHaveBeenCalledTimes(1)
    await click(exitButtons[0])
    expect(cancelExit).toHaveBeenCalledTimes(1)
  })
})
