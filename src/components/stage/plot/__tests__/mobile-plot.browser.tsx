import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../stage.css'
import '../../../../styles/mobile.css'
import type { ProjectData } from '../../../../shared/ipc-channels'
import type { NarrativeThreadView } from '../../../../shared/narrative-thread'
import type { NarrativeThreadReviewCandidate } from '../../../../shared/narrative-thread-review-candidates'
import type { PlotTreeSnapshot } from '../../../../shared/plot-tree'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import StagePlot from '../StagePlot'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useDraftStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const session = { projectId: '雨夜列车', projectPath: 'C:/novels/night-train', leaseId: '本次打开' }
const REVISION = 'a'.repeat(64)
const MODEL = { id: 'm1', name: '夹具模型', modelName: 'fixture', provider: 'openai', protocol: 'openai', apiKey: 'k', baseUrl: 'https://x.test/v1', temperature: 0.7, maxTokens: 2048, purposes: ['generation'] }

const tree: PlotTreeSnapshot = {
  version: 1, generatedAt: '2026-10-12T11:40:00.000Z', writingLanguage: 'zh-CN', sourceRevision: REVISION,
  tracks: [
    { id: 'main', title: '末班车之谜', role: 'main', startChapter: 1, endChapter: 3, summary: '', events: [
      { status: 'occurred', chapterNumber: 1, summary: '林舟收到一封没有署名的灰色信', sources: [{ type: 'finalized-chapter', draftId: 7, chapterNumber: 1 }] },
      { status: 'planned', chapterNumber: 3, summary: '雨夜登上本该停运的末班车', sources: [{ type: 'blueprint', chapterNumber: 3 }] },
    ] },
    { id: 'side', title: '母亲的过去', role: 'subplot', parentTrackId: 'main', startChapter: 2, endChapter: 3, summary: '', events: [
      { status: 'occurred', chapterNumber: 2, summary: '母亲出走前拍下的最后一张照片', sources: [{ type: 'finalized-chapter', draftId: 8, chapterNumber: 2 }] },
    ] },
  ],
}

function threadView(over: Partial<NarrativeThreadView> & Pick<NarrativeThreadView, 'id' | 'title' | 'type' | 'targetStartChapter' | 'targetEndChapter'>): NarrativeThreadView {
  return {
    authorIntent: '', status: 'planned', dormantChapters: 0, overdue: false, events: [], createdAt: '', updatedAt: '', ...over,
  }
}

function seedThreads(): NarrativeThreadView[] {
  return [
    threadView({
      id: 1, title: '铜钥匙的去向', type: '伏笔', targetStartChapter: 1, targetEndChapter: 2, authorIntent: '钥匙能打开钟楼暗门',
      status: 'planted', assignments: [{ chapterNumber: 2, kind: 'resolve', note: '写第 1 章时延后' }],
      events: [{ id: 11, planId: 1, draftId: 7, type: 'planted', evidence: '他把铜钥匙塞进鞋底。', reason: '埋下钥匙', chapterNumber: 1, chapterTitle: '灰色的信', createdAt: '' }],
    }),
    threadView({
      id: 2, title: '守塔人的旧伤', type: '支线', targetStartChapter: 1, targetEndChapter: 1, authorIntent: '旧伤在风暴夜发作',
      status: 'planned', overdue: true, assignments: [{ chapterNumber: 2, kind: 'resolve', note: '写第 1 章时延后' }],
    }),
    threadView({
      id: 3, title: '林岚的身世', type: '主线', targetStartChapter: 1, targetEndChapter: 6, authorIntent: '母亲留下照片',
      status: 'progressing', assignments: [{ chapterNumber: 2, kind: 'advance', note: '写第 2 章前指定本章推进' }],
    }),
    threadView({
      id: 4, title: '雾钟的来历', type: '主线', targetStartChapter: 2, targetEndChapter: 8, authorIntent: '钟声与潮汐有关',
      status: 'planned', dormantChapters: 4,
    }),
    threadView({
      id: 5, title: '旧照片', type: '支线', targetStartChapter: 1, targetEndChapter: 2, authorIntent: '照片背面有字',
      status: 'resolved',
      events: [{ id: 51, planId: 5, draftId: 8, type: 'resolved', evidence: '照片背面写着：别回头。', reason: '回收', chapterNumber: 2, chapterTitle: '雾钟', createdAt: '' }],
    }),
  ]
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let threads: NarrativeThreadView[]
let reviewCandidates: NarrativeThreadReviewCandidate[]
let plotSnapshot: PlotTreeSnapshot | null
let assignmentFail: boolean
let nextThreadId: number

const calls = (channel: string) => invoke.mock.calls.filter(call => call[0] === channel)

function makeIpc() {
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'generation:list') return []
    if (channel === 'db:plot-tree-read') return {
      writingLanguage: 'zh-CN', synopsis: { content: '' },
      blueprints: [1, 2, 3].map(chapterNumber => ({ chapterNumber, title: ['灰色的信', '雾钟', '雨夜车站'][chapterNumber - 1], purpose: '', keyEvents: '' })),
      finalizedChapters: [{ draftId: 7, chapterNumber: 1, title: '灰色的信', summary: '' }, { draftId: 8, chapterNumber: 2, title: '雾钟', summary: '' }],
      narrativeThreads: [], sourceRevision: REVISION, snapshot: plotSnapshot,
    }
    if (channel === 'db:plot-tree-clear') { plotSnapshot = null; return { success: true } }
    if (channel === 'db:narrative-thread-list') return threads
    if (channel === 'db:narrative-thread-review-candidates') return reviewCandidates
    if (channel === 'db:draft-list-all') {
      return [
        { id: 7, chapterNumber: 1, version: 1, status: 'finalized', chapterTitle: '灰色的信' },
        { id: 8, chapterNumber: 2, version: 1, status: 'finalized', chapterTitle: '雾钟' },
      ]
    }
    if (channel === 'db:blueprint-get-all') {
      return [
        { chapterNumber: 1, title: '灰色的信', purpose: '', keyEvents: '' },
        { chapterNumber: 2, title: '雾钟', purpose: '', keyEvents: '' },
        { chapterNumber: 3, title: '雨夜车站', purpose: '', keyEvents: '' },
      ]
    }
    if (channel === 'db:narrative-thread-plan-create') {
      const input = args[0] as Pick<NarrativeThreadView, 'title' | 'type' | 'targetStartChapter' | 'targetEndChapter' | 'authorIntent'>
      const created = threadView({ id: nextThreadId++, ...input, status: 'planned' })
      threads = [...threads, created]
      return { success: true }
    }
    if (channel === 'db:narrative-thread-plan-update') {
      const id = args[0] as number
      const input = args[1] as Pick<NarrativeThreadView, 'title' | 'type' | 'targetStartChapter' | 'targetEndChapter' | 'authorIntent'>
      threads = threads.map(item => item.id === id ? { ...item, ...input } : item)
      return { success: true }
    }
    if (channel === 'db:narrative-thread-plan-delete') {
      threads = threads.filter(item => item.id !== args[0])
      return { success: true }
    }
    if (channel === 'db:narrative-thread-event-confirm') {
      const input = args[0] as { planId: number; draftId: number; type: NarrativeThreadView['status']; evidence: string; reason: string }
      reviewCandidates = reviewCandidates.filter(candidate => !(candidate.planId === input.planId && candidate.draftId === input.draftId))
      threads = threads.map(item => item.id === input.planId
        ? {
          ...item,
          status: input.type,
          events: [...item.events, {
            id: nextThreadId++, planId: input.planId, draftId: input.draftId, type: input.type as never, evidence: input.evidence,
            reason: input.reason, chapterNumber: 1, chapterTitle: '灰色的信', createdAt: '',
          }],
        }
        : item)
      return { success: true }
    }
    if (channel === 'db:narrative-thread-assignment-set') {
      if (assignmentFail) return { success: false }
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
          assignments: (item.assignments ?? []).filter(assignment => assignment.chapterNumber !== chapter),
        }
        : item)
      return { success: true, threads }
    }
    throw new Error(`unexpected IPC ${channel}`)
  })
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: vi.fn(() => () => {}) } })
}

