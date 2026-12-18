/* eslint-disable react-refresh/only-export-components -- 测试文件里的本地辅助组件不需要 Fast Refresh */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../stage.css'
import '../../../styles/mobile.css'
import '../../../styles/mobile-tools.css'
import type { ProjectData } from '../../../shared/ipc-channels'
import type { ImportRunPreparationResult, ImportRunSnapshot } from '../../../shared/import-run'
import type { AuthorManuscriptImportPreview } from '../../../shared/author-manuscript-import'
import type { RecoveryCandidate } from '../../../shared/recovery-candidate'
import type { WritingStatsSnapshot } from '../../../shared/writing-stats'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { useDailyGoalStore } from '../../../stores/daily-goal-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import { useThemeStore } from '../../../stores/theme-store'
import { useWorkflowStore, type WorkflowRun } from '../../../stores/workflow-store'
import { showKnowledgeRebuild, useKnowledgeRebuildStore } from '../../../stores/knowledge-rebuild-store'
import { showKnowledgeTidy, useKnowledgeTidyStore } from '../../../stores/knowledge-tidy-store'
import ExportDialog from '../../dialogs/ExportDialog'
import ImportNovelDialog from '../../dialogs/ImportNovelDialog'
import { toast } from '../../ui/Toast'
import DailyGoal from '../DailyGoal'
import StageKnowledge from '../knowledge/StageKnowledge'
import RunSheet from '../run/RunSheet'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [
  useDailyGoalStore, useEditorStore, useKnowledgeRebuildStore, useKnowledgeTidyStore, useLLMStore,
  useLocaleStore, useProjectStore, useStageStore, useThemeStore, useWorkflowStore,
].map(store => snapshot(store as StoreApi<unknown>))

const PROJECT_PATH = 'C:\\novels\\lighthouse'
const SESSION = Object.freeze({ projectId: 'lighthouse', leaseId: 'lease-1', projectPath: PROJECT_PATH })
const PROJECT = {
  id: 'lighthouse', sessionLease: 'lease-1', name: '灯塔', path: PROJECT_PATH,
  novelConfig: { genre: '悬疑', totalChapters: 12, wordsPerChapter: 3000, coreOutline: '雾钟提前一刻响起。', targetAudience: '成年读者', writingLanguage: 'zh-CN' },
} as unknown as ProjectData
const KB_TAB = `knowledge-base:${encodeURIComponent(PROJECT_PATH)}`
const LONG_FILE_NAME = '非常非常长的知识库资料文件名用于验证手机窄屏下自动换行与不溢出-with-a-very-long-english-segment-abcdefghijklmnopqrstuvwxyz.md'
const LONG_CHAPTER_TITLE = '第 3 章 一个非常非常长的章节标题用于验证手机宽度下预览列表的自动换行与不溢出 with a very long English suffix'

const KB_COPIES: Record<string, string> = {
  station: '北郊车站三号站台发生一起列车事故。\n\n'.repeat(8) + 'https://example.com/knowledge/very/long/url/segment/without/spaces/abcdefghijklmnopqrstuvwxyz',
  people: '林舟，二十九岁，铁路调度员。',
  ch2: '林舟在抽屉底下翻出一张旧照片。',
  ref: '参考小说原文节选。',
}
const KB_DOCUMENTS = [
  { id: 'station', fileName: LONG_FILE_NAME, importedAt: '', chunkCount: 3, filePath: 'knowledge-copy:station', role: 'author-material' },
  { id: 'people', fileName: '人物小传.txt', importedAt: '', chunkCount: 2, filePath: 'knowledge-copy:people', role: 'author-material' },
  { id: 'ch2', fileName: '第2章 母亲的旧照片.txt', importedAt: '', chunkCount: 4, filePath: 'knowledge-copy:ch2', role: 'finalized-chapter', finalizedChapter: 2 },
  { id: 'ref', fileName: '雾港参考.txt', importedAt: '', chunkCount: 1, filePath: 'knowledge-copy:ref', role: 'reference' },
]
const KB_STATUS_BASE = { embeddingConfigured: true, canRebuild: true, totalChunks: 10, vectorlessCount: 4, resumable: true, activeVectorDimension: 0 }

const RUN_TITLE_LONG = '第 3 章 · 一个非常非常长的章节标题用于验证运行卡片自动换行且不撑破手机窄屏'
function runFixture(id: string, status: WorkflowRun['status'], extra: Record<string, unknown> = {}): WorkflowRun {
  return {
    id, projectPath: PROJECT_PATH, projectSession: SESSION, status, title: `第 ${id} 章 · 写稿`, currentStepIndex: 0,
    uiLocale: 'zh-CN', writingLanguage: 'zh-CN', type: 'chapter_creation', createdAt: '2026-10-12T08:10:00.000Z',
    steps: [{
      id: `${id}-write`, name: { key: 'chapter.draft' }, description: '', status: status === 'completed' ? 'completed' : 'running', progress: 40, logs: [],
      result: '林岚沿着旧港的石阶往下走。雾从海面上一层一层爬上堤岸。'.repeat(3),
    }],
    ...extra,
  } as unknown as WorkflowRun
}
function recoveryCandidate(): RecoveryCandidate {
  return {
    candidateId: '候选甲', runId: '旧运行', stepId: '写稿', projectId: SESSION.projectId, chapterNumber: 3, chapterTitle: '雾钟',
    sourceHash: 'h', visibleText: '潮水退去，钟声早了一刻。'.repeat(12), contentHash: 'c', failureCode: 'timeout', failureReason: '超时',
    status: 'pending', replacesCandidateId: null, sourceCurrent: true, createdAt: '2026-10-12T07:00:00.000Z', resolvedAt: null,
  } as RecoveryCandidate
}

function statsSnapshot(): WritingStatsSnapshot {
  return {
    today: '2026-12-09',
    recent: Array.from({ length: 14 }, (_, index) => {
      const day = `2026-${index < 5 ? '11' : '12'}-${String(index < 5 ? 26 + index : index - 4).padStart(2, '0')}`
      const active = index === 13
      return { day, author: active ? 940 : 0, ai: active ? 300 : 0 }
    }),
  } as WritingStatsSnapshot
}

