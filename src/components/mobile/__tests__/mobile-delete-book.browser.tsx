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
import { toast } from '../../ui/Toast'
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

const PROJECT_PATH = 'C:\\novels\\lighthouse'
const SESSION = Object.freeze({ projectId: 'lighthouse', leaseId: 'lease-1', projectPath: PROJECT_PATH })
const LIGHTHOUSE = {
  id: 'lighthouse', sessionLease: 'lease-1', name: '灯塔', path: PROJECT_PATH,
  novelConfig: { genre: '悬疑', totalChapters: 12, writingLanguage: 'zh-CN' },
} as unknown as ProjectData
const UPDATE_DISABLED = { status: 'disabled', currentVersion: '1.2.2', isReminderDeferred: false }

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let deleteProject: ReturnType<typeof vi.fn<(projectPath: string) => Promise<boolean>>>

function ipcReply(channel: string): unknown {
  if (channel === 'update:get-state') return UPDATE_DISABLED
  if (channel === 'project:overview-current') return { state: 'unavailable' }
  if (channel === 'writing-stats:read') return { today: '2026-12-18', recent: [] }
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

function seedWorkspace() {
  setActiveProjectSessionContext(SESSION)
  deleteProject = vi.fn(async () => true)
  useProjectStore.setState({
    currentProject: LIGHTHOUSE,
    recentProjects: [{ name: '灯塔', path: PROJECT_PATH, updatedAt: new Date().toISOString(), previewCapabilityId: 'cap-lighthouse' }],
    recentProjectsLoaded: true,
    legacyImportBusy: false,
    legacyImportNotice: '',
    openProject: vi.fn(async () => true),
    removeRecentProject: vi.fn(async () => true),
    deleteProject,
  } as never)
  useEditorStore.setState({
    tabs: [{ id: 'tab-config', name: '设定', type: 'config', projectKey: PROJECT_PATH } as never],
    activeTabId: 'tab-config',
  })
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: false, settingsSection: 'llm', exportOpen: false })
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
  await vi.waitFor(() => expect(q('.pk-m-rail')).not.toBeNull())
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
  vi.spyOn(toast, 'success').mockImplementation(() => undefined)
  vi.spyOn(toast, 'error').mockImplementation(() => undefined)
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

async function click(element: Element | null | undefined) {
  expect(element, '要点击的元素存在').toBeTruthy()
  await act(async () => { (element as HTMLElement).click() })
}

async function typeInto(element: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function dialog(): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')]
    .find(node => node.querySelector('h2')?.textContent === '删除《灯塔》？') ?? null
}

function confirmButton(scope: HTMLElement): HTMLButtonElement {
  return [...scope.querySelectorAll<HTMLButtonElement>('.pi-dialog-foot button')]
    .find(button => button.textContent === '删除作品')!
}

async function openDeleteDialog() {
  await click(q('.pk-m-topbar button[aria-label="作品菜单"]'))
  await vi.waitFor(() => expect(q('.pk-m-work-sheet')).not.toBeNull())
  await click(q('.pk-m-work-item[data-action="delete"]'))
  await vi.waitFor(() => expect(q('.pk-m-work-sheet')).toBeNull())
  await vi.waitFor(() => expect(dialog()).not.toBeNull())
  return { sheet: q('.pk-m-work-sheet'), confirm: dialog()! }
}