function normalize(value: string | null | undefined) {
  return (value ?? '').replace(/\s+/gu, ' ').trim()
}
const allButtons = (root: ParentNode = document) => [...root.querySelectorAll<HTMLButtonElement>('button')]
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
function clippedByInnerScroller(el: HTMLElement, root: HTMLElement) {
  for (let parent = el.parentElement; parent && parent !== root; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    if (style.overflowX === 'auto' || style.overflowX === 'scroll') return true
  }
  return false
}
function assertNoHorizontalOverflow(scroller: HTMLElement, width: number, label = 'mobile') {
  expect(scroller.scrollWidth, `${label} scrollWidth`).toBeLessThanOrEqual(scroller.clientWidth + 1)
  for (const el of scroller.querySelectorAll<HTMLElement>('*')) {
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    if (clippedByInnerScroller(el, scroller)) continue
    expect(rect.right, `${label} ${el.tagName}.${el.className} right`).toBeLessThanOrEqual(width + 0.5)
    expect(rect.left, `${label} ${el.tagName}.${el.className} left`).toBeGreaterThanOrEqual(-0.5)
  }
}
function assertTouchTargets(root: ParentNode, minHeight = 44) {
  for (const el of root.querySelectorAll<HTMLElement>('button, summary, a[href], input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), select, textarea')) {
    if (el.matches('[hidden], [aria-hidden="true"]')) continue
    if (el.closest('[hidden], [aria-hidden="true"]')) continue
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    const style = getComputedStyle(el)
    if (style.visibility === 'hidden' || style.display === 'none') continue
    const name = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.outerHTML).slice(0, 80)
    expect(rect.height, `${el.tagName}[${name}] height`).toBeGreaterThanOrEqual(minHeight - 0.5)
  }
}