function importRun(overrides: Partial<ImportRunSnapshot> = {}): ImportRunSnapshot {
  return {
    id: 'resumable-long-run', purpose: 'reference', rootRunId: 'resumable-long-run', effectNamespace: 'import:reference:resumable-long-run',
    sourceDisplay: [{ displayName: '一个非常非常长的参考小说文件名用于验证手机窄屏下的换行与不溢出-with-very-long-english-name.txt', mediaType: 'text/plain', size: 120 }],
    locale: 'zh-CN', stage: 'knowledge', status: 'failed', completedBatches: {}, resumable: true, cancelRequested: false,
    totalChapters: 42, totalContentSize: 1200, manifestChapterCount: 42, manifestContentSize: 1200, manifestWordCount: 12000,
    completedChapters: 12, progressCompleted: 12, progressTotal: 42, createdAt: '2026-01-01', updatedAt: '2026-01-01',
    lastFailure: { code: 'NETWORK_ERROR' },
    ...overrides,
  }
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let kbStatus: Record<string, unknown>
let kbDocuments: typeof KB_DOCUMENTS
let kbStats: { documentCount: number; totalChunks: number; vectorDimension: number }
let kbSearchResults: Array<Record<string, unknown>>
let recoveryCandidates: RecoveryCandidate[]
let resumableRuns: ImportRunSnapshot[]
let selectNovelFilesResult: unknown
let authorPreviewResult: AuthorManuscriptImportPreview
let authorPreparationResult: ImportRunPreparationResult
let startWorkflowSpy: ReturnType<typeof vi.fn<(definition: unknown, stepByStep?: boolean) => Promise<string>>>
let onCloseSpy: ReturnType<typeof vi.fn<() => void>>
let cancelWorkflowSpy: ReturnType<typeof vi.fn<(runId?: string) => void>>
let pauseWorkflowSpy: ReturnType<typeof vi.fn<(runId: string) => void>>
let resumeWorkflowSpy: ReturnType<typeof vi.fn<(runId: string) => void>>

function defaultIpc(channel: string, args: unknown[]): unknown {
  switch (channel) {
    case 'config:get': return { dailyWordGoal: 2000 }
    case 'config:set': return { success: true }
    case 'writing-stats:read': return statsSnapshot()
    case 'usage-stats:mark-used': return null
    case 'kb:list-documents': return kbDocuments
    case 'kb:stats': return kbStats
    case 'kb:get-vector-rebuild-status': return kbStatus
    case 'kb:list-stale-documents': return ['station']
    case 'kb:read-document-copy': {
      const [docId] = args
      const content = KB_COPIES[String(docId)]
      return content ? { available: true, content, contentHash: `h-${String(docId)}`, edited: false, indexStatus: 'current' } : { available: false, indexStatus: 'unavailable' }
    }
    case 'kb:save-document-copy': {
      const [docId, content] = args
      return { success: true, copy: { available: true, content, contentHash: `h-${String(docId)}-saved`, edited: true, indexStatus: 'current' } }
    }
    case 'kb:search': return kbSearchResults
    case 'kb:backfill-vectors': return { success: true, processed: 4, failed: 0 }
    case 'kb:rebuild-stop': return { success: true }
    case 'kb:tidy-stop': return { success: true }
    case 'kb:fill-document-vectors': return { success: true }
    case 'dialog:select-knowledge-files': return []
    case 'db:recovery-candidate-list': return recoveryCandidates
    case 'generation:list-recovery': return { planning: [], editors: [], reviews: [], drafts: [], batches: [], partial: false }
    case 'db:get-llm-stats': return { totalCalls: 3, successfulCalls: 2, failedCalls: 1, knownUsageCalls: 3, totalTokens: 21400, totalPromptTokens: 15200, totalCompletionTokens: 6200 }
    case 'db:get-llm-history': return [{
      id: 1, modelName: '一个非常非常长的模型显示名称-DeepSeek-V4-Flash-Preview-With-Long-Suffix', purpose: 'chapter-draft',
      promptTokens: 8420, completionTokens: 1236, totalTokens: 9656, durationMs: 41000, success: true, createdAt: '2026-10-12T08:31:00.000Z',
    }]
    case 'db:import-run-list-resumable': return resumableRuns
    case 'dialog:select-novel-files': return selectNovelFilesResult
    case 'dialog:select-folder': return { grantId: 'folder-grant', displayName: '书稿文件夹' }
    case 'db:import-run-author-preview': return authorPreviewResult
    case 'db:import-run-prepare-inspection': return { success: true, preparation: authorPreparationResult }
    case 'db:import-run-list-chapters': {
      const after = Number(args[1])
      return [
        { number: 1, title: '潮声', contentFingerprint: '1'.repeat(64), contentSize: 1, content: '潮声' },
        { number: 2, title: '灯塔', contentFingerprint: '2'.repeat(64), contentSize: 1, content: '灯塔' },
      ].filter(chapter => chapter.number > after)
    }
    case 'db:project-core-get': return null
    case 'db:blueprint-get-all': return []
    case 'db:draft-list': return []
    case 'skills:list-user': return []
    case 'fs:check-exists': return false
    case 'dialog:select-export-directory': return null
    default: return { success: true }
  }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  for (const kind of ['success', 'error', 'warning', 'info'] as const) vi.spyOn(toast, kind).mockImplementation(() => {})
  kbStatus = { ...KB_STATUS_BASE }
  kbDocuments = [...KB_DOCUMENTS]
  kbStats = { documentCount: 4, totalChunks: 10, vectorDimension: 0 }
  kbSearchResults = [
    { text: '……最后一次被人看见，是在三号站台的候车长椅上，此后失踪。'.repeat(3), score: 0.5, fileName: '失踪者名单.md', role: 'finalized-chapter' },
    { text: '……北郊车站三号站台发生一起列车事故……', score: 0.5, fileName: LONG_FILE_NAME, role: 'author-material' },
  ]
  recoveryCandidates = []
  resumableRuns = []
  selectNovelFilesResult = null
  authorPreviewResult = {
    classification: 'ready', authorityFingerprint: 'c'.repeat(64), manifestFingerprint: 'd'.repeat(64),
    chapterCount: 2, targetStatus: 'finalized', nextChapterNumber: 3,
    chapters: [
      { number: 1, title: '潮声', wordCount: 16, disposition: 'new' },
      { number: 2, title: LONG_CHAPTER_TITLE, wordCount: 32, disposition: 'new' },
    ],
    newChapterNumbers: [1, 2], duplicateChapterNumbers: [], conflictChapterNumbers: [], authorityInvalid: false,
  }
  authorPreparationResult = {
    classification: 'new',
    run: importRun({
      id: 'prepared-author', purpose: 'author-manuscript', totalChapters: 2, totalContentSize: 2, manifestChapterCount: 2,
      manifestContentSize: 2, manifestWordCount: 2, completedChapters: 0, progressCompleted: 0, progressTotal: 2,
      sourceDisplay: [{ displayName: '我的原稿.txt', mediaType: 'text/plain', size: 50 }],
    }),
    newChapterNumbers: [1, 2], conflictChapterNumbers: [], duplicateChapterNumbers: [],
    inspection: {
      inspectionId: 'author-inspection-1', purpose: 'author-manuscript', sourceCount: 1, sourceDisplayNames: ['我的原稿.txt'],
      chapterCount: 2, totalWords: 2, totalBytes: 2, previewRemaining: 0,
      preview: [{ number: 1, title: '潮声', wordCount: 1, targetStatus: 'new' }, { number: 2, title: LONG_CHAPTER_TITLE, wordCount: 1, targetStatus: 'new' }],
    },
  }
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => defaultIpc(channel, args))
  startWorkflowSpy = vi.fn(async () => 'started-run')
  onCloseSpy = vi.fn()
  cancelWorkflowSpy = vi.fn()
  pauseWorkflowSpy = vi.fn()
  resumeWorkflowSpy = vi.fn()
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: {
      invoke,
      on: () => () => {},
      once: vi.fn(),
      send: vi.fn(),
      setZoomLevel: vi.fn(),
      setZoomFactor: vi.fn(),
      getZoomLevel: vi.fn(() => 0),
    },
  })
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  useThemeStore.setState({ theme: 'light', resolvedTheme: 'light' })
  useProjectStore.setState({ currentProject: PROJECT, recentProjects: [], recentProjectsLoaded: true, opening: false })
  useEditorStore.setState({
    tabs: [{ id: KB_TAB, name: '知识库', type: 'knowledge', projectKey: PROJECT_PATH }],
    activeTabId: KB_TAB,
  })
  useStageStore.setState({ sheet: null, focus: false, palette: null })
  useWorkflowStore.setState({
    activeRuns: [], history: [], waitingRuns: {}, globalLogs: [],
    startWorkflow: startWorkflowSpy as never,
    cancelWorkflow: cancelWorkflowSpy as never,
    pauseWorkflow: pauseWorkflowSpy as never,
    resumeWorkflow: resumeWorkflowSpy as never,
  })
  useLLMStore.setState({ loaded: true, models: [], defaultModelId: null, defaultEmbeddingModelId: null })
  useKnowledgeRebuildStore.setState({ byProject: new Map() })
  useKnowledgeTidyStore.setState({ byProject: new Map() })
  setActiveProjectSessionContext(SESSION)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  setActiveProjectSessionContext(null)
  Reflect.deleteProperty(window, 'aiNovelAPI')
  for (const restore of restores) restore()
  vi.restoreAllMocks()
  await page.viewport(1280, 800)
})

