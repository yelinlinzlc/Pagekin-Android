import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../stage.css'
import '../../../../styles/mobile.css'
import type { AuthoritativeChapterSequence } from '../../../../shared/chapter-sequence'
import type { ContinuityNode } from '../../../../shared/character-continuity'
import { continuityCheckChapter, continuityFindingKey } from '../../../../shared/blueprint-continuity-check'
import type { ConsistencyExemption } from '../../../../shared/consistency-preflight'
import type { ModelProfile, ProjectData } from '../../../../shared/ipc-channels'
import type { NarrativeThreadView } from '../../../../shared/narrative-thread'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import type { ChapterBlueprint } from '../../../../services/workflows/directory-workflow'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import StageBlueprint from '../StageBlueprint'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useDraftStore, useEditorStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const PROJECT_PATH = 'C:\\novels\\stage-blueprint'
const SESSION = { projectId: 'stage-blueprint', leaseId: 'stage-blueprint-lease', projectPath: PROJECT_PATH }
const HANDLE = { projectId: 'stage-blueprint', epoch: 'epoch', rootActionId: 'root', runId: 'run' }

const GENERATION_MODEL = {
  id: 'flash', name: 'DeepSeek V4 Flash', provider: 'deepseek', protocol: 'openai', modelName: 'deepseek-v4-flash',
  apiKey: 'k', baseUrl: 'https://api.deepseek.com', temperature: 0.7, maxTokens: 4096, purposes: ['generation'],
} as ModelProfile

const BROKEN_NODE: ContinuityNode = {
  eventId: 'relation:add:line', subjectId: 'a', subjectName: '林岚', targetId: 'b', targetName: '守塔人', relationshipId: 'line', aspect: 'relation',
  value: '决裂', effectiveChapter: 1, provenance: { kind: 'author', operationId: 'op' }, draftId: null, seq: 1, quote: null,
}
const CHECK_NODE = {
  eventId: 'relation:add:line', since: { zhCN: '第 1 章起', enUS: 'from chapter 1' }, fromChapter: 1,
  subjectName: '林岚', aspect: 'relation', targetName: '守塔人', value: '决裂',
}

function blueprint(chapterNumber: number, title: string, over: Partial<ChapterBlueprint> = {}): ChapterBlueprint {
  return {
    chapterNumber, title, role: '发展', purpose: '推进灯塔线索', keyEvents: '钟声提前一刻', characters: ['林岚', '守塔人'],
    suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '', ...over,
  }
}

function project(): ProjectData {
  return {
    id: 'stage-blueprint', sessionLease: 'stage-blueprint-lease', name: '灯塔', path: PROJECT_PATH,
    novelConfig: {
      genre: '悬疑', subGenre: '', targetAudience: '成人', totalChapters: 12, wordsPerChapter: 3000, plotStructure: 'three_act',
      narrativePOV: 'third_limited', coreOutline: '灯塔', worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '',
    },
    characterStates: '', createdAt: '', updatedAt: '',
  }
}

function draftMeta(id: number, chapterNumber: number, status: 'draft' | 'finalized') {
  return {
    id, chapterNumber, version: 1, status, wordCount: 2400, source: 'write',
    chapterTitle: '', createdAt: '2026-12-17 20:00:00', updatedAt: '2026-12-18 20:00:00',
  }
}

function threadFixture(over: Partial<NarrativeThreadView> = {}): NarrativeThreadView {
  return {
    id: 9, title: '铜钥匙的去向', type: '伏笔', targetStartChapter: 1, targetEndChapter: 2, authorIntent: '钥匙打开钟楼暗门',
    status: 'planned', dormantChapters: 0, overdue: false, events: [], createdAt: '', updatedAt: '', ...over,
  }
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let stored: ChapterBlueprint[]
let nextChapter: number
let authority: AuthoritativeChapterSequence | null
let exemptions: ConsistencyExemption[]
let nodes: ContinuityNode[]
let threads: NarrativeThreadView[]
let checkRead: Record<string, unknown>
let latestReport: Record<string, unknown> | null
let frozen: ReturnType<typeof continuityCheckChapter>[]

const finding = (chapterNumber: number, issue: string, suggestion = '改成对峙。') => ({
  chapterNumber, eventIds: ['relation:add:line'], points: [{ issue, suggestion }],
})
const recovery = (over: Record<string, unknown>) => ({
  view: { handle: HANDLE, status: 'running', budgetDiagnostics: [], artifacts: [], candidates: [] },
  modelId: 'flash', attemptCount: 0, effects: [], sourceStatus: 'current',
  context: { projectId: 'stage-blueprint', kind: 'continuity', input: { kind: 'continuity' }, chapters: frozen, nodes: [CHECK_NODE] },
  ...over,
})
const checked = (findings: ReturnType<typeof finding>[], checkedThroughChapter = 3, droppedFindings = 0) => ({
  attemptCount: 1, artifact: { artifactId: 'a', revision: 1, textHash: 'h' },
  result: { kind: 'continuity', checkedThroughChapter, droppedFindings, findings },
})

function installIpc() {
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'db:blueprint-get-all') return stored
    if (channel === 'db:draft-authority-sequence') return authority ?? {
      status: 'continuous', lastChapterNumber: nextChapter - 1, nextChapterNumber: nextChapter, gaps: [], duplicateChapterNumbers: [], authorityFingerprint: 'a'.repeat(64),
    }
    if (channel === 'generation:find-blueprint-recovery') return null
    if (channel === 'graph-generation:latest-continuity') return latestReport
    if (channel === 'db:consistency-exemption-list') return exemptions
    if (channel === 'db:consistency-exemption-save') {
      exemptions = [...exemptions, { stableFactKey: String(args[0]), reason: String(args[1]), revoked: false, chapterNumber: args[2] as number | null }]
      return { success: true }
    }
    if (channel === 'db:consistency-exemption-revoke') {
      exemptions = exemptions.map(item => item.stableFactKey === args[0] && item.chapterNumber === args[1] ? { ...item, revoked: true } : item)
      return { success: true }
    }
    if (channel === 'db:continuity-list-before') return []
    if (channel === 'db:blueprint-relationship-hints') return {}
    if (channel === 'db:character-continuity-preflight-nodes') return nodes
    if (channel === 'finalized-character:list-relation-candidates') return []
    if (channel === 'db:blueprint-upsert') {
      const incoming = args[0] as ChapterBlueprint
      stored = stored.map(item => item.chapterNumber === incoming.chapterNumber ? { ...incoming } : item)
      return { success: true }
    }
    if (channel === 'db:blueprint-upsert-many') return { success: true }
    if (channel === 'db:blueprint-delete') {
      stored = stored.filter(item => item.chapterNumber !== args[0])
      return { success: true }
    }
    if (channel === 'db:blueprint-clear-all') { stored = []; return { success: true } }
    if (channel === 'db:text-import') return { success: true }
    if (channel === 'chapter:trash-list') return { success: true, entries: [], damaged: [] }
    if (channel === 'db:draft-list-all') return []
    if (channel === 'fs:list-dir') return []
    if (channel === 'config:get') return { blueprintTargetUnits: 800 }
    if (channel === 'config:set') return { success: true }
    if (channel === 'generation:list-directory-progress') return { progress: [], diagnostics: [] }
    if (channel === 'db:blueprint-character-sync-list-pending') return []
    if (channel === 'db:project-core-get') return null
    if (channel === 'db:character-get-all') return [{ id: 1 }]
    if (channel === 'db:character-roster-read') return { revision: 1, identityRevision: 1, status: 'ready', entries: [] }
    if (channel === 'db:narrative-thread-list') return threads
    if (channel === 'db:narrative-thread-assignment-set') {
      const input = args[0] as { planId: number; chapterNumber: number; kind: 'advance' | 'resolve'; note: string }
      threads = threads.map(item => item.id === input.planId
        ? {
          ...item,
          targetEndChapter: input.kind === 'resolve' ? input.chapterNumber : item.targetEndChapter,
          assignments: [...(item.assignments ?? []), { chapterNumber: input.chapterNumber, kind: input.kind, note: input.note }],
        }
        : item)
      return { success: true, threads }
    }
    if (channel === 'db:narrative-thread-assignment-remove') {
      const [planId, chapter, restoreEndChapter] = args as [number, number, number | null]
      threads = threads.map(item => item.id === planId
        ? {
          ...item,
          targetEndChapter: typeof restoreEndChapter === 'number' ? restoreEndChapter : item.targetEndChapter,
          assignments: (item.assignments ?? []).filter(assignment => !(assignment.kind === 'resolve' && assignment.chapterNumber === chapter)),
        }
        : item)
      return { success: true, threads }
    }
    if (channel === 'graph-generation:begin') return recovery({})
    if (channel === 'graph-generation:execute') return { run: recovery({}).view }
    if (channel === 'graph-generation:read') return recovery(checkRead)
    throw new Error(`unexpected IPC ${channel}`)
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })
}