describe('D3-4o / LIB-04 移动作品菜单删除作品入口（390px）', () => {
  it('危险分组有「删除作品…」项；危险确认含目录删除/不可恢复说明且按钮 ≥44、红色危险态；取消不删除', async () => {
    seedWorkspace()
    await mountShell(390, 844)
    await click(q('.pk-m-topbar button[aria-label="作品菜单"]'))
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).not.toBeNull())
    const sheet = q<HTMLElement>('.pk-m-work-sheet')!
    const dangerGroup = sheet.querySelector<HTMLElement>('[data-group="danger"]')!
    const dangerItems = [...dangerGroup.querySelectorAll<HTMLButtonElement>('.pk-m-work-item')]
    expect(dangerItems.map(item => item.dataset.action)).toEqual(['clear', 'delete'])
    expect(dangerItems.map(item => item.querySelector('.pk-m-work-label')?.textContent)).toEqual(['清除生成内容…', '删除作品…'])
    const deleteRow = sheet.querySelector<HTMLButtonElement>('.pk-m-work-item[data-action="delete"]')!
    expect(deleteRow.dataset.tone).toBe('danger')
    expect(deleteRow.querySelector('.pk-m-work-summary')?.textContent).toBe('删除作品目录，不可恢复')
    expect(deleteRow.querySelector('.pk-m-work-ic svg')).not.toBeNull()
    expect(deleteRow.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(deleteRow.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)
    expect(sheet.scrollWidth).toBeLessThanOrEqual(sheet.clientWidth + 1)

    await click(deleteRow)
    await vi.waitFor(() => expect(q('.pk-m-work-sheet')).toBeNull())
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    const confirm = dialog()!
    const rect = confirm.getBoundingClientRect()
    expect(rect.left).toBeGreaterThanOrEqual(-0.5)
    expect(rect.right).toBeLessThanOrEqual(390.5)
    expect(rect.top).toBeGreaterThanOrEqual(-0.5)
    expect(rect.bottom).toBeLessThanOrEqual(844.5)
    expect(confirm.scrollWidth).toBeLessThanOrEqual(confirm.clientWidth + 1)
    expect(confirm.querySelector('h2')?.textContent).toBe('删除《灯塔》？')
    expect(confirm.textContent).toContain('作品文件夹会连同全部章节、设定、知识库和版本历史一起删除。')
    expect(confirm.textContent).toContain('删除后无法恢复')
    expect(confirm.textContent).toContain('输入作品名确认')
    expect(confirm.closest('.pk-m-sheet-scrim')).toBeNull()

    const submit = confirmButton(confirm)
    const cancel = [...confirm.querySelectorAll<HTMLButtonElement>('.pi-dialog-foot button')].find(button => button.textContent === '取消')!
    expect(submit.className).toContain('pi-btn--danger-solid')
    expect(submit.disabled).toBe(true)
    expect(submit.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(cancel.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)

    await click(cancel)
    await vi.waitFor(() => expect(dialog()).toBeNull())
    expect(deleteProject).not.toHaveBeenCalled()
    expect(useLayoutStore.getState().sidebarView).toBe('project')

    // 重新打开并输入作品名确认：调用 deleteProject(projectPath)，成功后回书房并刷新列表
    const reopened = await openDeleteDialog()
    const input = reopened.confirm.querySelector<HTMLInputElement>('input')!
    await typeInto(input, '灯')
    expect(confirmButton(reopened.confirm).disabled).toBe(true)
    await typeInto(input, '灯塔')
    await vi.waitFor(() => expect(confirmButton(reopened.confirm).disabled).toBe(false))
    const enabled = confirmButton(reopened.confirm)
    expect(enabled.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(enabled.className).toContain('pi-btn--danger-solid')
    await click(enabled)
    await vi.waitFor(() => expect(deleteProject).toHaveBeenCalledWith(PROJECT_PATH))
    await vi.waitFor(() => expect(useLayoutStore.getState().sidebarView).toBe('home'))
    await vi.waitFor(() => expect(q('.pk-ml')).not.toBeNull())
    expect(dialog()).toBeNull()
    expect(q('.pk-m-work-sheet')).toBeNull()
    expect(toast.success).toHaveBeenCalledWith('项目「灯塔」已删除')
  })

  it('deleteProject 返回失败时对话框关闭、留在工作区并给出可读错误提示；抛错同样提示且不崩', async () => {
    seedWorkspace()
    deleteProject.mockResolvedValue(false)
    useProjectStore.setState({ deleteProject } as never)
    await mountShell(390, 844)

    const { confirm } = await openDeleteDialog()
    await typeInto(confirm.querySelector<HTMLInputElement>('input')!, '灯塔')
    await vi.waitFor(() => expect(confirmButton(confirm).disabled).toBe(false))
    await click(confirmButton(confirm))
    await vi.waitFor(() => expect(deleteProject).toHaveBeenCalledWith(PROJECT_PATH))
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('删除作品失败，请查看提示后重试。'))
    expect(dialog()).toBeNull()
    expect(useLayoutStore.getState().sidebarView).toBe('project')
    expect(q('.pk-m-rail')).not.toBeNull()
    expect(q('.pk-ml')).toBeNull()

    vi.mocked(toast.error).mockClear()
    deleteProject.mockRejectedValueOnce(new Error('磁盘只读'))
    const second = await openDeleteDialog()
    await typeInto(second.confirm.querySelector<HTMLInputElement>('input')!, '灯塔')
    await vi.waitFor(() => expect(confirmButton(second.confirm).disabled).toBe(false))
    await click(confirmButton(second.confirm))
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(String(vi.mocked(toast.error).mock.calls[0]?.[0])).toMatch(/^删除作品失败：/)
    expect(dialog()).toBeNull()
    expect(q('.pk-m-rail')).not.toBeNull()
  })
})