function createHost(width: number, height: number, mobile: boolean) {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  if (mobile) host.dataset.mobile = 'true'
  host.style.cssText = `width:${width}px;height:${height}px;display:flex;flex-direction:column;overflow:hidden;position:relative`
  document.body.append(host)
  root = createRoot(host)
}

const isVisible = (el: HTMLElement) => {
  const rect = el.getBoundingClientRect()
  const style = getComputedStyle(el)
  return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
}

function expectNoOverflow(el: HTMLElement | null, label: string) {
  expect(el, `${label} 存在`).not.toBeNull()
  expect(el!.scrollWidth, `${label} scrollWidth`).toBeLessThanOrEqual(el!.clientWidth + 1)
}

function expectFitsHorizontally(scope: HTMLElement, label: string) {
  const box = scope.getBoundingClientRect()
  const offenders: string[] = []
  for (const node of scope.querySelectorAll<HTMLElement>('*')) {
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed') continue
    const rect = node.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) continue
    if (rect.right > box.right + 1 || rect.left < box.left - 1) {
      const cls = typeof node.className === 'string' ? node.className : ''
      offenders.push(`${node.tagName.toLowerCase()}.${cls.slice(0, 60)}「${(node.textContent ?? '').trim().slice(0, 16)}」[${rect.left.toFixed(1)}, ${rect.right.toFixed(1)}] box=[${box.left.toFixed(1)}, ${box.right.toFixed(1)}]`)
    }
  }
  expect(offenders, `${label} 内元素横向越界`).toEqual([])
}

function expectTouchControls(scope: HTMLElement, label: string) {
  const controls = [...scope.querySelectorAll<HTMLElement>('button, select, input:not([type="checkbox"]):not([type="radio"]), textarea')].filter(isVisible)
  expect(controls.length, `${label} 有可操作控件`).toBeGreaterThan(0)
  const tooShort: string[] = []
  const clipped: string[] = []
  for (const control of controls) {
    const rect = control.getBoundingClientRect()
    const name = (control.getAttribute('aria-label') ?? control.textContent ?? control.getAttribute('placeholder') ?? control.tagName).trim().slice(0, 32)
    if (rect.height < 43.5) tooShort.push(`${control.tagName.toLowerCase()}「${name}」${rect.height.toFixed(1)}px`)
    if (control instanceof HTMLButtonElement && control.scrollWidth > control.clientWidth + 1) {
      clipped.push(`「${name}」${control.scrollWidth}>${control.clientWidth}`)
    }
  }
  expect(tooShort, `${label} 控件高度不足 44px`).toEqual([])
  expect(clipped, `${label} 按钮文字被截断`).toEqual([])
  const switches = [...scope.querySelectorAll<HTMLElement>('.pi-check')].filter(check => check.querySelector('.pi-switch') && isVisible(check))
  for (const sw of switches) {
    const rect = sw.getBoundingClientRect()
    expect(rect.height, `${label} 开关命中高度`).toBeGreaterThanOrEqual(43.5)
    expect(rect.width, `${label} 开关命中宽度`).toBeGreaterThanOrEqual(43.5)
  }
}

function buttonIn(scope: ParentNode, name: string | RegExp, label = false) {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => {
    const text = (button.textContent ?? '').trim()
    const aria = button.getAttribute('aria-label') ?? ''
    if (typeof name === 'string') return label ? aria === name : text === name || aria === name
    return name.test(label ? aria : text) || name.test(aria)
  })
}