const calls = (channel: string) => invoke.mock.calls.filter(call => call[0] === channel)

const allButtons = (root: ParentNode = document) => [...root.querySelectorAll<HTMLButtonElement>('button')]
function normalize(value: string | null | undefined) {
  return (value ?? '').replace(/\s+/gu, ' ').trim()
}
function buttonByText(root: ParentNode, text: string | RegExp) {
  return allButtons(root).find(el => {
    const label = normalize(el.getAttribute('aria-label'))
    const content = normalize(el.textContent)
    return typeof text === 'string' ? (content === text || label === text) : (text.test(content) || text.test(label))
  })
}
async function click(el: Element | null | undefined) {
  expect(el, 'element to click').toBeTruthy()
  await act(async () => { (el as HTMLElement).click() })
}
async function clickButton(text: string | RegExp, root: ParentNode = document) {
  const el = await vi.waitFor(() => {
    const found = buttonByText(root, text)
    expect(found, `button ${String(text)}`).toBeTruthy()
    return found!
  })
  await click(el)
}
function rectOf(el: Element) {
  return el.getBoundingClientRect()
}
function assertNoHorizontalOverflow(scroller: HTMLElement, width: number, label = 'mobile') {
  expect(scroller.scrollWidth, `${label} scrollWidth`).toBeLessThanOrEqual(scroller.clientWidth + 1)
  for (const el of scroller.querySelectorAll<HTMLElement>('*')) {
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    expect(rect.right, `${label} ${el.tagName}.${el.className} right`).toBeLessThanOrEqual(width + 0.5)
    expect(rect.left, `${label} ${el.tagName}.${el.className} left`).toBeGreaterThanOrEqual(-0.5)
  }
}
function assertTouchTargets(root: ParentNode, minHeight = 44) {
  for (const el of root.querySelectorAll<HTMLElement>('button, summary, a[href], input, select, textarea')) {
    if (el.matches('input[type="hidden"], input[type="checkbox"], input[type="radio"], [hidden], [aria-hidden="true"]')) continue
    if (el.closest('[hidden], [aria-hidden="true"]')) continue
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    const style = getComputedStyle(el)
    if (style.visibility === 'hidden' || style.display === 'none') continue
    const chain: string[] = []
    for (let node: Element | null = el; node && chain.length < 8; node = node.parentElement) {
      chain.push(`${node.tagName.toLowerCase()}.${typeof node.className === 'string' ? node.className : ''}${node.id ? `#${node.id}` : ''}`)
    }
    const name = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.outerHTML).slice(0, 200)
    expect(rect.height, `${el.tagName}[${name}] height (${chain.join(' < ')})`).toBeGreaterThanOrEqual(minHeight - 0.5)
  }
}