async function mountPlot({ width, height, mobile, initialView = 'plans' }: { width: number; height: number; mobile: boolean; initialView?: 'plans' | 'plot-tree' }) {
  await page.viewport(width, height)
  await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([width, height]))
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  if (mobile) host.dataset.mobile = 'true'
  host.style.cssText = `width:${width}px;height:${height}px;display:flex;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StagePlot projectKey={session.projectPath} initialView={initialView} />))
}

function draftMeta(id: number, chapterNumber: number, status: 'draft' | 'finalized') {
  return { id, chapterNumber, version: 1, status, wordCount: 2400, source: 'write', chapterTitle: '', createdAt: '2026-12-17 20:00:00', updatedAt: '2026-12-18 20:00:00' }
}

beforeEach(() => {
  threads = seedThreads()
  reviewCandidates = []
  plotSnapshot = tree
  assignmentFail = false
  nextThreadId = 100
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  useLLMStore.setState({ loaded: true, models: [MODEL] as never, defaultModelId: 'm1' })
  useProjectStore.setState({
    currentProject: {
      id: session.projectId, path: session.projectPath, sessionLease: session.leaseId, name: '雨夜列车',
      novelConfig: { totalChapters: 24, wordsPerChapter: 3000 },
    } as unknown as ProjectData,
  })
  useStageStore.setState({
    sheet: null, focus: false, palette: null, writeRequest: null, closingTabId: null,
    work: {
      session,
      architecture: { premise: true, characters: true, worldbuilding: true, synopsis: true },
      blueprints: [
        { chapterNumber: 1, title: '灰色的信' }, { chapterNumber: 2, title: '雾钟' }, { chapterNumber: 3, title: '雨夜车站' },
      ],
    },
    spineFacts: session,
    chapterFacts: { session, byDraft: {} },
  })
  useDraftStore.setState({
    draftsByChapter: { 1: [draftMeta(7, 1, 'finalized')] } as never,
    dataProjectSession: session as never,
    loading: false,
  })
  setActiveProjectSessionContext(session)
  makeIpc()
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

describe('剧情与伏笔（390px 移动壳）', () => {
  it('390px 伏笔线索：按下一待写章分组、筛选 pills、卡片标签/路线/事件、AI 建议区、触控 ≥44 与无横向溢出', async () => {
    await mountPlot({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelectorAll('.pk-mplot-thread').length).toBeGreaterThan(0))
    await vi.waitFor(() => expect(host!.querySelector('.pk-mplot-summary')?.textContent).toContain('共 5 条'))
    const pageEl = host!.querySelector<HTMLElement>('.pk-mplot-page')!
    expect(host!.querySelector('.stage-plot-head')).toBeNull()
    expect(host!.querySelector('.stage-threads')).toBeNull()
    expect(pageEl.querySelector('.pk-mplot-title')?.textContent).toBe('剧情与伏笔')
    expect(pageEl.querySelector('.pk-mplot-eyebrow')?.textContent).toBe('作品资料')
    expect(pageEl.querySelector('.pk-mplot-desc')?.textContent).toContain('伏笔何时回收')

    // 视图分段：伏笔线索默认选中，剧情树可切换
    const segButtons = [...pageEl.querySelectorAll<HTMLButtonElement>('.pk-mplot-head .pi-seg-item')]
    expect(segButtons.map(el => normalize(el.textContent))).toEqual(['伏笔线索', '剧情树'])
    expect(segButtons[0].getAttribute('aria-pressed')).toBe('true')
    expect(react(segButtons[1])).toBe(false)
    for (const seg of segButtons) expect(rectOf(seg).height).toBeGreaterThanOrEqual(44)

    // 筛选 pills 与计数（按上游 thread 数据推导）
    const pills = [...pageEl.querySelectorAll<HTMLButtonElement>('.pk-mplot-pill')]
    expect(pills.map(el => normalize(el.textContent))).toEqual(['全部 5', '到期 3', '逾期 1', '伏笔 1'])
    expect(pills[0].getAttribute('aria-pressed')).toBe('true')
    for (const pill of pills) expect(rectOf(pill).height).toBeGreaterThanOrEqual(44)
    expect(pageEl.querySelector('.pk-mplot-summary')?.textContent).toContain('按下一待写章 第 2 章 排列 · 共 5 条')

    // 分组标题与顺序
    expect([...pageEl.querySelectorAll('.pk-mplot-group-title')].map(el => normalize(el.textContent))).toEqual([
      '第 2 章 · 本章线索（2）', '逾期（1）', '后续（1）',
    ])
    const done = pageEl.querySelector<HTMLDetailsElement>('.pk-mplot-done')!
    expect(normalize(done.querySelector('summary')?.textContent)).toBe('已回收 / 已放弃（1）')
    expect(done.open).toBe(false)
    expect(rectOf(done.querySelector('summary')!).height).toBeGreaterThanOrEqual(44)

    // 卡片 1：伏笔 · 到期 · 路线 · 已确认事件 · 延后痕迹 · 快捷动作
    const card1 = pageEl.querySelector<HTMLElement>('#narrative-plan-1')!
    expect(card1.querySelector('.pk-mplot-kind')?.textContent).toBe('伏笔')
    expect(card1.querySelector('.pk-mplot-kind')?.getAttribute('data-kind')).toBe('foreshadow')
    expect([...card1.querySelectorAll('.pk-mplot-chip')].map(el => normalize(el.textContent))).toEqual(['到期'])
    expect(card1.querySelector('.pk-mplot-thread-title')?.textContent).toBe('铜钥匙的去向')
    expect(card1.querySelector('.pk-mplot-thread-desc')?.textContent).toBe('钥匙能打开钟楼暗门')
    expect(card1.querySelector('.pk-mplot-note')?.textContent).toBe('伏笔 · 已埋设')
    expect(normalize(card1.querySelector('.pk-mplot-subnotes')?.textContent)).toContain('延到第 2 章 · 写第 1 章时延后')
    expect([...card1.querySelectorAll('.pk-mplot-route li')].map(el => normalize(el.textContent))).toEqual(['埋 · 第 1 章', '推', '解 · 第 2 章'])
    expect(card1.querySelector('.pk-mplot-route li')?.getAttribute('data-state')).toBe('done')
    expect(normalize(card1.querySelector('.pk-mplot-events')?.textContent)).toBe('第 1 章 · 已埋设 · 他把铜钥匙塞进鞋底。')
    expect(buttonByText(card1, '延后一章：铜钥匙的去向')?.textContent).toBe('延后一章')
    expect(buttonByText(card1, '延后三章：铜钥匙的去向')).toBeTruthy()
    expect(buttonByText(card1, '「铜钥匙的去向」的更多操作')?.getAttribute('aria-label')).toBe('「铜钥匙的去向」的更多操作')
    for (const button of card1.querySelectorAll('button')) expect(rectOf(button).height).toBeGreaterThanOrEqual(44)

    // 卡片 2：逾期警告
    const card2 = pageEl.querySelector<HTMLElement>('#narrative-plan-2')!
    expect(card2.querySelector('.pk-mplot-kind')?.textContent).toBe('支线')
    expect([...card2.querySelectorAll('.pk-mplot-chip')].map(el => normalize(el.textContent))).toEqual(['逾期'])
    expect(card2.querySelector('.pk-mplot-chip svg')).not.toBeNull()
    expect(normalize(card2.querySelector('.pk-mplot-note')?.textContent)).toBe('已过计划章节，还没有推进到位')
    expect(card2.querySelector('.pk-mplot-note')?.getAttribute('data-tone')).toBe('warn')
    expect(normalize(card2.querySelector('.pk-mplot-subnotes')?.textContent)).toContain('曾延到第 2 章 · 写第 1 章时延后')
    expect(card2.querySelector('.pk-mplot-quick-row')?.textContent).toContain('延后一章')

    // 卡片 3：指派本章（快捷动作是撤销）
    const card3 = pageEl.querySelector<HTMLElement>('#narrative-plan-3')!
    expect([...card3.querySelectorAll('.pk-mplot-chip')].map(el => normalize(el.textContent))).toEqual(['指派本章'])
    expect(buttonByText(card3, '撤销：林岚的身世')).toBeTruthy()

    // 卡片 4：后续 · 已沉寂 N 章 · 本章推进
    const card4 = pageEl.querySelector<HTMLElement>('#narrative-plan-4')!
    expect([...card4.querySelectorAll('.pk-mplot-chip')].map(el => normalize(el.textContent))).toEqual(['已沉寂 4 章'])
    expect(normalize(card4.querySelector('.pk-mplot-note')?.textContent)).toBe('已沉寂 4 章')
    expect(buttonByText(card4, '本章推进：雾钟的来历')?.textContent).toBe('本章推进')

    // 已回收 / 已放弃折叠区：展开后可见旧照片
    await click(done.querySelector('summary'))
    expect(done.open).toBe(true)
    expect(pageEl.querySelector('#narrative-plan-5 .pk-mplot-thread-title')?.textContent).toBe('旧照片')
    expect(normalize(pageEl.querySelector('#narrative-plan-5 .pk-mplot-events')?.textContent)).toBe('第 2 章 · 已解决 · 照片背面写着：别回头。')
    expect(pageEl.querySelector('#narrative-plan-5 .pk-mplot-quick-row')).toBeNull()
    expect(pageEl.querySelector('#narrative-plan-5 .pk-mplot-chip')).toBeNull()

    // AI 建议的伏笔区：两个选择器 + 建议按钮
    const aiSection = pageEl.querySelector<HTMLElement>('.pk-mplot-ai')!
    expect(aiSection.querySelector('.pk-mplot-h2')?.textContent).toBe('AI 建议的伏笔')
    const aiSelects = [...aiSection.querySelectorAll<HTMLSelectElement>('select')]
    expect(aiSelects).toHaveLength(2)
    expect(aiSelects[0].value).toBe('1')
    expect(aiSelects[1].value).toBe('m1')
    for (const select of aiSelects) expect(rectOf(select).height).toBeGreaterThanOrEqual(48)
    const suggest = buttonByText(aiSection, '根据蓝图建议伏笔')!
    expect(rectOf(suggest).height).toBeGreaterThanOrEqual(44)

    // 底部固定新建主线可见 + 全页无横向溢出 + 触控 ≥44
    const sticky = pageEl.querySelector<HTMLElement>('.pk-mplot-sticky')!
    expect(rectOf(sticky).bottom).toBeLessThanOrEqual(844.5)
    expect(rectOf(sticky).top).toBeGreaterThan(740)
    const newButton = buttonByText(sticky, '新建线索')!
    expect(rectOf(newButton).height).toBeGreaterThanOrEqual(48)
    expect(rectOf(newButton).width).toBeGreaterThan(330)
    assertNoHorizontalOverflow(pageEl, 390, 'plot-list')
    assertTouchTargets(pageEl)

    // 筛选切换
    await click(pills[2]) // 逾期 1
    await vi.waitFor(() => expect([...pageEl.querySelectorAll('.pk-mplot-group-title')].map(el => normalize(el.textContent))).toEqual(['逾期（1）']))
    expect(pageEl.querySelector('#narrative-plan-2')).not.toBeNull()
    expect(pageEl.querySelector('#narrative-plan-1')).toBeNull()
    expect(pageEl.querySelectorAll('.pk-mplot-pill')[2].getAttribute('aria-pressed')).toBe('true')
    assertNoHorizontalOverflow(pageEl, 390, 'plot-filter-overdue')

    await click(pills[3]) // 伏笔 1
    await vi.waitFor(() => expect([...pageEl.querySelectorAll('.pk-mplot-group-title')].map(el => normalize(el.textContent))).toEqual(['第 2 章 · 本章线索（1）']))
    expect(pageEl.querySelector('#narrative-plan-1')).not.toBeNull()
    expect(pageEl.querySelector('.pk-mplot-done')).toBeNull()

    await click(pills[1]) // 到期 3：本章线索 2 + 逾期 1
    await vi.waitFor(() => expect([...pageEl.querySelectorAll('.pk-mplot-group-title')].map(el => normalize(el.textContent))).toEqual(['第 2 章 · 本章线索（2）', '逾期（1）']))

    await click(pills[0]) // 全部 5
    await vi.waitFor(() => expect([...pageEl.querySelectorAll('.pk-mplot-group-title')].map(el => normalize(el.textContent))).toEqual(['第 2 章 · 本章线索（2）', '逾期（1）', '后续（1）']))
    expect(pageEl.querySelector('.pk-mplot-done')).not.toBeNull()
  })

  it('390px 新建/编辑线索（MobileSheet）：校验、类型快捷 chips、保存与取消', async () => {
    await mountPlot({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelector('.pk-mplot-summary')?.textContent).toContain('共 5 条'))
    const pageEl = host!.querySelector<HTMLElement>('.pk-mplot-page')!

    await clickButton('新建线索', pageEl.querySelector('.pk-mplot-sticky')!)
    const sheet = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pk-m-sheet.pk-mplot-sheet')
      expect(found).not.toBeNull()
      return found!
    })
    await vi.waitFor(() => expect(rectOf(sheet).bottom).toBeLessThanOrEqual(844.5))
    expect(sheet.getAttribute('role')).toBe('dialog')
    expect(sheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('新建线索')
    expect(sheet.querySelector('.pk-m-sheet-sub')?.textContent).toContain('记下埋设与回收的章节')
    expect(rectOf(sheet).left).toBeCloseTo(0, 0)
    expect(rectOf(sheet).right).toBeCloseTo(390, 0)
    expect(rectOf(sheet).height).toBeGreaterThan(700)

    const save = () => buttonByText(sheet.querySelector('.pk-m-sheet-foot')!, '保存线索') as HTMLButtonElement
    expect(save().disabled).toBe(true)
    expect(rectOf(save()).height).toBeGreaterThanOrEqual(44)
    expect(rectOf(buttonByText(sheet.querySelector('.pk-m-sheet-foot')!, '取消')!).height).toBeGreaterThanOrEqual(44)
    expect(normalize(sheet.textContent)).toContain('名称、类型和你的打算都要填；回收章不能早于埋设章。')

    const nameInput = page.getByRole('textbox', { name: /名称/ })
    const typeInput = page.getByRole('textbox', { name: /类型/ })
    const startInput = page.getByRole('spinbutton', { name: /埋设章/ })
    const endInput = page.getByRole('spinbutton', { name: /回收章/ })
    const intentInput = page.getByRole('textbox', { name: /你的打算/ })
    expect((nameInput.element() as HTMLInputElement).getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(getComputedStyle(nameInput.element()).fontSize).toBe('16px')

    // 类型快捷 chips（主线 / 支线 / 伏笔 / 人物）≥44px
    const chips = [...sheet.querySelectorAll<HTMLButtonElement>('.pk-mplot-type-chip')]
    expect(chips.map(el => normalize(el.textContent))).toEqual(['主线', '支线', '伏笔', '人物'])
    for (const chip of chips) expect(rectOf(chip).height).toBeGreaterThanOrEqual(44)

    await act(async () => nameInput.fill('灯塔下的密室'))
    await click(chips[2])
    expect(chips[2].getAttribute('aria-pressed')).toBe('true')
    expect((typeInput.element() as HTMLInputElement).value).toBe('伏笔')
    await act(async () => startInput.fill('2'))
    await act(async () => endInput.fill('1'))
    await act(async () => intentInput.fill('密室里有前任守塔人的日志'))
    expect(save().disabled).toBe(true) // 回收章 1 早于埋设章 2
    expect(normalize(sheet.textContent)).toContain('回收章不能早于埋设章')
    expect(getComputedStyle(intentInput.element()).fontSize).toBe('16px')
    expect(intentInput.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(100)

    await act(async () => endInput.fill('5'))
    await vi.waitFor(() => expect(save().disabled).toBe(false))
    expect(normalize(sheet.textContent)).not.toContain('名称、类型和你的打算都要填')
    assertNoHorizontalOverflow(sheet.querySelector<HTMLElement>('.pk-mplot-sheet-body')!, 390, 'plan-sheet')
    assertTouchTargets(sheet)

    await click(save())
    await vi.waitFor(() => expect(calls('db:narrative-thread-plan-create')).toHaveLength(1))
    expect(calls('db:narrative-thread-plan-create')[0]![1]).toEqual({
      title: '灯塔下的密室', type: '伏笔', targetStartChapter: 2, targetEndChapter: 5, authorIntent: '密室里有前任守塔人的日志',
    })
    expect(calls('db:narrative-thread-plan-create')[0]![2]).toBe(session.projectPath)
    await vi.waitFor(() => expect(document.querySelector('.pk-m-sheet')).toBeNull())
    await vi.waitFor(() => expect(pageEl.querySelectorAll('.pk-mplot-thread').length).toBeGreaterThanOrEqual(6))
    const createdCard = [...pageEl.querySelectorAll<HTMLElement>('.pk-mplot-thread')].find(el => el.textContent?.includes('灯塔下的密室'))!
    expect(createdCard).toBeTruthy()
    expect(createdCard.querySelector('.pk-mplot-kind')?.textContent).toBe('伏笔')
    expect(createdCard.querySelector('.pk-mplot-thread-desc')?.textContent).toBe('密室里有前任守塔人的日志')
    expect(buttonByText(createdCard, '本章推进：灯塔下的密室')).toBeTruthy()
    expect(normalize(pageEl.querySelector('.pk-mplot-summary')?.textContent)).toContain('共 6 条')
    expect([...pageEl.querySelectorAll('.pk-mplot-pill')].map(el => normalize(el.textContent))).toEqual(['全部 6', '到期 3', '逾期 1', '伏笔 2'])

    // 编辑线索：预填 + 保存更新（保留已确认事件）
    await click(pillsOf(pageEl).find(el => el.getAttribute('aria-label') === '「铜钥匙的去向」的更多操作'))
    const editMenu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="menu"]')
      expect(found).not.toBeNull()
      return found!
    })
    await clickButton('编辑线索', editMenu)
    const editSheet = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pk-m-sheet.pk-mplot-sheet')
      expect(found?.querySelector('.pk-m-sheet-title')?.textContent).toBe('编辑线索')
      return found!
    })
    expect((editSheet.querySelector<HTMLInputElement>('input')!).value).toBe('铜钥匙的去向')
    await act(async () => page.getByRole('textbox', { name: /名称/ }).fill('铜钥匙与暗门'))
    await clickButton('保存线索', editSheet.querySelector('.pk-m-sheet-foot')!)
    await vi.waitFor(() => expect(calls('db:narrative-thread-plan-update')).toHaveLength(1))
    expect(calls('db:narrative-thread-plan-update')[0]!.slice(1, 3)).toEqual([1, {
      title: '铜钥匙与暗门', type: '伏笔', targetStartChapter: 1, targetEndChapter: 2, authorIntent: '钥匙能打开钟楼暗门',
    }])
    await vi.waitFor(() => expect(document.querySelector('.pk-m-sheet')).toBeNull())
    await vi.waitFor(() => expect(pageEl.querySelector('#narrative-plan-1 .pk-mplot-thread-title')?.textContent).toBe('铜钥匙与暗门'))
    expect(pageEl.querySelector('#narrative-plan-1 .pk-mplot-events')?.textContent).toContain('他把铜钥匙塞进鞋底。')

    // 取消新建：不保存
    await clickButton('新建线索', pageEl.querySelector('.pk-mplot-sticky')!)
    const cancelSheet = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pk-m-sheet.pk-mplot-sheet')
      expect(found?.querySelector('.pk-m-sheet-title')?.textContent).toBe('新建线索')
      return found!
    })
    await act(async () => page.getByRole('textbox', { name: /名称/ }).fill('不保存的线索'))
    await clickButton('取消', cancelSheet.querySelector('.pk-m-sheet-foot')!)
    await vi.waitFor(() => expect(document.querySelector('.pk-m-sheet')).toBeNull())
    expect(calls('db:narrative-thread-plan-create')).toHaveLength(1)
    expect(pageEl.textContent).not.toContain('不保存的线索')
  })

  it('390px 确认已回收 / 记录定稿里的变化 / 删除线索危险确认', async () => {
    reviewCandidates = [{
      planId: 2, draftId: 7, chapterNumber: 1, threadTitle: '守塔人的旧伤', type: 'resolved',
      evidence: '伤口在雨里又裂开了。', reason: '旧伤在定稿中被提到。',
    }]
    await mountPlot({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelector('.pk-mplot-review')).not.toBeNull())
    const pageEl = host!.querySelector<HTMLElement>('.pk-mplot-page')!

    // 待确认回收：列表顶部提示 + 候选卡
    const review = pageEl.querySelector<HTMLElement>('.pk-mplot-review')!
    expect(review.getAttribute('aria-label')).toBe('审稿发现的回收')
    expect(normalize(review.querySelector('.pk-mplot-h2')?.textContent)).toBe('待确认回收 1')
    expect(normalize(review.textContent)).toContain('待确认 1')
    expect(normalize(review.textContent)).toContain('守塔人的旧伤')
    expect(normalize(review.textContent)).toContain('第 1 章审稿')
    expect(normalize(review.textContent)).toContain('伤口在雨里又裂开了。')
    expect(normalize(review.textContent)).toContain('理由：旧伤在定稿中被提到。')
    expect(review.compareDocumentPosition(pageEl.querySelector('.pk-mplot-group')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const confirmReview = buttonByText(review, '确认已回收')!
    expect(rectOf(confirmReview).height).toBeGreaterThanOrEqual(44)
    assertTouchTargets(review)

    await click(confirmReview)
    await vi.waitFor(() => expect(calls('db:narrative-thread-event-confirm')).toHaveLength(1))
    expect(calls('db:narrative-thread-event-confirm')[0]![1]).toEqual({
      planId: 2, draftId: 7, type: 'resolved', evidence: '伤口在雨里又裂开了。', reason: '旧伤在定稿中被提到。',
    })
    await vi.waitFor(() => expect(pageEl.querySelector('.pk-mplot-review')).toBeNull())
    await vi.waitFor(() => expect([...pageEl.querySelectorAll('.pk-mplot-group-title')].map(el => normalize(el.textContent))).toEqual(['第 2 章 · 本章线索（2）', '后续（1）']))
    const done = pageEl.querySelector<HTMLDetailsElement>('.pk-mplot-done')!
    expect(normalize(done.querySelector('summary')?.textContent)).toBe('已回收 / 已放弃（2）')
    await click(done.querySelector('summary'))
    const resolvedCard = [...done.querySelectorAll<HTMLElement>('.pk-mplot-thread')].find(el => el.textContent?.includes('守塔人的旧伤'))!
    expect(resolvedCard).toBeTruthy()
    expect(resolvedCard.querySelector('.pk-mplot-events')?.textContent).toContain('第 1 章 · 已解决 · 伤口在雨里又裂开了。')
    expect(resolvedCard.querySelector('.pk-mplot-chip')).toBeNull()
    expect(resolvedCard.querySelector('.pk-mplot-quick-row')).toBeNull()

    // 记录定稿里的变化（底部抽屉）：默认定稿章节、类型分段、原文/理由必填
    await click(pillsOf(pageEl).find(el => el.getAttribute('aria-label') === '「雾钟的来历」的更多操作'))
    const eventMenu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="menu"]')
      expect(found).not.toBeNull()
      return found!
    })
    expect([...eventMenu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(el => normalize(el.textContent))).toEqual(['编辑线索', '记录定稿里的变化', '删除线索…'])
    await clickButton('记录定稿里的变化', eventMenu)
    const eventSheet = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pk-m-sheet.pk-mplot-sheet')
      expect(found?.querySelector('.pk-m-sheet-title')?.textContent).toBe('记录定稿里的变化')
      return found!
    })
    await vi.waitFor(() => expect(rectOf(eventSheet).bottom).toBeLessThanOrEqual(844.5))
    expect(eventSheet.querySelector('.pk-m-sheet-sub')?.textContent).toBe('雾钟的来历')
    const draftSelect = eventSheet.querySelector<HTMLSelectElement>('select')!
    expect(draftSelect.value).toBe('7')
    expect(draftSelect.selectedOptions[0]?.textContent).toBe('第 1 章 · 定稿 v1')
    expect(rectOf(draftSelect).height).toBeGreaterThanOrEqual(48)
    const typeSegments = [...eventSheet.querySelectorAll<HTMLButtonElement>('.pi-seg-item')]
    expect(typeSegments.map(el => normalize(el.textContent))).toEqual(['埋设', '推进', '解决', '放弃'])
    expect(typeSegments[0].getAttribute('aria-pressed')).toBe('true')
    for (const seg of typeSegments) expect(rectOf(seg).height).toBeGreaterThanOrEqual(44)
    const record = () => buttonByText(eventSheet.querySelector('.pk-m-sheet-foot')!, '记入线索') as HTMLButtonElement
    expect(record().disabled).toBe(true)
    expect(rectOf(record()).height).toBeGreaterThanOrEqual(44)
    const aiFind = buttonByText(eventSheet, '让 AI 识别')!
    expect(rectOf(aiFind).height).toBeGreaterThanOrEqual(44)
    await click(typeSegments[1])
    expect(typeSegments[1].getAttribute('aria-pressed')).toBe('true')
    await act(async () => page.getByRole('textbox', { name: /定稿里的原文/ }).fill('雾钟在雨夜响了一下'))
    expect(record().disabled).toBe(true)
    await act(async () => page.getByRole('textbox', { name: /理由/ }).fill('引出钟声'))
    await vi.waitFor(() => expect(record().disabled).toBe(false))
    assertNoHorizontalOverflow(eventSheet.querySelector<HTMLElement>('.pk-mplot-sheet-body')!, 390, 'event-sheet')
    assertTouchTargets(eventSheet)
    await click(record())
    await vi.waitFor(() => expect(calls('db:narrative-thread-event-confirm')).toHaveLength(2))
    expect(calls('db:narrative-thread-event-confirm')[1]![1]).toEqual({
      planId: 4, draftId: 7, type: 'progressing', evidence: '雾钟在雨夜响了一下', reason: '引出钟声',
    })
    await vi.waitFor(() => expect(document.querySelector('.pk-m-sheet')).toBeNull())
    await vi.waitFor(() => expect(normalize(pageEl.querySelector('#narrative-plan-4 .pk-mplot-events')?.textContent)).toContain('第 1 章 · 推进中 · 雾钟在雨夜响了一下'))

    // 删除线索：危险确认 → 取消不删 → 确认删除并刷新
    await click(pillsOf(pageEl).find(el => el.getAttribute('aria-label') === '「雾钟的来历」的更多操作'))
    const deleteMenu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="menu"]')
      expect(found).not.toBeNull()
      return found!
    })
    await clickButton('删除线索…', deleteMenu)
    const confirm = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pi-dialog--marked')
      expect(found?.textContent).toContain('删除这条线索？')
      return found!
    })
    expect(confirm.textContent).toContain('会删除线索「雾钟的来历」和它已确认的 1 个定稿事件。写作时不再提醒它。')
    expect(rectOf(confirm).width).toBeLessThanOrEqual(390)
    expect(rectOf(buttonByText(confirm, '取消')!).height).toBeGreaterThanOrEqual(44)
    expect(rectOf(buttonByText(confirm, '删除线索')!).height).toBeGreaterThanOrEqual(44)
    await clickButton('取消', confirm)
    await vi.waitFor(() => expect(document.querySelector('.pi-dialog--marked')).toBeNull())
    expect(calls('db:narrative-thread-plan-delete')).toHaveLength(0)

    await click(pillsOf(pageEl).find(el => el.getAttribute('aria-label') === '「雾钟的来历」的更多操作'))
    const deleteMenu2 = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="menu"]')
      expect(found).not.toBeNull()
      return found!
    })
    await clickButton('删除线索…', deleteMenu2)
    const confirm2 = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pi-dialog--marked')
      expect(found?.textContent).toContain('删除这条线索？')
      return found!
    })
    await clickButton('删除线索', confirm2)
    await vi.waitFor(() => expect(calls('db:narrative-thread-plan-delete')).toHaveLength(1))
    expect(calls('db:narrative-thread-plan-delete')[0]![1]).toBe(4)
    await vi.waitFor(() => expect(pageEl.querySelector('#narrative-plan-4')).toBeNull())
    expect(normalize(pageEl.querySelector('.pk-mplot-summary')?.textContent)).toContain('共 4 条')
  })

  it('390px 快捷动作：延后一章 / 本章推进 / 撤销 复用既有 assignment 通道并刷新列表；失败行内提示', async () => {
    await mountPlot({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelector('.pk-mplot-summary')?.textContent).toContain('共 5 条'))
    const pageEl = host!.querySelector<HTMLElement>('.pk-mplot-page')!

    // 延后一章：到期线索（第 2 章）延到第 3 章 → 回列表刷新到「后续」，出现「本章推进」
    await clickButton('延后一章：铜钥匙的去向', pageEl.querySelector('#narrative-plan-1')!)
    await vi.waitFor(() => expect(calls('db:narrative-thread-assignment-set')).toHaveLength(1))
    expect(calls('db:narrative-thread-assignment-set')[0]![1]).toEqual({
      planId: 1, chapterNumber: 3, writingChapter: 2, kind: 'resolve', note: '写第 2 章时延后',
    })
    await vi.waitFor(() => expect([...pageEl.querySelectorAll('.pk-mplot-group-title')].map(el => normalize(el.textContent))).toEqual(['第 2 章 · 本章线索（1）', '逾期（1）', '后续（2）']))
    const moved = pageEl.querySelector<HTMLElement>('#narrative-plan-1')!
    expect(normalize(moved.querySelector('.pk-mplot-subnotes')?.textContent)).toContain('延到第 3 章 · 写第 2 章时延后')
    expect(moved.querySelector('.pk-mplot-chip')).toBeNull()
    expect(buttonByText(moved, '本章推进：铜钥匙的去向')).toBeTruthy()
    expect(buttonByText(moved, '延后一章：铜钥匙的去向')).toBeUndefined()

    // 本章推进：后续（in-window）线索 → 指派本章；再撤销
    await clickButton('本章推进：雾钟的来历', pageEl.querySelector('#narrative-plan-4')!)
    await vi.waitFor(() => expect(calls('db:narrative-thread-assignment-set')).toHaveLength(2))
    expect(calls('db:narrative-thread-assignment-set')[1]![1]).toEqual({
      planId: 4, chapterNumber: 2, writingChapter: 2, kind: 'advance', note: '写第 2 章前指定本章推进',
    })
    await vi.waitFor(() => expect([...pageEl.querySelector('#narrative-plan-4')!.querySelectorAll('.pk-mplot-chip')].map(el => normalize(el.textContent))).toEqual(['指派本章', '已沉寂 4 章']))
    const undo = await vi.waitFor(() => {
      const found = buttonByText(pageEl.querySelector('#narrative-plan-4')!, '撤销：雾钟的来历')
      expect(found).toBeTruthy()
      return found!
    })
    expect(rectOf(undo).height).toBeGreaterThanOrEqual(44)
    await click(undo)
    await vi.waitFor(() => expect(calls('db:narrative-thread-assignment-remove')).toHaveLength(1))
    expect(calls('db:narrative-thread-assignment-remove')[0]!.slice(1, 4)).toEqual([4, 2, null])
    await vi.waitFor(() => expect(buttonByText(pageEl.querySelector('#narrative-plan-4')!, '本章推进：雾钟的来历')).toBeTruthy())

    // 失败：保留原卡片并显示行内错误
    assignmentFail = true
    await clickButton('本章推进：铜钥匙的去向', pageEl.querySelector('#narrative-plan-1')!)
    const alert = await vi.waitFor(() => {
      const found = pageEl.querySelector<HTMLElement>('.pk-mplot-error[role="alert"]')
      expect(found?.textContent?.trim()).toBeTruthy()
      return found!
    })
    expect(alert.textContent).toContain('没能指定，再点一次试试')
    expect(pageEl.querySelector('#narrative-plan-1')).not.toBeNull()
    expect(buttonByText(pageEl.querySelector('#narrative-plan-1')!, '本章推进：铜钥匙的去向')).toBeTruthy()
  })

  it('390px 剧情树 view：只读快照、表格横向滚动不撑破页面、事件详情与清除危险确认', async () => {
    await mountPlot({ width: 390, height: 844, mobile: true })
    await vi.waitFor(() => expect(host!.querySelector('.pk-mplot-summary')?.textContent).toContain('共 5 条'))
    const pageEl = host!.querySelector<HTMLElement>('.pk-mplot-page')!
    await clickButton('剧情树', pageEl.querySelector('.pk-mplot-head')!)
    await vi.waitFor(() => expect(pageEl.querySelector('table[aria-label="剧情树"]')).not.toBeNull())

    expect(normalize(pageEl.querySelector('.stage-plot-note')?.textContent)).toContain('只读快照')
    expect(normalize(pageEl.querySelector('.stage-plot-note')?.textContent)).toContain('不参与写作')
    const modelSelect = pageEl.querySelector<HTMLSelectElement>('.stage-plot-model')!
    expect(modelSelect.getAttribute('aria-label')).toBe('本次整理用的模型')
    expect(rectOf(modelSelect).height).toBeGreaterThanOrEqual(48)
    expect(buttonByText(pageEl, '刷新剧情树')).toBeTruthy()
    expect(buttonByText(pageEl, '刷新剧情树')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(rectOf(buttonByText(pageEl, '剧情树的更多操作')!).height).toBeGreaterThanOrEqual(44)

    // 表格在自身容器内横向滚动，页面不横向溢出；左列固定
    const wrap = pageEl.querySelector<HTMLElement>('.stage-plot-grid-wrap')!
    expect(wrap.scrollWidth).toBeGreaterThan(wrap.clientWidth)
    expect(rectOf(wrap).right).toBeLessThanOrEqual(390.5)
    const corner = pageEl.querySelector<HTMLElement>('.stage-plot-corner')!
    expect(getComputedStyle(corner).position).toBe('sticky')
    assertNoHorizontalOverflow(pageEl, 390, 'plot-tree')

    // 事件详情 + 打开来源
    await clickButton('林舟收到一封没有署名的灰色信', pageEl)
    const detail = await vi.waitFor(() => {
      const found = pageEl.querySelector<HTMLElement>('.stage-plot-detail')
      expect(found?.textContent).toContain('主线 · 第 1 章 · 已定稿发生')
      return found!
    })
    expect(detail.querySelector('h3')?.textContent).toBe('林舟收到一封没有署名的灰色信')
    const sourceButton = buttonByText(detail, '打开来源：第 1 章定稿')!
    expect(rectOf(sourceButton).height).toBeGreaterThanOrEqual(44)
    assertNoHorizontalOverflow(pageEl, 390, 'plot-tree-detail')

    // 清除剧情树：危险确认 → 取消不删 → 确认清除并显示空状态
    await clickButton('剧情树的更多操作', pageEl)
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="menu"]')
      expect(found).not.toBeNull()
      return found!
    })
    expect([...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(el => normalize(el.textContent))).toEqual(['查看整理记录', '清除剧情树…'])
    for (const item of menu.querySelectorAll<HTMLElement>('[role="menuitem"]')) expect(rectOf(item).height).toBeGreaterThanOrEqual(44)
    await clickButton('清除剧情树…', menu)
    const confirm = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pi-dialog--marked')
      expect(found?.textContent).toContain('清除剧情树？')
      return found!
    })
    expect(rectOf(confirm).width).toBeLessThanOrEqual(390)
    expect(rectOf(buttonByText(confirm, '取消')!).height).toBeGreaterThanOrEqual(44)
    expect(rectOf(buttonByText(confirm, '清除剧情树')!).height).toBeGreaterThanOrEqual(44)
    await clickButton('取消', confirm)
    await vi.waitFor(() => expect(document.querySelector('.pi-dialog--marked')).toBeNull())
    expect(calls('db:plot-tree-clear')).toHaveLength(0)

    await clickButton('剧情树的更多操作', pageEl)
    const menu2 = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="menu"]')
      expect(found).not.toBeNull()
      return found!
    })
    await clickButton('清除剧情树…', menu2)
    const confirm2 = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pi-dialog--marked')
      expect(found?.textContent).toContain('清除剧情树？')
      return found!
    })
    await clickButton('清除剧情树', confirm2)
    await vi.waitFor(() => expect(calls('db:plot-tree-clear')).toHaveLength(1))
    await vi.waitFor(() => expect(pageEl.textContent).toContain('还没有剧情树'))
    expect(pageEl.querySelector('table[aria-label="剧情树"]')).toBeNull()
    assertNoHorizontalOverflow(pageEl, 390, 'plot-tree-empty')
  })

  it('1280px 桌面剧情与伏笔零回归：不写 data-mobile、无 .pk-mplot 节点，保留桌面头/双栏线索/新建对话框与剧情树；900px 窄桌面同样走桌面', async () => {
    await mountPlot({ width: 1280, height: 800, mobile: false })
    await vi.waitFor(() => expect(host!.querySelectorAll('.stage-thread').length).toBeGreaterThan(0))
    expect(host!.dataset.mobile).toBeUndefined()
    expect(host!.querySelector('.pk-mplot')).toBeNull()
    expect(host!.querySelector('.pk-mplot-page')).toBeNull()
    expect(host!.querySelector('.pk-mplot-thread')).toBeNull()
    expect(host!.querySelector('.pk-mplot-pill')).toBeNull()
    expect(host!.querySelector('.pk-mplot-body')).toBeNull()
    expect(host!.querySelector('.pk-mplot-sheet')).toBeNull()
    expect(host!.querySelector('.stage-plot-head .stage-plot-title')?.textContent).toBe('剧情与伏笔')
    const desktopSeg = [...host!.querySelectorAll<HTMLButtonElement>('.stage-plot-head .pi-seg-item')]
    expect(desktopSeg.map(el => normalize(el.textContent))).toEqual(['剧情树', '伏笔线索'])
    expect(desktopSeg[1].getAttribute('aria-pressed')).toBe('true')
    expect(host!.querySelectorAll('.stage-thread')).toHaveLength(5)
    expect(host!.querySelector('.stage-threads-plans .stage-thread-list')).not.toBeNull()
    expect(host!.querySelector('.stage-threads-side')).not.toBeNull()
    expect(normalize(host!.querySelector('.stage-threads-head .stage-plot-h2')?.textContent)).toBe('线索计划 5 条')
    expect(host!.querySelector('.stage-thread-route')).not.toBeNull()

    // 桌面新建线索仍走原 InkDialog 表单（不是 MobileSheet）
    await clickButton('新建线索', host!.querySelector('.stage-threads-head')!)
    const dialog = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pi-dialog')
      expect(found).not.toBeNull()
      return found!
    })
    expect(dialog.querySelector('.stage-threads-plan-form')).not.toBeNull()
    expect(dialog.querySelector('.pk-mplot-form')).toBeNull()
    expect(document.querySelector('.pk-m-sheet')).toBeNull()
    expect(normalize(dialog.textContent)).toContain('名称')
    await clickButton('取消', dialog)
    await vi.waitFor(() => expect(document.querySelector('.pi-dialog')).toBeNull())

    // 桌面剧情树
    await click(desktopSeg[0])
    await vi.waitFor(() => expect(host!.querySelector('table[aria-label="剧情树"]')).not.toBeNull())
    expect(host!.querySelector('.pk-mplot .stage-plot-grid-wrap')).toBeNull()

    // 900px 窄桌面（无 data-mobile）仍为桌面分支
    await act(async () => root!.unmount())
    host!.remove()
    await mountPlot({ width: 900, height: 800, mobile: false })
    await vi.waitFor(() => expect(host!.querySelectorAll('.stage-thread').length).toBeGreaterThan(0))
    expect(host!.dataset.mobile).toBeUndefined()
    expect(host!.querySelector('.pk-mplot')).toBeNull()
    expect(host!.querySelector('.stage-plot-head')).not.toBeNull()
    expect(host!.querySelector('.stage-threads')).not.toBeNull()
  })
})

function react(el: HTMLButtonElement) {
  return el.getAttribute('aria-pressed') === 'true'
}
function pillsOf(pageEl: HTMLElement) {
  return [...pageEl.querySelectorAll<HTMLButtonElement>('.pk-mplot-thread-head button')]
}