async function typeInto(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!
  await act(async () => {
    setter.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function mountKnowledge(mobile: boolean) {
  await page.viewport(mobile ? 390 : 1280, mobile ? 844 : 800)
  createHost(mobile ? 390 : 1280, mobile ? 844 : 800, mobile)
  await act(async () => root!.render(
    <div className="stage-body" style={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative' }}>
      <div className="stage-content" style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 }}>
        <StageKnowledge tabId={KB_TAB} />
      </div>
    </div>,
  ))
  await vi.waitFor(() => expect(host!.querySelector('.stage-kb-doc')).not.toBeNull())
}

// ============================================================
// 1. 知识库
// ============================================================
describe('知识库移动化', () => {
  it('390px：资料/查找/索引与统计三分区单列，导入、保存、重建/继续/停止可达，无横向溢出且按钮 ≥44px', async () => {
    await mountKnowledge(true)
    const frame = host!.querySelector<HTMLElement>('.stage-kb-frame')!
    expect(frame.querySelector('.pk-kb-stack')).not.toBeNull()
    const tabs = () => [...frame.querySelectorAll<HTMLButtonElement>('.pk-kb-tabs .pi-seg-item')]
    expect(tabs().map(tab => tab.textContent)).toEqual(['资料', '查找', '索引与统计'])
    expect(tabs().every(tab => tab.getBoundingClientRect().height >= 43.5)).toBe(true)

    // 资料列表：长文件名换行、导入按钮可达
    const longDoc = [...frame.querySelectorAll<HTMLButtonElement>('.stage-kb-doc')].find(button => button.textContent?.includes('非常非常长'))!
    expect(longDoc).toBeTruthy()
    expect(longDoc.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(longDoc.scrollWidth).toBeLessThanOrEqual(longDoc.clientWidth + 1)
    expectFitsHorizontally(frame, '知识库-资料')
    expectNoOverflow(frame, '知识库-资料 frame')
    expectTouchControls(frame, '知识库-资料')

    const importButton = buttonIn(frame, /导入创作资料/)!
    expect(importButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => importButton.click())
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel]) => channel === 'dialog:select-knowledge-files')).toBe(true))

    // 打开文档：阅读/编辑页（全屏次页 + 返回资料）
    await act(async () => longDoc.click())
    await vi.waitFor(() => expect(frame.querySelector('.stage-kb-reader .stage-kb-editor')).not.toBeNull())
    const reader = frame.querySelector<HTMLElement>('.stage-kb-reader')!
    expect(buttonIn(frame, '返回资料')).toBeTruthy()
    expect(reader.querySelector('.stage-kb-title') ?? null).toBeNull()
    expect(reader.querySelector('.stage-kb-doc-title')!.textContent).toContain('非常非常长')
    expectFitsHorizontally(frame, '知识库-文档页')
    expectTouchControls(frame, '知识库-文档页')
    const textarea = reader.querySelector<HTMLTextAreaElement>('textarea.stage-kb-editor')!
    await typeInto(textarea, '新的副本内容，包含一个超长链接 https://example.com/very/long/path/without/any/spaces/abcdefghijklmnopqrstuvwxyz')
    const saveButton = buttonIn(reader, '保存副本')!
    expect(saveButton.disabled).toBe(false)
    expect(saveButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => saveButton.click())
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel]) => channel === 'kb:save-document-copy')).toBe(true))
    const saveCall = invoke.mock.calls.find(([channel]) => channel === 'kb:save-document-copy')!
    expect(saveCall[1]).toBe('station')
    expect(saveCall[2]).toContain('新的副本内容')

    await act(async () => buttonIn(frame, '返回资料')!.click())
    await vi.waitFor(() => expect(frame.querySelector('.pk-kb-tabs')).not.toBeNull())

    // 查找分区
    await act(async () => tabs().find(tab => tab.textContent === '查找')!.click())
    await vi.waitFor(() => expect(frame.querySelector('.stage-kb-search')).not.toBeNull())
    const search = frame.querySelector<HTMLElement>('.stage-kb-search')!
    const input = search.querySelector<HTMLInputElement>('.stage-kb-search-input')!
    await typeInto(input, '车站')
    await act(async () => buttonIn(search, '查找')!.click())
    await vi.waitFor(() => expect(search.querySelectorAll('.stage-kb-result').length).toBe(2))
    expect(search.querySelector('.stage-kb-result mark')).not.toBeNull()
    expect(search.querySelector<HTMLElement>('.stage-kb-topk')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expectFitsHorizontally(frame, '知识库-查找')
    expectTouchControls(frame, '知识库-查找')

    // 索引与统计：统计 + 继续重建 / 进度 / 停止
    await act(async () => tabs().find(tab => tab.textContent === '索引与统计')!.click())
    await vi.waitFor(() => expect(frame.querySelector('.pk-kb-index')).not.toBeNull())
    const index = frame.querySelector<HTMLElement>('.pk-kb-index')!
    const stats = index.querySelector<HTMLElement>('.pk-kb-stats')!
    expect(stats.textContent).toContain('文档')
    expect(stats.textContent).toContain('4')
    expect(stats.textContent).toContain('10')
    expect(stats.textContent).toContain('未建索引')
    await vi.waitFor(() => expect(buttonIn(index, '继续重建')).toBeTruthy())
    const continueButton = buttonIn(index, '继续重建')!
    expect(continueButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => continueButton.click())
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel]) => channel === 'kb:backfill-vectors')).toBe(true))

    const progress = { projectPath: PROJECT_PATH, done: 5, total: 10, waiting: false, remainingMs: 60_000 }
    kbStatus = { ...KB_STATUS_BASE, rebuilding: progress }
    await act(async () => showKnowledgeRebuild(progress))
    await vi.waitFor(() => expect(index.querySelector('.stage-set-rows')?.textContent).toContain('正在重建检索'))
    const stopButton = buttonIn(index, '停止')!
    expect(stopButton).toBeTruthy()
    expect(stopButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => stopButton.click())
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel, arg]) => channel === 'kb:rebuild-stop' && arg === PROJECT_PATH)).toBe(true))
    expectFitsHorizontally(index, '知识库-索引与统计')
    expectTouchControls(frame, '知识库-索引与统计')
    expectNoOverflow(frame, '知识库-索引与统计 frame')
  })

  it('1280px 桌面知识库零回归：不写 data-mobile、无移动节点，保留三栏桌面网格', async () => {
    await mountKnowledge(false)
    const frame = host!.querySelector<HTMLElement>('.stage-kb-frame')!
    expect(host!.hasAttribute('data-mobile')).toBe(false)
    expect(frame.querySelector('.pk-kb-stack, .pk-kb-tabs, .pk-kb-pane, .pk-kb-index, .pk-kb-stats')).toBeNull()
    const kb = frame.querySelector<HTMLElement>('.stage-kb')!
    const style = getComputedStyle(kb)
    expect(style.display).toBe('grid')
    expect(style.gridTemplateColumns.split(' ').length).toBe(3)
    expect(frame.querySelectorAll(':scope > .stage-kb > .stage-kb-col').length).toBe(3)
    expect(frame.querySelector('.stage-kb-docs')!.textContent).toContain('导入创作资料')
    expect(frame.querySelector('.stage-kb-search')!.textContent).toContain('在资料里查找')
  })
})