async function mountBlueprint({ width, height, mobile, theme = 'light', initialChapterNumber }: {
  width: number
  height: number
  mobile: boolean
  theme?: 'light' | 'dark'
  initialChapterNumber?: number
}) {
  await page.viewport(width, height)
  await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([width, height]))
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.dataset.theme = theme
  if (mobile) host.dataset.mobile = 'true'
  host.style.cssText = `width:${width}px;height:${height}px;display:flex;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageBlueprint projectKey={PROJECT_PATH} initialChapterNumber={initialChapterNumber} />))
}

beforeEach(() => {
  stored = [
    blueprint(1, '起雾', {
      purpose: '林岚发现雾钟提前', keyEvents: '守塔人挡在门前', suspenseHook: '钟声为什么提前',
      characters: ['林岚', '守塔人', '周启明', '老陈'], notes: '钟楼暗门', userGuidance: '开头写雾',
    }),
    blueprint(2, '雾钟', {
      purpose: '追查钟声来源', keyEvents: '钟楼里的人影', suspenseHook: '人影是谁', characters: ['林岚', '周启明'], userGuidance: '节奏放慢。',
    }),
    blueprint(3, '灯室', { purpose: '', keyEvents: '', suspenseHook: '', characters: [] }),
  ]
  nextChapter = 2
  authority = null
  exemptions = []
  nodes = [BROKEN_NODE]
  threads = [threadFixture()]
  checkRead = checked([finding(2, '第 2 章写两人并肩，节点说已决裂。'), finding(3, '第 3 章同样写成同伴。')])
  latestReport = null
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  useLLMStore.setState({ loaded: true, models: [GENERATION_MODEL], defaultModelId: 'flash' })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useProjectStore.setState({ currentProject: project() })
  useStageStore.setState({
    sheet: null, focus: false, palette: null, writeRequest: null, closingTabId: null,
    work: {
      session: SESSION,
      architecture: { premise: true, characters: true, worldbuilding: true, synopsis: true },
      blueprints: stored.map(item => ({ chapterNumber: item.chapterNumber, title: item.title })),
    },
    spineFacts: SESSION,
    chapterFacts: { session: SESSION, byDraft: {} },
  })
  useDraftStore.setState({
    draftsByChapter: { 1: [draftMeta(11, 1, 'finalized')], 3: [draftMeta(31, 3, 'draft')] } as never,
    dataProjectSession: SESSION as never,
    loading: false,
  })
  setActiveProjectSessionContext(SESSION)
  installIpc()
  frozen = stored.slice(1).map(item => continuityCheckChapter(item))
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.querySelectorAll('.pk-m-sheet-scrim, [role="dialog"], [role="menu"]').forEach(node => node.remove())
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

describe('蓝图书与章蓝图详情（390px 移动壳）', () => {
  it('390px 蓝图书：头卡统计/进度/动作、章节目录卡片、底部写作主栏；无横向溢出、按钮 ≥44px', async () => {
    await mountBlueprint({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelector('.pk-mbp-hero')).not.toBeNull())
    const rootEl = host!.querySelector<HTMLElement>('.pk-mbp')!

    expect(host!.querySelector('.stage-bp-head')).toBeNull()
    expect(host!.querySelector('.stage-bp-plan')).toBeNull()
    expect(rootEl.querySelector('.pk-mbp-h1')?.textContent).toBe('逐章规划')
    expect(rootEl.querySelector('.pk-mbp-eyebrow')?.textContent).toBe('第三步 · 蓝图')

    // 头卡：已规划 / 已定稿 / 待写（上游章节状态派生，不硬造）
    const stats = [...rootEl.querySelectorAll('.pk-mbp-stat')].map(el => normalize(el.textContent))
    expect(stats).toEqual(['3章已规划', '1章已定稿', '11章待写'])
    expect(rootEl.querySelector('.pk-mbp-progress-label')?.textContent).toBe('已规划 3 / 12 章')
    expect(rootEl.querySelector('.pk-mbp-progress-pct')?.textContent).toBe('25%')
    const progress = rootEl.querySelector<HTMLElement>('.pk-mbp-progress')!
    expect(progress.getAttribute('role')).toBe('progressbar')
    expect([progress.getAttribute('aria-valuemin'), progress.getAttribute('aria-valuemax'), progress.getAttribute('aria-valuenow')]).toEqual(['0', '12', '3'])
    const fill = progress.firstElementChild as HTMLElement
    expect(rectOf(fill).width / rectOf(progress).width).toBeCloseTo(0.25, 2)

    // 动作按钮：AI 生成 / AI 检查 / 批量创作 / 写第 2 章 / 更多
    for (const name of ['AI 生成蓝图', 'AI 检查', '批量创作', '写第 2 章', '更多蓝图操作', '写第 2 章 · 雾钟']) {
      const el = await vi.waitFor(() => { const found = buttonByText(rootEl, name); expect(found, name).toBeTruthy(); return found! })
      expect(rectOf(el).height, name).toBeGreaterThanOrEqual(44)
    }

    // 章节目录卡片
    const cards = [...rootEl.querySelectorAll<HTMLButtonElement>('.pk-mbp-chapter-card')]
    expect(cards.map(card => card.getAttribute('aria-label'))).toEqual(['第 1 章 起雾', '第 2 章 雾钟', '第 3 章 灯室'])
    const cardText = (index: number) => normalize(cards[index].textContent)
    expect(cardText(0)).toContain('起雾')
    expect(cardText(0)).toContain('林岚发现雾钟提前 · 守塔人挡在门前')
    expect(cardText(0)).toContain('林岚')
    expect(cardText(0)).toContain('+1')
    expect(cardText(0)).not.toContain('老陈')
    expect(cards[0].querySelector('.pk-mbp-chip[data-tone="ok"]')?.textContent).toBe('定稿')
    expect(cards[0].querySelector('.pk-mbp-chip svg')).not.toBeNull()
    expect(cards[0].hasAttribute('data-final')).toBe(true)

    expect(cardText(1)).toContain('追查钟声来源 · 钟楼里的人影')
    expect(cardText(1)).toContain('待写')
    expect(cards[1].getAttribute('data-next')).toBe('true')
    expect(cards[1].querySelector('.pk-mbp-chip')?.getAttribute('data-tone')).toBe('neutral')

    expect(cardText(2)).toContain('灯室')
    expect(cardText(2)).toContain('待审稿')
    expect(cardText(2)).toContain('还没有填写小目标与冲突')
    expect(cards[2].getAttribute('data-current')).toBe('true')
    expect(cards[2].querySelector('.pk-mbp-chip')?.getAttribute('data-tone')).toBe('accent')
    expect(cards[0].getBoundingClientRect().width).toBeGreaterThan(300)

    // 底部固定写作主栏在视口底部可见
    const sticky = rootEl.querySelector<HTMLElement>('.pk-mbp-sticky')!
    expect(rectOf(sticky).bottom).toBeLessThanOrEqual(844.5)
    expect(rectOf(sticky).top).toBeGreaterThan(740)
    const stickyButton = buttonByText(sticky, '写第 2 章 · 雾钟')!
    expect(rectOf(stickyButton).height).toBeGreaterThanOrEqual(48)
    expect(rectOf(stickyButton).width).toBeGreaterThan(330)

    const scroller = rootEl.querySelector<HTMLElement>('.pk-mbp-scroll')!
    assertNoHorizontalOverflow(scroller, 390, 'blueprint-list')
    assertTouchTargets(rootEl)

    // 关键动作复用既有入口：AI 生成 / 批量创作（D3-4j 移动壳下为底部 MobileSheet 抽屉）/ 更多菜单
    await clickButton('AI 生成蓝图', rootEl)
    const generateDialog = await vi.waitFor(() => {
      const dialog = document.querySelector<HTMLElement>('.pk-m-sheet.pk-m-dialog-sheet.pk-m-genbp-sheet')
      expect(dialog?.textContent).toContain('AI 生成蓝图')
      return dialog!
    })
    expect(document.querySelector('.pi-dialog')).toBeNull()
    expect(generateDialog.querySelector('.pk-m-sheet-title')?.textContent).toBe('AI 生成蓝图')
    expect(generateDialog.querySelector('.pk-m-sheet-sub')?.textContent).toContain('按情节大纲为章节生成蓝图')
    expect(rectOf(generateDialog).width).toBeLessThanOrEqual(390)
    expect(rectOf(generateDialog).right).toBeLessThanOrEqual(390.5)
    for (const label of ['取消', '开始生成']) {
      const el = buttonByText(generateDialog, label)!
      expect(el, label).toBeTruthy()
      expect(rectOf(el).height, label).toBeGreaterThanOrEqual(44)
    }
    assertTouchTargets(generateDialog)
    await clickButton('取消', generateDialog)
    await vi.waitFor(() => expect(document.querySelector('.pk-m-dialog-sheet')).toBeNull())

    await clickButton('批量创作', rootEl)
    const batchDialog = await vi.waitFor(() => {
      const dialog = document.querySelector<HTMLElement>('.pk-m-sheet.pk-m-dialog-sheet.pk-m-batch-sheet')
      expect(dialog?.textContent).toContain('批量创作')
      return dialog!
    })
    expect(document.querySelector('.pi-dialog')).toBeNull()
    expect(batchDialog.querySelector('.pk-m-sheet-title')?.textContent).toBe('批量创作')
    expect(rectOf(batchDialog).width).toBeLessThanOrEqual(390)
    for (const label of ['取消']) {
      expect(rectOf(buttonByText(batchDialog, label)!).height).toBeGreaterThanOrEqual(44)
    }
    assertTouchTargets(batchDialog)
    await clickButton('取消', batchDialog)
    await vi.waitFor(() => expect(document.querySelector('.pk-m-dialog-sheet')).toBeNull())

    await clickButton('更多蓝图操作', rootEl)
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="menu"]')
      expect(found).not.toBeNull()
      return found!
    })
    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(items.map(item => normalize(item.textContent))).toEqual(['新建章节', '保存全部', '重新加载蓝图', '清空全部蓝图…'])
    for (const item of items) expect(rectOf(item).height, normalize(item.textContent)).toBeGreaterThanOrEqual(44)
    expect(rectOf(menu).right).toBeLessThanOrEqual(390.5)
    expect(rectOf(menu).left).toBeGreaterThanOrEqual(-0.5)
  })

  it('390px 写第 N 章 → 写作选项底部抽屉（C-06）：模型/指导/本章线索延后撤销与关闭', async () => {
    await mountBlueprint({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelector('.pk-mbp-hero')).not.toBeNull())
    const rootEl = host!.querySelector<HTMLElement>('.pk-mbp')!

    await clickButton('写第 2 章', rootEl)
    const sheet = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pk-m-sheet.pk-mbp-write-sheet')
      expect(found).not.toBeNull()
      return found!
    })
    expect(sheet.getAttribute('role')).toBe('dialog')
    expect(sheet.getAttribute('aria-modal')).toBe('true')
    expect(document.querySelector('.pk-m-sheet-scrim')).not.toBeNull()
    expect(document.documentElement.style.overflow).toBe('hidden')
    // 等入场动画结束（translateY 24px → 0）再量贴底位置
    await vi.waitFor(() => expect(rectOf(sheet).bottom).toBeLessThanOrEqual(844.5))
    const sheetRect = rectOf(sheet)
    expect(sheetRect.top).toBeGreaterThan(60)
    expect(sheetRect.left).toBeCloseTo(0, 0)
    expect(sheetRect.right).toBeCloseTo(390, 0)
    expect(sheetRect.bottom).toBeCloseTo(844, 0)
    expect(sheetRect.height).toBeGreaterThan(700)
    expect(sheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('写第 2 章')
    expect(sheet.querySelector('.pk-m-sheet-sub')?.textContent).toBe('《雾钟》· 将按本章蓝图与上下文生成')
    expect(normalize(sheet.textContent)).toContain('这些选项只用于本次写作，点「写第 2 章」开始。')
    expect(normalize(sheet.textContent)).not.toContain('relation:add:line')

    // 本章线索（同源 useChapterThreadTasks）：到期线索与延后/撤销
    expect(sheet.querySelector('.stage-write-threads')?.textContent).toContain('铜钥匙的去向')
    expect(sheet.querySelector('.stage-write-threads')?.textContent).toContain('本章到期')
    const defer = buttonByText(sheet, '延后一章：铜钥匙的去向')!
    expect(defer).toBeTruthy()
    expect(rectOf(defer).height).toBeGreaterThanOrEqual(44)
    expect(rectOf(buttonByText(sheet, '延后三章：铜钥匙的去向')!).height).toBeGreaterThanOrEqual(44)

    const selects = [...sheet.querySelectorAll<HTMLSelectElement>('select')]
    expect(selects).toHaveLength(1)
    expect(selects[0].value).toBe('flash')
    expect(selects[0].selectedOptions[0]?.textContent).toBe('DeepSeek V4 Flash（默认）')
    expect(rectOf(selects[0]).height).toBeGreaterThanOrEqual(48)
    const guidance = sheet.querySelector<HTMLTextAreaElement>('textarea')!
    expect(guidance.value).toBe('节奏放慢。')
    expect(rectOf(guidance).height).toBeGreaterThanOrEqual(80)
    expect(guidance.getBoundingClientRect().right).toBeLessThanOrEqual(390)

    const footer = sheet.querySelector<HTMLElement>('.pk-m-sheet-foot')!
    const cancel = buttonByText(footer, '取消')!
    const start = buttonByText(footer, '开始写第 2 章')!
    expect(rectOf(cancel).height).toBeGreaterThanOrEqual(44)
    expect(rectOf(start).height).toBeGreaterThanOrEqual(44)
    expect(rectOf(cancel).width).toBeGreaterThan(80)
    expect(rectOf(start).width).toBeGreaterThan(140)
    expect(rectOf(footer).bottom).toBeLessThanOrEqual(844.5)
    assertNoHorizontalOverflow(sheet.querySelector<HTMLElement>('.pk-mbp-write-sheet-body')!, 390, 'write-sheet')

    // 延后一章：复用既有 db:narrative-thread-assignment-set（乐观更新 + 撤销）
    await click(defer)
    await vi.waitFor(() => expect(calls('db:narrative-thread-assignment-set')).toHaveLength(1))
    expect(calls('db:narrative-thread-assignment-set')[0]![1]).toEqual({
      planId: 9, chapterNumber: 3, writingChapter: 2, kind: 'resolve', note: '写第 2 章时延后',
    })
    await vi.waitFor(() => expect(sheet.querySelector('.stage-write-threads')?.textContent).toContain('已延到第 3 章'))
    const undo = await vi.waitFor(() => {
      const found = buttonByText(sheet, '撤销：铜钥匙的去向')
      expect(found).toBeTruthy()
      return found!
    })
    expect(rectOf(undo).height).toBeGreaterThanOrEqual(44)
    await click(undo)
    await vi.waitFor(() => expect(calls('db:narrative-thread-assignment-remove')).toHaveLength(1))
    expect(calls('db:narrative-thread-assignment-remove')[0]!.slice(1, 4)).toEqual([9, 3, 2])
    await vi.waitFor(() => expect(sheet.querySelector('.stage-write-threads')?.textContent).toContain('本章到期'))
    expect(buttonByText(sheet, '延后一章：铜钥匙的去向')).toBeTruthy()

    // 取消关闭：不启动写作、还原滚动锁
    await click(cancel)
    await vi.waitFor(() => expect(document.querySelector('.pk-m-sheet')).toBeNull())
    expect(document.documentElement.style.overflow).toBe('')
    expect(calls('db:consistency-exemption-save')).toHaveLength(0)

    // 底部主栏打开的写作抽屉：Esc 关闭
    await clickButton('写第 2 章 · 雾钟', rootEl)
    const stickySheet = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pk-m-sheet.pk-mbp-write-sheet')
      expect(found).not.toBeNull()
      return found!
    })
    expect(stickySheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('写第 2 章 · 雾钟')
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    await vi.waitFor(() => expect(document.querySelector('.pk-m-sheet')).toBeNull())
  })

  it('390px 列表 → 章蓝图详情（C-05）：字段纸卡、编辑保存、上一章/下一章、返回与删除危险确认', async () => {
    await mountBlueprint({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelector('.pk-mbp-hero')).not.toBeNull())
    const rootEl = host!.querySelector<HTMLElement>('.pk-mbp')!
    await clickButton('第 1 章 起雾', rootEl)

    const detail = await vi.waitFor(() => {
      const found = rootEl.querySelector<HTMLElement>('.pk-mbp-detail')
      expect(found).not.toBeNull()
      return found!
    })
    expect(rootEl.querySelector('.pk-mbp-list')).toBeNull()
    expect(normalize(detail.querySelector('.pk-mbp-detail-kicker')?.textContent)).toBe('第 1 章 · 章节蓝图')
    expect(detail.querySelector('.pk-mbp-detail-title')?.textContent).toBe('起雾')
    expect(normalize(detail.querySelector('.pk-mbp-detail-sub')?.textContent)).toBe('正文 · 定稿 · 4 位出场人物')
    expect(detail.querySelector('.pk-mbp-save')?.textContent).toBe('已保存')
    expect(detail.querySelector('.pk-mbp-detail-no')?.textContent).toBe('1')

    // 字段全部复用 BlueprintCard，可读可编辑
    const titleInput = detail.querySelector<HTMLInputElement>('input[aria-label="章节标题"]')!
    expect(titleInput.value).toBe('起雾')
    const fieldValue = (name: RegExp) => (page.getByRole('textbox', { name }).element() as HTMLTextAreaElement).value
    expect(fieldValue(/主角小目标/)).toBe('林岚发现雾钟提前')
    expect(fieldValue(/冲突与转折/)).toBe('守塔人挡在门前')
    expect(fieldValue(/悬念钩子/)).toBe('钟声为什么提前')
    expect(fieldValue(/作者微操指导/)).toBe('开头写雾')
    expect(detail.querySelector('.stage-bp-notes-read')?.textContent).toContain('钟楼暗门')
    await clickButton('编辑章节要点', detail)
    await vi.waitFor(() => expect(fieldValue(/章节要点/)).toBe('钟楼暗门'))
    const people = [...detail.querySelectorAll('.stage-bp-person')].map(el => normalize(el.textContent))
    expect(people).toEqual(['林岚', '守塔人', '周启明', '老陈'])
    expect(buttonByText(detail, '移除 林岚')?.getAttribute('aria-label')).toBe('移除 林岚')
    expect(detail.querySelector<HTMLInputElement>('.stage-bp-person-input')?.placeholder).toBe('添加人物，回车确认')
    expect(detail.querySelector('.stage-bp-bridge')).not.toBeNull()
    const bridgeSummary = detail.querySelector<HTMLElement>('.stage-bp-bridge > summary')!
    expect(normalize(bridgeSummary.textContent)).toContain('前后衔接与视角')
    expect(rectOf(bridgeSummary).height).toBeGreaterThanOrEqual(44)

    const scroll = detail.querySelector<HTMLElement>('.pk-mbp-detail-scroll')!
    const foot = detail.querySelector<HTMLElement>('.pk-mbp-detail-foot')!
    expect(rectOf(foot).bottom).toBeLessThanOrEqual(844.5)
    expect(rectOf(foot).top).toBeGreaterThan(760)
    assertNoHorizontalOverflow(scroll, 390, 'blueprint-detail')
    assertTouchTargets(scroll)
    assertTouchTargets(foot)
    for (const label of ['返回蓝图列表', '上一章', '下一章', '写第 1 章', '保存此章', '第 1 章更多操作']) {
      const el = buttonByText(detail, label)
      expect(el, label).toBeTruthy()
      expect(rectOf(el!).height, label).toBeGreaterThanOrEqual(44)
    }
    expect((buttonByText(foot, '上一章') as HTMLButtonElement).disabled).toBe(true)
    expect((buttonByText(foot, '下一章') as HTMLButtonElement).disabled).toBe(false)

    // 编辑 → 未保存 → 保存此章（复用 plan.updateField / saveOne）
    await act(async () => page.getByRole('textbox', { name: '章节标题' }).fill('起雾（改）'))
    await vi.waitFor(() => expect(detail.querySelector('.pk-mbp-save')?.textContent).toBe('未保存'))
    await act(async () => page.getByRole('textbox', { name: /主角小目标/ }).fill('林岚查明雾钟提前的原因'))
    expect(detail.querySelector('.pk-mbp-save')?.getAttribute('data-state')).toBe('dirty')
    await clickButton('保存此章', detail)
    await vi.waitFor(() => expect(calls('db:blueprint-upsert')).toHaveLength(1))
    expect(calls('db:blueprint-upsert')[0]![1]).toMatchObject({ chapterNumber: 1, title: '起雾（改）', purpose: '林岚查明雾钟提前的原因' })
    await vi.waitFor(() => expect(detail.querySelector('.pk-mbp-save')?.textContent).toBe('已保存'))
    expect(stored[0].title).toBe('起雾（改）')

    // 上一章 / 下一章：先切到第 2 章，再切第 3 章（末章下一章禁用），切换后滚动回顶
    await clickButton('下一章', detail)
    await vi.waitFor(() => expect(detail.querySelector('.pk-mbp-detail-title')?.textContent).toBe('雾钟'))
    expect(normalize(detail.querySelector('.pk-mbp-detail-sub')?.textContent)).toBe('正文 · 待写 · 2 位出场人物')
    expect(detail.querySelector<HTMLInputElement>('input[aria-label="章节标题"]')!.value).toBe('雾钟')
    expect(scroll.scrollTop).toBe(0)
    expect((buttonByText(foot, '上一章') as HTMLButtonElement).disabled).toBe(false)
    expect(buttonByText(foot, '写第 2 章')).toBeTruthy()
    await clickButton('下一章', detail)
    await vi.waitFor(() => expect(detail.querySelector('.pk-mbp-detail-title')?.textContent).toBe('灯室'))
    expect((buttonByText(foot, '下一章') as HTMLButtonElement).disabled).toBe(true)
    expect(buttonByText(foot, '写第 3 章')).toBeTruthy()

    // 返回列表（保留列表与卡片）
    await clickButton('返回蓝图列表', detail)
    await vi.waitFor(() => expect(rootEl.querySelector('.pk-mbp-list')).not.toBeNull())
    expect(rootEl.querySelector('.pk-mbp-detail')).toBeNull()
    expect(rootEl.querySelectorAll('.pk-mbp-chapter-card')).toHaveLength(3)

    // 删除此章蓝图：危险确认 → 取消不删 → 确认后回列表并刷新
    await clickButton('第 2 章 雾钟', rootEl)
    await vi.waitFor(() => expect(rootEl.querySelector('.pk-mbp-detail-title')?.textContent).toBe('雾钟'))
    await clickButton('第 2 章更多操作', rootEl)
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="menu"]')
      expect(found).not.toBeNull()
      return found!
    })
    await clickButton('删除此章…', menu)
    const confirm = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pi-dialog--marked')
      expect(found?.textContent).toContain('删除第 2 章蓝图？')
      return found!
    })
    expect(rectOf(confirm).width).toBeLessThanOrEqual(390)
    expect(confirm.textContent).toContain('只删除这一章的蓝图，草稿与正文保留。')
    expect(rectOf(buttonByText(confirm, '取消')!).height).toBeGreaterThanOrEqual(44)
    expect(rectOf(buttonByText(confirm, '删除此章')!).height).toBeGreaterThanOrEqual(44)
    await clickButton('取消', confirm)
    await vi.waitFor(() => expect(document.querySelector('.pi-dialog--marked')).toBeNull())
    expect(calls('db:blueprint-delete')).toHaveLength(0)

    await clickButton('第 2 章更多操作', rootEl)
    const menu2 = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="menu"]')
      expect(found).not.toBeNull()
      return found!
    })
    await clickButton('删除此章…', menu2)
    const confirm2 = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pi-dialog--marked')
      expect(found?.textContent).toContain('删除第 2 章蓝图？')
      return found!
    })
    await clickButton('删除此章', confirm2)
    await vi.waitFor(() => expect(calls('db:blueprint-delete')).toHaveLength(1))
    expect(calls('db:blueprint-delete')[0]!.slice(1, 3)).toEqual([2, PROJECT_PATH])
    await vi.waitFor(() => expect(rootEl.querySelector('.pk-mbp-list')).not.toBeNull())
    await vi.waitFor(() => expect([...rootEl.querySelectorAll('.pk-mbp-chapter-card')].map(card => card.getAttribute('aria-label'))).toEqual(['第 1 章 起雾（改）', '第 3 章 灯室']))
    expect(rootEl.querySelector('.pk-mbp-detail')).toBeNull()
  })

  it('390px AI 检查结果（C-08）：检查到第 N 章、按章卡片（结论/依据/建议）、豁免撤销、查看此章蓝图', async () => {
    await mountBlueprint({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelector('.pk-mbp-hero')).not.toBeNull())
    const rootEl = host!.querySelector<HTMLElement>('.pk-mbp')!

    await clickButton('AI 检查', rootEl)
    await vi.waitFor(() => expect(calls('graph-generation:begin')).toHaveLength(1))
    expect(calls('graph-generation:begin')[0]![1]).toMatchObject({ input: { kind: 'continuity' }, modelId: 'flash' })
    expect(calls('graph-generation:execute')).toHaveLength(1)

    await vi.waitFor(() => expect(rootEl.querySelectorAll('.pk-mbp-ai-card')).toHaveLength(2))
    const ai = rootEl.querySelector<HTMLElement>('.pk-mbp-ai')!
    expect(ai.querySelector('.pk-mbp-ai-summary-title')?.textContent).toBe('AI 检查到第 3 章，这些章和时间线矛盾。')
    expect(normalize(ai.querySelector('.pk-mbp-ai-summary-meta')?.textContent)).toContain('检查到第 3 章')
    expect(normalize(ai.querySelector('.pk-mbp-ai-summary-meta')?.textContent)).toContain('共 2 章 · 2 条提醒')

    const cards = [...ai.querySelectorAll<HTMLElement>('.pk-mbp-ai-card')]
    expect(cards.map(card => card.getAttribute('aria-label'))).toEqual(['第 2 章 雾钟 的检查结果', '第 3 章 灯室 的检查结果'])
    const first = normalize(cards[0].textContent)
    expect(first).toContain('第 2 章 · 雾钟')
    expect(first).toContain('需留意')
    expect(first).toContain('结论')
    expect(first).toContain('第 2 章写两人并肩，节点说已决裂。')
    expect(first).toContain('依据')
    expect(first).toContain('第 1 章起，林岚和守塔人是「决裂」')
    expect(first).toContain('建议')
    expect(first).toContain('改成对峙。')
    expect(first).toContain('这是有意安排')
    expect(first).toContain('全书都不再提示')
    expect(first).toContain('查看此章蓝图')
    expect(rootEl.textContent).not.toContain('relation:add:line')
    for (const el of cards[0].querySelectorAll<HTMLElement>('button')) {
      expect(rectOf(el).height).toBeGreaterThanOrEqual(44)
    }
    // 列表卡片同步显示 AI 提醒角标
    const ch2Card = rootEl.querySelector<HTMLElement>('[aria-label="第 2 章 雾钟"]')!
    expect(normalize(ch2Card.querySelector('.pk-mbp-ch-flag')?.textContent)).toBe('AI 检查 1 条')
    assertNoHorizontalOverflow(rootEl.querySelector<HTMLElement>('.pk-mbp-scroll')!, 390, 'ai-results')
    assertTouchTargets(rootEl)

    // 这是有意安排（本章豁免）→ 该章提醒消失，出现「已记下，这一章不再提示。」+ 撤销
    const stableKey = continuityFindingKey(['relation:add:line'])
    await clickButton('这是有意安排', cards[0])
    await vi.waitFor(() => expect(calls('db:consistency-exemption-save')).toHaveLength(1))
    expect(calls('db:consistency-exemption-save')[0]!.slice(1, 4)).toEqual([stableKey, '作者确认是有意安排', 2])
    await vi.waitFor(() => expect(rootEl.querySelectorAll('.pk-mbp-ai-card')).toHaveLength(1))
    expect(rootEl.querySelector('.pk-mbp-ai-card')?.getAttribute('aria-label')).toBe('第 3 章 灯室 的检查结果')
    expect(normalize(ai.textContent)).toContain('已记下，这一章不再提示。')
    const undo = await vi.waitFor(() => {
      const found = buttonByText(ai, '撤销')
      expect(found).toBeTruthy()
      return found!
    })
    expect(rectOf(undo).height).toBeGreaterThanOrEqual(44)

    // 撤销豁免 → 结论回来
    await click(undo)
    await vi.waitFor(() => expect(calls('db:consistency-exemption-revoke')).toHaveLength(1))
    expect(calls('db:consistency-exemption-revoke')[0]!.slice(1, 3)).toEqual([stableKey, 2])
    await vi.waitFor(() => expect(rootEl.querySelectorAll('.pk-mbp-ai-card')).toHaveLength(2))
    expect(normalize(ai.textContent)).not.toContain('已记下，这一章不再提示。')

    // 查看此章蓝图 → 进入第 3 章详情，并显示该章 AI 检查提醒与豁免动作
    const ch3Card = rootEl.querySelector<HTMLElement>('[aria-label="第 3 章 灯室 的检查结果"]')!
    await clickButton('查看此章蓝图', ch3Card)
    const detail = await vi.waitFor(() => {
      const found = rootEl.querySelector<HTMLElement>('.pk-mbp-detail')
      expect(found).not.toBeNull()
      return found!
    })
    expect(detail.querySelector('.pk-mbp-detail-title')?.textContent).toBe('灯室')
    const notices = detail.querySelector<HTMLElement>('.pk-mbp-detail-notices')!
    expect(normalize(notices.textContent)).toContain('第 3 章同样写成同伴。')
    expect(normalize(notices.textContent)).toContain('依据：第 1 章起，林岚和守塔人是「决裂」')
    expect(normalize(notices.textContent)).toContain('建议：改成对峙。')
    expect(buttonByText(notices, '这是有意安排')).toBeTruthy()
    expect(buttonByText(notices, '全书都不再提示')).toBeTruthy()
    assertNoHorizontalOverflow(detail.querySelector<HTMLElement>('.pk-mbp-detail-scroll')!, 390, 'ai-detail')
    assertTouchTargets(detail.querySelector<HTMLElement>('.pk-mbp-detail-scroll')!)
  })

  it('390px 空状态、无风险结果、长英文与深色主题：不溢出、不伪造数据', async () => {
    // 空蓝图：头卡 0/N + 空状态主按钮；无批量/写作/检查
    stored = []
    nextChapter = 1
    frozen = []
    nodes = []
    useDraftStore.setState({ draftsByChapter: {}, dataProjectSession: SESSION as never, loading: false })
    useStageStore.setState(state => ({
      ...state,
      work: state.work ? { ...state.work, blueprints: [] } : state.work,
      chapterFacts: { session: SESSION, byDraft: {} },
    }))
    await mountBlueprint({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelector('.pk-mbp-empty')).not.toBeNull())
    const rootEl = host!.querySelector<HTMLElement>('.pk-mbp')!
    expect([...rootEl.querySelectorAll('.pk-mbp-stat')].map(el => normalize(el.textContent))).toEqual(['0章已规划', '0章已定稿', '12章待写'])
    expect(rootEl.querySelector('.pk-mbp-progress-label')?.textContent).toBe('已规划 0 / 12 章')
    expect(rootEl.querySelector('.pk-mbp-progress-pct')?.textContent).toBe('0%')
    expect(buttonByText(rootEl.querySelector('.pk-mbp-actions')!, 'AI 生成蓝图')).toBeTruthy()
    expect(buttonByText(rootEl.querySelector('.pk-mbp-actions')!, 'AI 检查')).toBeUndefined()
    expect(buttonByText(rootEl.querySelector('.pk-mbp-actions')!, '批量创作')).toBeUndefined()
    expect(rootEl.querySelector('.pk-mbp-sticky')).toBeNull()
    expect(normalize(rootEl.querySelector('.pk-mbp-empty')?.textContent)).toContain('还没有章节蓝图')
    const emptyAction = buttonByText(rootEl.querySelector('.pk-mbp-empty')!, 'AI 生成蓝图')!
    expect(rectOf(emptyAction).height).toBeGreaterThanOrEqual(44)
    assertNoHorizontalOverflow(rootEl.querySelector<HTMLElement>('.pk-mbp-scroll')!, 390, 'empty')
    assertTouchTargets(rootEl)

    // 卸载后重挂：无风险结果 + 长英文 + 深色主题
    await act(async () => root!.unmount())
    host!.remove()
    stored = [blueprint(1, 'The Extraordinarily Long Chronicle of the Lighthouse Keeper’s Daughter and the Clockwork Sea', {
      purpose: 'supercalifragilisticexpialidocious'.repeat(4),
      keyEvents: 'antidisestablishmentarianism'.repeat(4),
      characters: ['The Extraordinarily Long Character Name Without Any Break Points'], userGuidance: '',
    })]
    nextChapter = 1
    frozen = [continuityCheckChapter(stored[0])]
    nodes = [BROKEN_NODE]
    checkRead = checked([], 3, 0)
    await mountBlueprint({ width: 390, height: 844, mobile: true, theme: 'dark' })
    await vi.waitFor(() => expect(host!.querySelector('.pk-mbp-chapter-card')).not.toBeNull())
    const darkRoot = host!.querySelector<HTMLElement>('.pk-mbp')!
    expect(getComputedStyle(darkRoot.querySelector<HTMLElement>('.pk-mbp-hero')!).backgroundColor).toBe('rgb(29, 29, 34)')
    expect(getComputedStyle(darkRoot.querySelector<HTMLElement>('.pk-mbp-h1')!).color).toBe('rgb(230, 228, 223)')
    assertNoHorizontalOverflow(darkRoot.querySelector<HTMLElement>('.pk-mbp-scroll')!, 390, 'long-en-list')
    assertTouchTargets(darkRoot)
    // 无风险结果：AI 检查 → 成功态提示 + 检查到第 N 章，不伪造问题卡片
    await clickButton('AI 检查', darkRoot)
    await vi.waitFor(() => expect(normalize(darkRoot.querySelector('.pk-mbp-ai')?.textContent)).toContain('没发现和时间线矛盾的地方。检查到第 3 章。'))
    expect(darkRoot.querySelectorAll('.pk-mbp-ai-card')).toHaveLength(0)
    // 长英文标题详情不溢出
    await click(darkRoot.querySelector('.pk-mbp-chapter-card'))
    await vi.waitFor(() => expect(darkRoot.querySelector('.pk-mbp-detail')).not.toBeNull())
    assertNoHorizontalOverflow(darkRoot.querySelector<HTMLElement>('.pk-mbp-detail-scroll')!, 390, 'long-en-detail')
    assertTouchTargets(darkRoot.querySelector<HTMLElement>('.pk-mbp-detail-scroll')!)

    // 长列表（24 章）滚动：目录可滚动、滚动后底部写作主栏仍固定可见、末章可滚到视口内
    await act(async () => root!.unmount())
    host!.remove()
    stored = Array.from({ length: 24 }, (_, index) => blueprint(index + 1, `第 ${index + 1} 章标题`, {
      purpose: `第 ${index + 1} 章的小目标`, keyEvents: `第 ${index + 1} 章的冲突`, characters: ['林岚'],
    }))
    nextChapter = 2
    frozen = []
    nodes = []
    await mountBlueprint({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelectorAll('.pk-mbp-chapter-card')).toHaveLength(24))
    const listRoot = host!.querySelector<HTMLElement>('.pk-mbp')!
    const listScroller = listRoot.querySelector<HTMLElement>('.pk-mbp-scroll')!
    expect(listScroller.scrollHeight).toBeGreaterThan(listScroller.clientHeight)
    expect(normalize(listRoot.querySelector('.pk-mbp-progress-label')?.textContent)).toBe('已规划 24 / 12 章')
    expect(listRoot.querySelector('.pk-mbp-progress-pct')?.textContent).toBe('100%')
    await act(async () => { listScroller.scrollTop = listScroller.scrollHeight })
    await vi.waitFor(() => expect(listScroller.scrollTop).toBeGreaterThan(1000))
    const lastCard = listRoot.querySelectorAll<HTMLElement>('.pk-mbp-chapter-card')[23]
    expect(rectOf(lastCard).bottom).toBeLessThanOrEqual(844)
    const stickyAfterScroll = listRoot.querySelector<HTMLElement>('.pk-mbp-sticky')!
    expect(rectOf(stickyAfterScroll).bottom).toBeLessThanOrEqual(844.5)
    expect(rectOf(stickyAfterScroll).top).toBeGreaterThan(740)
    assertNoHorizontalOverflow(listScroller, 390, 'long-list')
    assertTouchTargets(listRoot.querySelector('.pk-mbp-sticky')!)
  })

  it('1280px 桌面蓝图零回归：不写 data-mobile、无 .pk-mbp 节点，保留桌面头/列表/编辑卡/写作选项弹层；900px 窄桌面同样走桌面', async () => {
    await mountBlueprint({ width: 1280, height: 900, mobile: false })
    await vi.waitFor(() => expect(host!.querySelector('.stage-bp-plan')).not.toBeNull())
    expect(host!.dataset.mobile).toBeUndefined()
    expect(host!.querySelector('.pk-mbp')).toBeNull()
    expect(host!.querySelector('.pk-mbp-hero')).toBeNull()
    expect(host!.querySelector('.pk-mbp-chapter-card')).toBeNull()
    expect(host!.querySelector('.stage-bp-head .stage-bp-h1')?.textContent).toBe('逐章规划')
    expect(host!.querySelectorAll('.stage-bp-plan-item')).toHaveLength(3)
    expect(host!.querySelector('.stage-bp-card')).not.toBeNull()
    const actions = host!.querySelector<HTMLElement>('.stage-bp-actions')!
    for (const name of ['更多蓝图操作', 'AI 检查', 'AI 生成蓝图', '批量创作', '写第 2 章', '本次写作选项']) {
      expect(buttonByText(actions, name), name).toBeTruthy()
    }
    expect(actions.querySelector('.pi-split')).not.toBeNull()
    expect(buttonByText(actions, '写第 2 章')!.className).toContain('pi-split-main')
    expect(host!.querySelector('.pk-mbp-write-trigger')).toBeNull()
    expect(host!.querySelector('.pk-m-sheet')).toBeNull()
    // 桌面写作选项仍是锚定弹层（非底部抽屉）
    await clickButton('本次写作选项', actions)
    const popover = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pi-popover.stage-write-pop')
      expect(found).not.toBeNull()
      return found!
    })
    expect(document.querySelector('.pk-m-sheet')).toBeNull()
    expect(normalize(popover.textContent)).toContain('这些选项只用于本次写作，点「写第 2 章」开始。')
    await act(async () => { popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    await vi.waitFor(() => expect(document.querySelector('.stage-write-pop')).toBeNull())
    // 桌面点列表项切换右侧编辑卡
    const planItems = [...host!.querySelectorAll<HTMLButtonElement>('.stage-bp-plan-item')]
    await click(planItems[1])
    await vi.waitFor(() => expect(host!.querySelector<HTMLInputElement>('.stage-bp-title')?.value).toBe('雾钟'))

    // 900px 窄桌面（无 data-mobile）仍为桌面分支
    await act(async () => root!.unmount())
    host!.remove()
    await mountBlueprint({ width: 900, height: 800, mobile: false })
    await vi.waitFor(() => expect(host!.querySelector('.stage-bp-plan')).not.toBeNull())
    expect(host!.dataset.mobile).toBeUndefined()
    expect(host!.querySelector('.pk-mbp')).toBeNull()
    expect(host!.querySelector('.stage-bp-head')).not.toBeNull()
    expect(host!.querySelector('.stage-bp-actions')).not.toBeNull()
  })
})