// ============================================================
// 2. 运行侧页（RunSheet）
// ============================================================
function RunSheetHarness() {
  const sheet = useStageStore(s => s.sheet)
  return sheet?.kind === 'run' ? <RunSheet sheet={sheet} /> : null
}

async function mountRunSheet(mobile: boolean, tab: 'active' | 'history' | 'diagnostics' = 'active') {
  await page.viewport(mobile ? 390 : 1280, mobile ? 844 : 800)
  useStageStore.setState({ sheet: { kind: 'run', tab } })
  createHost(mobile ? 390 : 1280, mobile ? 844 : 800, mobile)
  const slotStyle = mobile
    ? { position: 'absolute' as const, inset: 0, display: 'flex' }
    : { width: '380px', flex: 'none', display: 'flex', minHeight: 0 }
  await act(async () => root!.render(
    <div className="stage-body" style={{ position: 'relative', display: 'flex', flex: 1, minHeight: 0, width: '100%' }}>
      <div className="stage-sheet-slot" style={slotStyle}>
        <RunSheetHarness />
      </div>
    </div>,
  ))
  await vi.waitFor(() => expect(host!.querySelector('.pi-sheet')).not.toBeNull())
}

function prepareRunFixture() {
  const chapterRun = runFixture('run-live', 'running', { title: RUN_TITLE_LONG })
  const batchRunning = runFixture('batch-running', 'running', {
    type: 'batch_generate', title: '批量创作 · 第 13–15 章', currentStepIndex: 0,
    steps: [{ id: 'b1', name: { key: 'chapter.draft' }, description: '', status: 'running', progress: 10, logs: [] }],
  })
  const batchPaused = runFixture('batch-paused', 'paused', {
    type: 'batch_generate', title: '批量创作 · 第 16–18 章', currentStepIndex: 0,
    steps: [{ id: 'b2', name: { key: 'chapter.draft' }, description: '', status: 'pending', progress: 0, logs: [] }],
  })
  const historyRun = runFixture('hist-1', 'completed', {
    title: '第 12 章 · 一个非常非常长的历史章节标题用于验证运行历史在手机窄屏下的换行显示 with long English suffix',
    createdAt: '2026-10-11T08:10:00.000Z', completedAt: '2026-10-11T08:12:00.000Z',
    steps: [{ id: 'h1', name: { key: 'chapter.draft' }, description: '', status: 'completed', logs: [], result: '历史输出内容。' }],
  })
  useWorkflowStore.setState({
    activeRuns: [chapterRun, batchRunning, batchPaused],
    history: [historyRun],
    waitingRuns: {},
    globalLogs: [
      { time: '08:10:00', level: 'info', message: '开始生成章节' },
      { time: '08:10:05', level: 'error', message: '一个非常非常长的日志消息用于验证手机窄屏下的自动换行与不溢出 https://example.com/log/very/long/url/segment/without/spaces/abcdefghijklmnopqrstuvwxyz' },
    ],
  })
  recoveryCandidates = [recoveryCandidate()]
}

describe('运行侧页移动化', () => {
  it('390px 进行中：实时输出/取消/暂停/继续/恢复卡/知识库重建卡单列可读且按钮 ≥44px', async () => {
    prepareRunFixture()
    const tidy = { projectPath: PROJECT_PATH, step: 2, total: 4, stopping: false }
    const rebuild = { projectPath: PROJECT_PATH, done: 2, total: 5, waiting: false, remainingMs: 60_000 }
    showKnowledgeTidy(tidy)
    showKnowledgeRebuild(rebuild)
    await mountRunSheet(true, 'active')

    const sheet = host!.querySelector<HTMLElement>('.pi-sheet')!
    expect(sheet.classList.contains('pk-m-run-sheet')).toBe(true)
    const body = sheet.querySelector<HTMLElement>('.pi-sheet-body')!
    await vi.waitFor(() => expect(sheet.querySelectorAll('.run-card').length).toBeGreaterThanOrEqual(5))
    expect(sheet.querySelector('.pi-sheet-title')!.textContent).toBe('运行')
    expect(sheet.querySelectorAll('.pi-sheet-tab')).toHaveLength(3)
    expect([...sheet.querySelectorAll<HTMLElement>('.pi-sheet-tab')].every(tab => tab.getBoundingClientRect().height >= 43.5)).toBe(true)

    // 实时输出在当前运行步骤中展开
    expect(sheet.querySelector('.run-output')!.textContent).toContain('林岚沿着旧港的石阶往下走')
    expect(sheet.querySelector('.run-output-frame')!.textContent).toContain('实时输出')
    // 卡片：运行中的超长标题换行
    const liveCard = [...sheet.querySelectorAll<HTMLElement>('.run-card')].find(card => card.textContent?.includes('第 3 章 · 一个非常'))
    expect(liveCard).toBeTruthy()
    expect(liveCard!.querySelector<HTMLElement>('.run-card-title')!.scrollWidth).toBeLessThanOrEqual(liveCard!.querySelector<HTMLElement>('.run-card-title')!.clientWidth + 1)

    // 取消 / 暂停 / 继续动作可达
    const cancelLive = [...sheet.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label')?.startsWith('取消「第 3 章'))!
    expect(cancelLive).toBeTruthy()
    await act(async () => cancelLive.click())
    expect(cancelWorkflowSpy).toHaveBeenCalledWith('run-live')

    const pause = buttonIn(sheet, '暂停批量创作', true)!
    expect(pause.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(pause.getBoundingClientRect().width).toBeGreaterThanOrEqual(44)
    await act(async () => pause.click())
    expect(pauseWorkflowSpy).toHaveBeenCalledWith('batch-running')

    const resume = buttonIn(sheet, '继续批量创作', true)!
    expect(resume.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => resume.click())
    expect(resumeWorkflowSpy).toHaveBeenCalledWith('batch-paused')

    // 知识库整理 / 重建卡：停止按钮可达
    const tidyStop = buttonIn(sheet, '停止整理知识库', true)!
    expect(tidyStop.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => tidyStop.click())
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel]) => channel === 'kb:tidy-stop')).toBe(true))
    const rebuildStop = buttonIn(sheet, '停止重建检索', true)!
    expect(rebuildStop.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => rebuildStop.click())
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel]) => channel === 'kb:rebuild-stop')).toBe(true))

    // 恢复候选卡：复制 / 放弃… + 内联确认
    const recovery = sheet.querySelector<HTMLElement>('.run-recovery')!
    expect(recovery).toBeTruthy()
    expect(recovery.textContent).toContain('可恢复')
    const discard = buttonIn(recovery, '放弃…')!
    expect(discard.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => discard.click())
    const inlineConfirm = recovery.querySelector<HTMLElement>('.pi-inline-confirm')!
    expect(inlineConfirm).toBeTruthy()
    const keep = buttonIn(inlineConfirm, '保留')!
    expect(keep.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => keep.click())

    expectFitsHorizontally(sheet, '运行侧页-进行中')
    expectTouchControls(sheet, '运行侧页-进行中')
    expectNoOverflow(body, '运行侧页 body')
  })

  it('390px 历史与诊断：历史行展开、日志清空确认、调用记录卡片化与复制按钮', async () => {
    prepareRunFixture()
    useWorkflowStore.setState({ activeRuns: [], history: useWorkflowStore.getState().history })
    await mountRunSheet(true, 'history')
    const sheet = host!.querySelector<HTMLElement>('.pi-sheet')!
    expect(sheet.classList.contains('pk-m-run-sheet')).toBe(true)
    await vi.waitFor(() => expect(sheet.querySelector('.run-history')).not.toBeNull())
    const row = sheet.querySelector<HTMLButtonElement>('.run-history-row')!
    expect(row.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(row.querySelector<HTMLElement>('.run-history-title')!.scrollWidth).toBeLessThanOrEqual(row.querySelector<HTMLElement>('.run-history-title')!.clientWidth + 1)
    await act(async () => row.click())
    await vi.waitFor(() => expect(sheet.querySelector('.run-history-detail')).not.toBeNull())
    expectFitsHorizontally(sheet, '运行侧页-历史')
    expectTouchControls(sheet, '运行侧页-历史')

    // 切到诊断
    const diagTab = [...sheet.querySelectorAll<HTMLButtonElement>('.pi-sheet-tab')].find(tab => tab.textContent === '诊断')!
    await act(async () => diagTab.click())
    await vi.waitFor(() => expect(sheet.querySelector('.run-diagnostics')).not.toBeNull())
    await vi.waitFor(() => expect(sheet.querySelector('.run-call-card')).not.toBeNull())
    expect(sheet.querySelector('.run-table')).toBeNull()
    expect(sheet.querySelector('.run-table-frame')).toBeNull()
    const card = sheet.querySelector<HTMLElement>('.run-call-card')!
    expect(card.textContent).toContain('写正文')
    expect(card.textContent).toContain('8,420')
    expect(card.textContent).toContain('成功')
    const copyButton = buttonIn(card, '复制安全诊断', true)!
    expect(copyButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)

    // 清空日志内联确认
    const clearButton = buttonIn(sheet, /清空日志…/)!
    expect(clearButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => clearButton.click())
    const inlineConfirm = sheet.querySelector<HTMLElement>('.run-diagnostics .pi-inline-confirm')!
    expect(inlineConfirm).toBeTruthy()
    const clearConfirm = buttonIn(inlineConfirm, '清空')!
    expect(clearConfirm.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => clearConfirm.click())
    await vi.waitFor(() => expect(useWorkflowStore.getState().globalLogs).toEqual([]))
    expect(sheet.textContent).toContain('还没有日志。')

    expectFitsHorizontally(sheet, '运行侧页-诊断')
    expectTouchControls(sheet, '运行侧页-诊断')
    expectNoOverflow(sheet.querySelector<HTMLElement>('.pi-sheet-body'), '运行侧页-诊断 body')
  })

  it('1280px 桌面运行侧页零回归：无 pk-m-run-sheet，诊断仍为桌面 8 列表格', async () => {
    prepareRunFixture()
    await mountRunSheet(false, 'diagnostics')
    const sheet = host!.querySelector<HTMLElement>('.pi-sheet')!
    expect(host!.hasAttribute('data-mobile')).toBe(false)
    expect(sheet.classList.contains('pk-m-run-sheet')).toBe(false)
    await vi.waitFor(() => expect(sheet.querySelector('.run-table')).not.toBeNull())
    expect(sheet.querySelector('.run-call-list')).toBeNull()
    expect(sheet.querySelectorAll('.run-table thead th').length).toBe(8)
    expect(sheet.querySelector('.run-table-frame')).not.toBeNull()
  })
})

// ============================================================
// 3. 导入拆书向导（ImportNovelDialog）
// ============================================================
async function mountImportDialog(mobile: boolean, width = mobile ? 390 : 1280, height = mobile ? 844 : 800) {
  await page.viewport(width, height)
  createHost(width, height, mobile)
  await act(async () => root!.render(<ImportNovelDialog open onClose={onCloseSpy} />))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  return document.querySelector<HTMLElement>('[role="dialog"]')!
}

function referencePreparation(): ImportRunPreparationResult {
  return {
    classification: 'new',
    run: importRun({ id: 'fresh-reference', status: 'ready' }),
    newChapterNumbers: [1, 2, 3], conflictChapterNumbers: [], duplicateChapterNumbers: [],
    inspection: {
      inspectionId: 'inspection-ref-1', purpose: 'reference', sourceCount: 3, sourceDisplayNames: ['雾港.txt', '潮汐.txt', '灯塔.md'],
      chapterCount: 23, totalWords: 80_000, totalBytes: 90_000, previewRemaining: 20,
      preview: [
        { number: 1, title: '潮声', wordCount: 3000, targetStatus: 'new' },
        { number: 2, title: LONG_CHAPTER_TITLE, wordCount: 2800, targetStatus: 'duplicate' },
        { number: 3, title: '灯塔', wordCount: 3200, targetStatus: 'conflict' },
      ],
    },
  }
}

function authorSelectResult() {
  return {
    success: true,
    inspection: {
      inspectionId: 'author-inspection-1', purpose: 'author-manuscript',
      sourceCount: 1, sourceDisplayNames: ['我的原稿.txt'],
      chapterCount: 2, totalWords: 48, totalBytes: 48, previewRemaining: 0,
      preview: [{ number: 1, title: '潮声', wordCount: 16 }, { number: 2, title: LONG_CHAPTER_TITLE, wordCount: 32 }],
    },
  }
}

describe('导入拆书向导移动化', () => {
  it('390px：全屏单列、用途/目标/可续导入/预览/底部按钮可达且无横向溢出', async () => {
    resumableRuns = [importRun(), importRun({ id: 'resumable-ref-2', completedChapters: 3, progressCompleted: 3, totalChapters: 10, progressTotal: 10 })]
    selectNovelFilesResult = { success: true, preparation: referencePreparation() }
    const dialog = await mountImportDialog(true)
    expect(dialog.classList.contains('pk-import-dialog')).toBe(true)
    const rect = dialog.getBoundingClientRect()
    expect(Math.round(rect.left)).toBe(0)
    expect(Math.round(rect.top)).toBe(0)
    expect(Math.round(rect.width)).toBe(390)
    expect(Math.round(rect.height)).toBe(844)
    expect(getComputedStyle(dialog).borderRadius).toBe('0px')
    expect(dialog.textContent).toContain('小说拆解与仿写')

    // 用途、目标按钮纵向单列且 ≥48px
    const purposeReference = dialog.querySelector<HTMLButtonElement>('[data-testid="import-purpose-reference"]')!
    const purposeAuthor = dialog.querySelector<HTMLButtonElement>('[data-testid="import-purpose-author"]')!
    const targetNew = dialog.querySelector<HTMLButtonElement>('[data-testid="import-target-new"]')!
    const targetCurrent = dialog.querySelector<HTMLButtonElement>('[data-testid="import-target-current"]')!
    for (const button of [purposeReference, purposeAuthor, targetNew, targetCurrent]) {
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(47.5)
    }
    expect(Math.abs(purposeReference.getBoundingClientRect().left - purposeAuthor.getBoundingClientRect().left)).toBeLessThan(1)
    expect(purposeAuthor.getBoundingClientRect().top).toBeGreaterThanOrEqual(purposeReference.getBoundingClientRect().bottom - 1)

    // 新项目字段可操作（名称/保存位置）
    const nameInput = dialog.querySelector<HTMLInputElement>('input[placeholder="拆解后创建的新项目名称"]')!
    expect(nameInput.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    const saveInput = dialog.querySelector<HTMLInputElement>('input[placeholder="选择项目保存目录"]')!
    expect(saveInput.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    const chooseFolder = [...saveInput.parentElement!.querySelectorAll<HTMLButtonElement>('button')][0]!
    await act(async () => chooseFolder.click())
    await vi.waitFor(() => expect(saveInput.value).toBe('书稿文件夹'))

    // 切到当前项目：显示可续导入卡（长文件名换行）与继续/重新开始
    await act(async () => targetCurrent.click())
    await vi.waitFor(() => expect(dialog.querySelector('[data-testid="import-resumable-run"]')).not.toBeNull())
    const resumable = dialog.querySelector<HTMLElement>('[data-testid="import-resumable-run"]')!
    expect(resumable.textContent).toContain('可继续的导入')
    expect(resumable.textContent).toContain('一个非常非常长的参考小说文件名')
    expect(resumable.querySelector<HTMLElement>('.truncate')!.textContent).toContain('非常非常长')
    expect(resumable.querySelector<HTMLElement>('.truncate')!.scrollWidth).toBeLessThanOrEqual(resumable.querySelector<HTMLElement>('.truncate')!.clientWidth + 1)
    const continueButton = buttonIn(resumable, '继续导入')!
    const restartButton = buttonIn(resumable, '重新开始')!
    expect(continueButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(restartButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)

    // 选择参考小说文件 -> 预览 + 剩余提示 + 主按钮可达
    const chooseFiles = dialog.querySelector<HTMLButtonElement>('[data-testid="import-source-choose"]')!
    expect(chooseFiles.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => chooseFiles.click())
    await vi.waitFor(() => expect(dialog.textContent).toContain('共 23 章'))
    const preview = dialog.querySelector<HTMLElement>('.pk-import-preview')!
    expect(preview.querySelectorAll('.pk-import-preview-row')).toHaveLength(3)
    expect(preview.textContent).toContain('剩余 20 章')
    const longRow = [...preview.querySelectorAll<HTMLElement>('.pk-import-preview-row')].find(row => row.textContent?.includes('一个非常非常长'))!
    expect(longRow.querySelector<HTMLElement>('.pk-import-preview-name')!.scrollWidth).toBeLessThanOrEqual(longRow.querySelector<HTMLElement>('.pk-import-preview-name')!.clientWidth + 1)
    expect(dialog.querySelector('[data-testid="author-import-workload"]')).toBeNull()
    const primary = [...dialog.querySelectorAll<HTMLButtonElement>('.pi-dialog-foot .pi-btn--primary')][0]!
    expect(primary.textContent).toContain('导入当前项目（23 章）')
    expect(primary.disabled).toBe(false)
    expect(primary.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)

    // 顶部关闭 + 底部按钮都在视口内可见
    expect(buttonIn(dialog, '关闭', true)!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    const footRect = dialog.querySelector<HTMLElement>('.pk-import-foot')!.getBoundingClientRect()
    expect(footRect.bottom).toBeLessThanOrEqual(845)
    expect(footRect.top).toBeGreaterThanOrEqual(0)

    // 全屏对话框无横向溢出，控件 ≥44px
    expectNoOverflow(dialog.querySelector<HTMLElement>('.pk-import-body'), '导入向导 body')
    expectFitsHorizontally(dialog, '导入向导')
    expectTouchControls(dialog, '导入向导')

    // 点击主按钮启动导入并关闭
    await act(async () => primary.click())
    await vi.waitFor(() => expect(startWorkflowSpy).toHaveBeenCalledTimes(1))
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
  })

  it('390px 我的原稿：用途说明、反推开关、确认摘要、AI 工作量与预览均单列可达', async () => {
    selectNovelFilesResult = authorSelectResult()
    const dialog = await mountImportDialog(true)
    await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="import-purpose-author"]')!.click())
    await vi.waitFor(() => expect(dialog.querySelector('.pk-import-title')!.textContent).toContain('导入作者原稿'))
    expect(dialog.querySelector('[data-testid="import-purpose-explanation"]')!.textContent).toContain('不可变权威定稿')
    const check = dialog.querySelector<HTMLElement>('[data-testid="author-inference-option"] .pi-check')!
    expect(check.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(dialog.querySelector<HTMLElement>('[data-testid="import-current-project-name"]')?.textContent).toContain('灯塔')

    await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="import-source-choose"]')!.click())
    await vi.waitFor(() => expect(dialog.querySelector('[data-testid="author-import-confirmation-summary"]')).not.toBeNull())
    await vi.waitFor(() => expect(dialog.textContent).toContain('确认后将新增 2 章权威定稿'))
    const summary = dialog.querySelector<HTMLElement>('[data-testid="author-import-confirmation-summary"]')!
    expect(summary.textContent).toContain('确认前不会写入项目')
    const workload = dialog.querySelector<HTMLElement>('[data-testid="author-import-workload"]')!
    expect(workload).toBeTruthy()
    expect(workload.textContent).toContain('AI 工作量')
    expect(workload.textContent).toContain('4 次 AI 请求')
    const primary = [...dialog.querySelectorAll<HTMLButtonElement>('.pi-dialog-foot .pi-btn--primary')][0]!
    expect(primary.textContent).toContain('确认导入（2 章）')
    expect(primary.disabled).toBe(false)
    expectFitsHorizontally(dialog, '导入向导-我的原稿')
    expectTouchControls(dialog, '导入向导-我的原稿')
    expectNoOverflow(dialog.querySelector<HTMLElement>('.pk-import-body'), '导入向导-我的原稿 body')

    // 点击确认导入（prepare -> launchRun）
    await act(async () => primary.click())
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel]) => channel === 'db:import-run-prepare-inspection')).toBe(true))
    await vi.waitFor(() => expect(onCloseSpy).toHaveBeenCalledTimes(1))
  })

  it('1280px 桌面导入向导零回归：不加 pk-import-dialog，仍为居中对话框与双列选项', async () => {
    const dialog = await mountImportDialog(false)
    expect(dialog.classList.contains('pk-import-dialog')).toBe(false)
    expect(host!.hasAttribute('data-mobile')).toBe(false)
    const style = getComputedStyle(dialog)
    expect(style.borderRadius).not.toBe('0px')
    expect(dialog.getBoundingClientRect().width).toBeLessThanOrEqual(560.5)
    expect(dialog.getBoundingClientRect().height).toBeLessThan(800)
    const purposeReference = dialog.querySelector<HTMLElement>('[data-testid="import-purpose-reference"]')!
    const purposeAuthor = dialog.querySelector<HTMLElement>('[data-testid="import-purpose-author"]')!
    expect(Math.abs(purposeReference.getBoundingClientRect().top - purposeAuthor.getBoundingClientRect().top)).toBeLessThan(1)
    expect(purposeReference.getBoundingClientRect().left).toBeLessThan(purposeAuthor.getBoundingClientRect().left)
  })
})

// ============================================================
// 4. 导出弹层（ExportDialog，移动全屏）
// ============================================================
describe('导出弹层移动化', () => {
  it('390px 全屏可操作，格式卡与底部导出按钮 ≥44px；1280px 桌面保持原居中弹层', async () => {
    await page.viewport(390, 844)
    createHost(390, 844, true)
    await act(async () => root!.render(<ExportDialog isOpen onClose={onCloseSpy} />))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.classList.contains('pk-export-dialog')).toBe(true)
    const rect = dialog.getBoundingClientRect()
    expect(Math.round(rect.width)).toBe(390)
    expect(Math.round(rect.height)).toBe(844)
    const options = [...dialog.querySelectorAll<HTMLElement>('.pk-export-option')]
    expect(options).toHaveLength(3)
    for (const option of options) expect(option.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    const outline = dialog.querySelector<HTMLElement>('.pk-export-outline')!
    expect(outline.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    const exportButton = dialog.querySelector<HTMLButtonElement>('.pk-export-foot .pi-btn--primary')!
    expect(exportButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(exportButton.getBoundingClientRect().width).toBeGreaterThan(330)
    expectFitsHorizontally(dialog, '导出弹层')
    expectTouchControls(dialog, '导出弹层')
    await act(async () => exportButton.click())
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel]) => channel === 'dialog:select-export-directory')).toBe(true))

    await act(async () => root!.unmount())
    root = undefined
    host?.remove()
    host = undefined
    await page.viewport(1280, 800)
    createHost(1280, 800, false)
    await act(async () => root!.render(<ExportDialog isOpen onClose={onCloseSpy} />))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
    const desktop = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(desktop.classList.contains('pk-export-dialog')).toBe(false)
    expect(desktop.getBoundingClientRect().width).toBeLessThanOrEqual(480.5)
    expect(desktop.getBoundingClientRect().height).toBeLessThan(800)
  })
})

// ============================================================
// 5. 每日写作 / 写作统计（DailyGoal 弹层）
// ============================================================
describe('写作统计与每日目标（DailyGoal 弹层）移动化', () => {
  it('390px：弹层不溢出、目标输入 ≥44px 可保存，近 14 天记录可读', async () => {
    await page.viewport(390, 844)
    createHost(390, 844, true)
    await act(async () => {
      void useDailyGoalStore.getState().init()
      root!.render(<div style={{ padding: 16 }}><DailyGoal /></div>)
    })
    const trigger = host!.querySelector<HTMLButtonElement>('.stage-goal')!
    await vi.waitFor(() => expect(trigger.textContent).toContain('1,240'))
    await act(async () => trigger.click())
    await vi.waitFor(() => expect(document.querySelector('.stage-goal-setting')).not.toBeNull())
    const popover = document.querySelector<HTMLElement>('.pi-popover')!
    const rect = popover.getBoundingClientRect()
    expect(rect.left).toBeGreaterThanOrEqual(0)
    expect(rect.right).toBeLessThanOrEqual(390.5)
    expect(popover.querySelectorAll('.stage-goal-row')).toHaveLength(14)
    const input = popover.querySelector<HTMLInputElement>('.stage-goal-setting input[type="number"]')!
    expect(input.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expectFitsHorizontally(popover, '每日写作弹层')
    await typeInto(input, '3000')
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await vi.waitFor(() => expect(invoke.mock.calls.some(([channel, payload]) => channel === 'config:set' && (payload as { dailyWordGoal?: number })?.dailyWordGoal === 3000)).toBe(true))
  })
})
