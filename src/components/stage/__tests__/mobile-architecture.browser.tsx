/* eslint-disable react-refresh/only-export-components -- 测试文件里的本地辅助组件不需要 Fast Refresh */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../stage.css'
import '../../../styles/mobile.css'
import type { CharacterContinuityView, ContinuityNode, ContinuityProvenance } from '../../../shared/character-continuity'
import type { FinalizedRelationLine, PendingFinalizedCharacterStateCandidate, PendingFinalizedRelationCandidate } from '../../../shared/finalized-continuity'
import type { NovelConfig, ProjectData } from '../../../shared/ipc-channels'
import { renderPlotOutlineSynopsis } from '../../../shared/plot-outline-contract'
import { synopsisFactsFingerprint } from '../../../shared/plot-outline-checkpoint'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { useDailyGoalStore } from '../../../stores/daily-goal-store'
import { useDraftStore } from '../../../stores/draft-store'
import { EMPTY_CARD, EMPTY_STATE, useCharacterStore, type CharacterCard } from '../../../stores/character-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import ArchFileViewer from '../../editor/ArchFileViewer'
import StageArchitecture from '../architecture/StageArchitecture'
import StageCharacters from '../characters/StageCharacters'
import StageSetup from '../setup/StageSetup'
import StageShell from '../StageShell'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useDailyGoalStore, useDraftStore, useEditorStore, useLayoutStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore, useWorkflowStore, useCharacterStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const PATH = 'C:\\novels\\lighthouse'
const SESSION = Object.freeze({ projectId: 'lighthouse', leaseId: 'lease-1', projectPath: PATH })
const PREMISE = '暴雨封锁渡口的那一夜，刑警林岚被迫回到北堤灯塔，发现父亲留下的雾钟每晚报时，比往常早了一刻，而塔门上的封条还是三十年前父亲亲手贴上的。'
const OUTLINE_LONG = '## 第1章：雾钟\n林岚回到北堤，第一次巡塔。\n\n## 第2章：旧站\n守塔人说出沉船的名字。'
const WORLD_LONG = '北堤孤悬海上，白色灯塔内有七十二级螺旋台阶；雾钟只在涨潮前敲响。The lighthouse keeper keeps a very long English note at https://example.com/lighthouse/rules/very-long-path-segment-without-spaces-to-verify-wrapping.'

const BLANK_CONFIG: Partial<NovelConfig> = {
  coreOutline: '', genre: '', subGenre: '', targetAudience: '', totalChapters: 24, wordsPerChapter: 3000,
  worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '', writingStyle: '', referenceWorks: '',
  narrativePOV: 'third_limited', plotStructure: 'three_act', writingLanguage: 'zh-CN',
}

const DERIVED_SOURCE = { draftId: 7, finalizationId: 'f-7', chapterNumber: 7, contentHash: 'c'.repeat(64) }
const AUTHOR: ContinuityProvenance = { kind: 'author', operationId: 'op-1' }
const DERIVED: ContinuityProvenance = { kind: 'derived', source: DERIVED_SOURCE }

const linlan: CharacterCard = {
  ...EMPTY_CARD, characterId: 'c-linlan', name: '林岚', role: 'protagonist', gender: '女', age: '29',
  appearance: '瘦高，常穿深色风衣，左手有一道旧疤。',
  personality: '克制、固执，习惯先查档案再信人。',
  background: '档案修复师，离开省城三年后回到北堤，接手父亲留下的灯塔。',
  abilities: '过目不忘，能从潮汐表和旧剪报里拼出时间线。',
  motivation: '查清父亲在三十年前那个雾夜失踪的真相',
  relationships: '沈砚：师徒（旧港灯塔）',
  arc: '从回避过去到主动守钟。',
  notes: '【第3章必现】提到雾钟的规矩',
  currentState: {
    ...EMPTY_STATE, location: '北堤灯塔', physicalState: '疲惫但清醒', updatedAtChapter: 4,
    provenance: { location: { kind: 'author', chapterNumber: 4 }, physicalState: DERIVED },
  },
}
const shenyan: CharacterCard = {
  ...EMPTY_CARD, characterId: 'c-shenyan', name: '沈砚', role: 'supporting', gender: '男', age: '54',
  background: '守塔人，三十年前沉船事件的唯一知情者。', relationships: '林岚：师徒（旧港灯塔）',
}
const longName: CharacterCard = {
  ...EMPTY_CARD, characterId: 'c-long', role: 'minor', gender: '女', age: '19',
  name: 'The Extraordinarily Long-Named Lighthouse Keeper’s Apprentice from the Northern Pier',
  background: 'A very long English background with a URL https://example.com/characters/very-long-segment-without-spaces-abcdefghijklmnopqrstuvwxyz to verify wrapping inside cast cards.',
}

const relationLine: FinalizedRelationLine = {
  candidateKey: 'fcs-relation:line', source: { draftId: 7, finalizationId: 'f-7', chapterNumber: 7, contentHash: 'h' },
  sourceId: 'c-linlan', sourceName: '林岚', targetId: 'c-shenyan', targetName: '沈砚', value: '恩断义绝',
  evidence: { start: 3, end: 22, text: '林岚当众折断师门信物，与沈砚恩断义绝。' }, authorRelations: ['师徒'],
  adoptable: true, recordedOn: [],
}
const suggestionRelation: PendingFinalizedRelationCandidate = {
  ...relationLine, candidateKey: 'fcs-relation:1', value: '决裂',
  source: { ...relationLine.source, chapterNumber: 8 },
  authorRelations: ['师徒，彼此信任了很长一段时间 with a very long English relation label to verify wrapping'],
}
const stateCandidate = (key: string, field: PendingFinalizedCharacterStateCandidate['field'], value: string): PendingFinalizedCharacterStateCandidate => ({
  candidateKey: key, characterId: 'c-linlan', characterName: '林岚', displayName: '林岚', selectionKey: `state:${key}`,
  field, value, reason: 'author-protected', expectedFieldRevision: 3, expectedFieldValueHash: 'b'.repeat(64),
  source: { draftId: 7, finalizationId: 'final-7', chapterNumber: 7, contentHash: 'c'.repeat(64) },
})

type TimelineFixture = Pick<CharacterContinuityView, 'nodes' | 'chapterRange'> & Partial<Pick<CharacterContinuityView, 'relations' | 'unfinalizedChapters'>>

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let core: Record<string, unknown>
let partial: Record<string, unknown> | null
let rosterStatus: 'empty' | 'ready'
let timeline: TimelineFixture | Error
let pendingStates: PendingFinalizedCharacterStateCandidate[]
let relationCandidates: PendingFinalizedRelationCandidate[]
let pendingDecisions: number
let relationDecisions: Array<{ candidateKey: string; decision: string }>
let stateDecisions: Array<{ candidateKey: string; decision: string }>
let store: {
  saveAll: ReturnType<typeof vi.fn>
  deleteCharacter: ReturnType<typeof vi.fn>
  load: ReturnType<typeof vi.fn>
}

function buildTimelineNodes(): ContinuityNode[] {
  let order = 0
  const base = (value: string, effectiveChapter: number, provenance: ContinuityProvenance) => {
    order += 1
    return { eventId: `e${order}`, subjectId: linlan.characterId!, subjectName: '林岚', value, effectiveChapter, provenance, draftId: null, seq: order, quote: null }
  }
  const stateNode = (value: string, chapter: number, provenance: ContinuityProvenance, quote: string | null = null): ContinuityNode =>
    ({ ...base(value, chapter, provenance), aspect: 'location', quote: quote === null ? null : { start: 0, end: quote.length, text: quote } })
  const relationNode = (value: string, chapter: number, relationshipId: string): ContinuityNode =>
    ({ ...base(value, chapter, AUTHOR), aspect: 'relation', targetId: shenyan.characterId!, targetName: '沈砚', relationshipId })
  return [
    stateNode('旧站', 7, DERIVED, '她走回旧站。'),
    relationNode('彼此信任', 4, 'rel-1'),
    stateNode('北塔', 3, AUTHOR),
  ]
}

function defaultTimeline(): TimelineFixture {
  return { nodes: buildTimelineNodes(), chapterRange: { next: 8, last: 20 }, relations: [relationLine], unfinalizedChapters: [] }
}

function ipcReply(channel: string, args: unknown[]): unknown {
  if (channel === 'db:project-core-get') return core
  if (channel === 'fs:read-json') return partial ? { success: true, data: partial } : { success: false, error: 'not found' }
  if (channel === 'db:character-roster-read') {
    return { schemaVersion: 1, revision: 1, migrationState: 'ready', status: rosterStatus, entries: [], renderedMarkdown: '# 角色名单\n\n林岚、沈砚', projectionHash: 'p', factHash: 'f' }
  }
  if (channel === 'generation:list') return []
  if (channel === 'generation:read-context') return null
  if (channel === 'generation:read-visible-composition') return null
  if (channel === 'config:get') return { outlineTargetUnits: 300 }
  if (channel === 'config:set') return { success: true }
  if (channel === 'db:project-core-update') {
    Object.assign(core, args[0] as Record<string, unknown>)
    return { success: true }
  }
  if (channel === 'db:character-continuity-timeline') {
    if (timeline instanceof Error) throw timeline
    return { relations: [], unfinalizedChapters: [], ...timeline }
  }
  if (channel === 'character-avatar:read-batch') return { success: true, avatars: [] }
  if (channel === 'finalized-character:list-relation-candidates') return relationCandidates
  if (channel === 'finalized-character:decide-relation-candidate') {
    const request = args[0] as { candidateKey: string; decision: string }
    relationDecisions.push(request)
    relationCandidates = relationCandidates.filter(candidate => candidate.candidateKey !== request.candidateKey)
    return { decision: request.decision, request }
  }
  if (channel === 'character-proposal:list-pending-finalized') {
    return Array.from({ length: pendingDecisions }, (_, index) => ({
      proposalBatchId: `cpb-${index}`, revision: 1, finalizationId: `final-${index}`, chapterNumber: 7, characterNames: ['灰棉袄女子'],
    }))
  }
  if (channel === 'finalized-character:list-state-candidates') {
    return pendingStates.map(candidate => ({
      draftId: candidate.source.draftId, candidateKey: candidate.candidateKey, finalizationId: candidate.source.finalizationId,
      characterId: candidate.characterId, characterName: candidate.characterName, field: candidate.field,
    }))
  }
  if (channel === 'finalized-character:read-state-candidate') {
    const { candidateKey } = args[0] as { candidateKey: string }
    return pendingStates.find(candidate => candidate.candidateKey === candidateKey) ?? null
  }
  if (channel === 'finalized-character:decide-state-candidate') {
    const request = args[0] as { candidateKey: string; decision: string }
    stateDecisions.push(request)
    if (request.decision === 'accept') pendingStates = pendingStates.filter(candidate => candidate.candidateKey !== request.candidateKey)
    return { candidateKey: request.candidateKey, operationId: 'decision', payloadHash: 'd'.repeat(64), decision: request.decision, idempotent: false }
  }
  if (channel === 'update:get-state') return { status: 'disabled', currentVersion: '1.2.2', isReminderDeferred: false }
  if (channel === 'project:overview-current') return { state: 'unavailable' }
  if (channel === 'chapter:trash-list') return { success: true, entries: [], damaged: [] }
  if (channel === 'chapter:list-incomplete-deletions') return { success: true, operations: [] }
  if (channel === 'writing-stats:read') return { today: '2026-12-18', recent: [] }
  if (channel === 'llm:list-models') return useLLMStore.getState().models
  if (channel === 'db:draft-list-all') return []
  if (channel.endsWith('-list') || channel.endsWith('get-all') || channel.endsWith('-get-all')) return []
  return { success: true }
}

function setProject(config: Partial<NovelConfig> = {}) {
  setActiveProjectSessionContext(SESSION)
  useProjectStore.setState({
    currentProject: { id: 'lighthouse', sessionLease: 'lease-1', name: '灯塔', path: PATH, novelConfig: { ...BLANK_CONFIG, ...config } } as unknown as ProjectData,
    saveProject: vi.fn(async () => true),
  } as never)
}

function seedPartialOutline() {
  const body = Array.from({ length: 16 }, (_, index) => index + 1)
    .map(n => `## 第${n}章：第${n}盏灯\n林岚在第${n}站认出一位失踪者的座位。`).join('\n\n')
  core = { ...core, synopsis: renderPlotOutlineSynopsis(body, 16, { totalChapters: 24, writingLanguage: 'zh-CN' }) }
  partial = {
    synopsis_result: body, synopsis_incomplete: false, synopsis_covered_to: 16, synopsis_range: { from: 11, to: 16 },
    synopsis_facts_fingerprint: 'stored-inputs', synopsis_db_hash: synopsisFactsFingerprint([core.synopsis as string]),
  }
}

beforeEach(() => {
  core = { premise: '', worldbuilding: '', synopsis: '', totalChapters: 24, writingLanguage: 'zh-CN' }
  partial = null
  rosterStatus = 'ready'
  timeline = defaultTimeline()
  pendingStates = [stateCandidate('s-location', 'location', '码头仓库')]
  relationCandidates = [suggestionRelation, { ...suggestionRelation, candidateKey: 'fcs-relation:2', value: '反目成仇', source: { ...suggestionRelation.source, chapterNumber: 9 } }]
  pendingDecisions = 1
  relationDecisions = []
  stateDecisions = []
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => ipcReply(channel, args))
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => undefined } })
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  useLLMStore.setState({
    loaded: true, defaultModelId: 'model',
    models: [{ id: 'model', name: 'Fixture', provider: 'deepseek', protocol: 'openai', modelName: 'fixture', apiKey: 'k', baseUrl: 'https://fixture.example/v1', temperature: 0.7, maxTokens: 4096, purposes: ['generation'] } as never],
  })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useStageStore.setState({
    sheet: null, focus: false, palette: null, work: null, spineFacts: null, chapterFacts: null, proseFind: null,
    writeRequest: null, chapterRequest: null, postProcessRequest: null, selectionRequest: null,
  } as never)
  useDraftStore.setState({ draftsByChapter: {}, dataProjectSession: null, loading: false })
  useDailyGoalStore.setState({ saved: 0, pending: null, failed: false, loaded: null })
  useWorkflowStore.setState({
    activeRuns: [], history: [], waitingRuns: {}, globalLogs: [],
    startWorkflow: vi.fn(async () => 'r1'), getResourceConflict: () => null,
  } as never)
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: false, settingsSection: 'llm', addModelRequested: false, exportOpen: false, newProjectOpen: false, importNovelOpen: false })
  setProject({ genre: '悬疑', targetAudience: '全龄', totalChapters: 24, coreOutline: '暴雨封锁渡口的那一夜，刑警林岚被迫回到北堤灯塔，发现父亲留下的雾钟每晚报时，比往常早了一刻。' })
  store = { saveAll: vi.fn(async () => undefined), deleteCharacter: vi.fn(async () => true), load: vi.fn(async () => undefined) }
  useCharacterStore.setState({
    characters: [linlan, shenyan, longName], dataProjectKey: PATH, dataProjectSession: SESSION, loadingProjectKey: null, lastError: null,
    identityBusy: false, saving: false, selectedId: linlan.characterId, rosterRevision: 1, rosterLoads: 0, ...store,
  } as never)
})

async function unmount() {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.querySelectorAll('.pi-menu').forEach(node => node.remove())
}

afterEach(async () => {
  await unmount()
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  await page.viewport(1280, 900)
  vi.restoreAllMocks()
})

async function mount(element: ReactElement, width: number, options: { mobile?: boolean; height?: number } = {}) {
  const mobile = options.mobile ?? width <= 820
  const height = options.height ?? (mobile ? 844 : 900)
  await page.viewport(width, height)
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  if (mobile) host.dataset.mobile = 'true'
  host.style.cssText = `width:${width}px;height:${height}px;display:flex;flex-direction:column;overflow:hidden;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(element))
}

const q = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = host!) => scope.querySelector<T>(selector)
const qa = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = host!) => [...scope.querySelectorAll<T>(selector)]

const buttonByText = (name: string | RegExp, scope: ParentNode = host!) => [...scope.querySelectorAll<HTMLButtonElement>('button')]
  .find(button => typeof name === 'string' ? button.textContent?.trim() === name : name.test(button.textContent?.trim() ?? ''))
const buttonByLabel = (name: string | RegExp, scope: ParentNode = host!) => [...scope.querySelectorAll<HTMLButtonElement>('button')]
  .find(button => typeof name === 'string' ? button.getAttribute('aria-label') === name : name.test(button.getAttribute('aria-label') ?? ''))

async function click(element: Element | null | undefined, label = 'target') {
  expect(element, `要点击的 ${label} 存在`).toBeTruthy()
  await act(async () => { (element as HTMLElement).click() })
}

async function fill(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null | undefined, value: string) {
  expect(element, '要填写的控件存在').toBeTruthy()
  await act(async () => {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value)
    element!.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

const isVisible = (el: HTMLElement) => {
  const rect = el.getBoundingClientRect()
  const style = getComputedStyle(el)
  return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
}

/** 容器及内部滚动区不能有横向滚动（scrollWidth <= clientWidth + 1） */
function expectNoHorizontalOverflow(scope: HTMLElement, label: string) {
  const scrollers = [scope, ...scope.querySelectorAll<HTMLElement>('*')].filter((node, index) => {
    if (!isVisible(node)) return false
    if (node.closest('.stage-visually-hidden') || node.classList.contains('stage-visually-hidden')) return false
    // 移动编辑器键盘快捷条（D3-5 KeyboardAccessoryBar）本身是横向滑动条，不属于页面溢出
    if (node.classList.contains('pk-me-acc-scroll')) return false
    if (index === 0) return true
    return ['auto', 'scroll', 'hidden'].includes(getComputedStyle(node).overflowX)
  })
  const overflow: string[] = []
  for (const node of scrollers) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const cls = typeof node.className === 'string' ? node.className.slice(0, 50) : ''
      overflow.push(`${node.tagName.toLowerCase()}.${cls} ${node.scrollWidth}>${node.clientWidth}`)
    }
  }
  expect(overflow, `${label} 出现横向滚动`).toEqual([])
}

/** 可见元素不越过容器左右边界（抓被 overflow:hidden 裁掉的越界子元素） */
function expectFits(scope: HTMLElement, label: string) {
  const box = scope.getBoundingClientRect()
  const offenders: string[] = []
  for (const node of scope.querySelectorAll<HTMLElement>('*')) {
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    if (style.position === 'fixed' || style.position === 'absolute') continue
    if (node.classList.contains('stage-visually-hidden') || node.closest('.stage-visually-hidden')) continue
    if (node.closest('.pk-me-acc-scroll')) continue
    const rect = node.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) continue
    if (rect.right > box.right + 1 || rect.left < box.left - 1) {
      const cls = typeof node.className === 'string' ? node.className.slice(0, 50) : ''
      offenders.push(`${node.tagName.toLowerCase()}.${cls}「${(node.textContent ?? '').trim().slice(0, 20)}」[${rect.left.toFixed(1)}, ${rect.right.toFixed(1)}]`)
    }
  }
  expect(offenders, `${label} 内元素横向越界（容器 [${box.left.toFixed(1)}, ${box.right.toFixed(1)}]）`).toEqual([])
}

/** 可见可点控件高度 ≥44px，按钮文字不横向/纵向截断 */
function expectTouchControls(scope: HTMLElement, label: string) {
  const controls = [...scope.querySelectorAll<HTMLElement>('button, select, input:not([type="checkbox"]):not([type="radio"]), textarea')]
    .filter(control => isVisible(control) && !control.closest('.stage-visually-hidden'))
  expect(controls.length, `${label} 有可操作控件`).toBeGreaterThan(0)
  const tooShort: string[] = []
  const clipped: string[] = []
  for (const control of controls) {
    const rect = control.getBoundingClientRect()
    const name = (control.getAttribute('aria-label') ?? control.textContent ?? control.getAttribute('placeholder') ?? control.tagName).trim().slice(0, 28)
    if (rect.height < 43.5) tooShort.push(`${control.tagName.toLowerCase()}「${name}」${rect.height.toFixed(1)}px`)
    if (control instanceof HTMLButtonElement && (control.scrollWidth > control.clientWidth + 1 || control.scrollHeight > control.clientHeight + 1)) {
      clipped.push(`「${name}」${control.scrollWidth}x${control.scrollHeight} > ${control.clientWidth}x${control.clientHeight}`)
    }
  }
  expect(tooShort, `${label} 控件高度不足 44px`).toEqual([])
  expect(clipped, `${label} 按钮内容被截断`).toEqual([])
}

function expectDialogFits(label: string) {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
  expect(dialog, `${label} 弹层存在`).not.toBeNull()
  const rect = dialog!.getBoundingClientRect()
  expect(rect.left, `${label} 弹层左边`).toBeGreaterThanOrEqual(0)
  expect(rect.right, `${label} 弹层右边`).toBeLessThanOrEqual(window.innerWidth + 0.5)
  expectNoHorizontalOverflow(dialog!, `${label} 弹层`)
  expectFits(dialog!, `${label} 弹层`)
  expectTouchControls(dialog!, `${label} 弹层`)
  return dialog!
}

/* ============================================================
   1. 设定页（C-01）
   ============================================================ */
describe('设定页移动适配（390px）', () => {
  it('单列可读、六项细则手风琴单开、必填校验、AI 补全确认弹层与下一步进入架构', async () => {
    setProject({
      genre: '悬疑', targetAudience: '', totalChapters: 120, wordsPerChapter: 3000,
      coreOutline: '暴雨封锁渡口的那一夜，刑警林岚被迫回到北堤灯塔，发现父亲留下的雾钟每晚报时，比往常早了一刻。',
      worldSetting: WORLD_LONG,
      protagonistProfile: '林岚：档案修复师，回到北堤接手父亲留下的灯塔。',
    })
    useEditorStore.setState({ tabs: [{ id: 'config', name: '设定', type: 'config', projectKey: PATH, dirty: true }] as never, activeTabId: 'config' })
    await mount(<StageSetup projectKey={PATH} />, 390)
    const setup = q('.pk-ma-setup')!
    expect(setup).not.toBeNull()
    const scroller = q('.stage-setup-scroll')!
    expectNoHorizontalOverflow(setup, '设定页')
    expectNoHorizontalOverflow(scroller, '设定滚动区')
    expectFits(setup, '设定页')
    expectTouchControls(setup, '设定页')
    const foot = q('.stage-setup-foot')!
    const footRect = foot.getBoundingClientRect()
    expect(footRect.bottom).toBeLessThanOrEqual(844 + 1)
    expect(footRect.top).toBeGreaterThan(600)
    const nextBtnRect = buttonByText(/^下一步：故事架构/)!.getBoundingClientRect()
    expect(nextBtnRect.bottom).toBeLessThanOrEqual(844 + 1)
    expect(nextBtnRect.height).toBeGreaterThanOrEqual(48)

    const rows = qa('.pk-ma-sheet-row')
    expect(rows).toHaveLength(6)
    expect(rows.map(row => row.querySelector('.stage-setup-row-name')?.textContent))
      .toEqual(['主角人设', '世界观', '金手指', '文风', '全局写作要求', '参考作品'])
    expect(rows.every(row => row.querySelector('.pk-ma-sheet-toggle')?.getAttribute('aria-expanded') === 'false')).toBe(true)
    expect(rows[0].querySelector('.pk-ma-sheet-preview')?.textContent).toContain('林岚：档案修复师')
    expect(rows[1].querySelector('.pk-ma-sheet-preview')?.textContent).toContain('https://example.com')
    expect(rows[3].querySelector('.pk-ma-sheet-preview')?.textContent).toContain('句子长短')
    expect(q('.pk-ma-sheet-panel')).toBeNull()

    // 展开世界观：收起态预览隐藏、出现多行输入框与说明
    await click(rows[1].querySelector('.pk-ma-sheet-toggle'), '世界观手风琴')
    expect(rows[1].querySelector('.pk-ma-sheet-toggle')?.getAttribute('aria-expanded')).toBe('true')
    const worldInput = rows[1].querySelector<HTMLTextAreaElement>('textarea')!
    expect(worldInput.value).toBe(WORLD_LONG)
    expect(rows[1].querySelector('.stage-setup-row-desc')?.textContent).toContain('【第N章必现】')
    expect(getComputedStyle(rows[1].querySelector('.pk-ma-sheet-preview')!).display).toBe('none')
    expectFits(setup, '展开世界观')
    expectTouchControls(setup, '展开世界观')

    // 单开：展开金手指自动收起世界观
    await click(rows[2].querySelector('.pk-ma-sheet-toggle'), '金手指手风琴')
    expect(rows[2].querySelector('.pk-ma-sheet-toggle')?.getAttribute('aria-expanded')).toBe('true')
    expect(rows[1].querySelector('.pk-ma-sheet-toggle')?.getAttribute('aria-expanded')).toBe('false')
    expect(rows[1].querySelector('textarea')).toBeNull()
    const goldInput = rows[2].querySelector<HTMLTextAreaElement>('textarea')!
    await fill(goldInput, '读潮位刻痕，误差一个朔望月。')
    expect(useProjectStore.getState().currentProject?.novelConfig.goldenFinger).toBe('读潮位刻痕，误差一个朔望月。')
    expectFits(setup, '展开金手指')
    expectNoHorizontalOverflow(scroller, '展开金手指后的滚动区')

    // 必填缺目标读者：下一步禁用，提示写明
    const hint = () => q('.stage-setup-foot [role="status"]')?.textContent
    const next = () => buttonByText(/^下一步：故事架构/)!
    expect(hint()).toBe('选好目标读者就能继续')
    expect(next().disabled).toBe(true)
    expectTouchControls(setup, '设定页（缺目标读者）')

    // AI 补全其余设定 → 扩写已有内容的确认弹层 → 继续扩写启动工作流
    await click(buttonByText('AI 补全其余设定'), 'AI 补全其余设定')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull(), { timeout: 3000 })
    const dialog = expectDialogFits('扩写确认弹层')
    expect(dialog.querySelector('h2')?.textContent).toBe('扩写已有的设定？')
    expect([...dialog.querySelectorAll('li')].map(item => item.textContent)).toEqual(['核心大纲', '世界观设定', '金手指体系', '主角人设'])
    expectDialogFits('扩写确认弹层（列表）')
    await click(buttonByText('继续扩写', dialog), '继续扩写')
    expect(useWorkflowStore.getState().startWorkflow).toHaveBeenCalledWith(expect.objectContaining({ type: 'config_generation', projectPath: PATH, projectSession: SESSION }))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())

    // 选好目标读者 → 提示可继续 → 下一步保存并打开架构
    const audience = [...setup.querySelectorAll<HTMLSelectElement>('select')].find(select => select.labels?.[0]?.textContent?.startsWith('目标读者'))!
    await fill(audience, '全龄')
    expect(hint()).toBe('设定已齐，可以往下走')
    expect(next().disabled).toBe(false)
    expectFits(setup, '设定已齐')
    expectTouchControls(setup, '设定已齐')
    await click(next(), '下一步：故事架构')
    expect(useProjectStore.getState().saveProject).toHaveBeenCalledTimes(1)
    expect(useEditorStore.getState().tabs.map(tab => tab.type)).toContain('world-building')
  })

  it('没有模型时 AI 按钮不可用并在页内给出原因；核心大纲为空时 AI 补全禁用', async () => {
    setProject({ genre: '悬疑', targetAudience: '全龄', coreOutline: '' })
    useLLMStore.setState({ loaded: true, models: [], defaultModelId: null })
    await mount(<StageSetup projectKey={PATH} />, 390)
    const setup = q('.pk-ma-setup')!
    expect(buttonByText('AI 补全其余设定')?.disabled).toBe(true)
    expect(buttonByLabel(/^AI 生成「核心大纲」$/)?.disabled).toBe(true)
    expect(setup.textContent).toContain('还没有配置 AI 模型')
    expectFits(setup, '无模型设定页')
    expectNoHorizontalOverflow(setup, '无模型设定页')
    expectTouchControls(setup, '无模型设定页')
  })
})

/* ============================================================
   2. 架构页（C-02）
   ============================================================ */
async function mountArchitecture() {
  await mount(<StageArchitecture projectKey={PATH} />, 390)
  await vi.waitFor(() => expect(q('.pk-ma-arch-tab')).not.toBeNull())
  await vi.waitFor(() => expect(q('.arch-page[data-loading], .arch-page[data-cast-loading], .arch-page[data-status-unread]')).toBeNull())
}

const tabByName = (name: string) => qa<HTMLButtonElement>('.pk-ma-arch-tab').find(tab => tab.textContent?.trim() === name)

describe('架构页移动适配（390px）', () => {
  it('四节页签切换、角色名单卡片栅格（点卡片进入角色页）、空节动作、清空确认与生成对话框', async () => {
    core = { premise: PREMISE, worldbuilding: '', synopsis: '', totalChapters: 24, writingLanguage: 'zh-CN' }
    rosterStatus = 'ready'
    await mountArchitecture()
    const arch = q('.pk-ma-arch')!
    const scroller = q('.arch-inner')!
    expectNoHorizontalOverflow(arch, '架构页')
    expectNoHorizontalOverflow(scroller, '架构滚动区')
    expectFits(arch, '架构页')
    expectTouchControls(arch, '架构页')

    // 四节页签固定顺序、默认故事前提、只渲染当前节
    const tabs = qa<HTMLButtonElement>('.pk-ma-arch-tab')
    expect(tabs.map(tab => tab.textContent?.trim())).toEqual(['故事前提', '角色名单', '世界观', '情节大纲'])
    expect(tabs.map(tab => tab.getAttribute('role'))).toEqual(['tab', 'tab', 'tab', 'tab'])
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(tabs[0].getAttribute('aria-label')).toBe('故事前提 · 已确认')
    expect(tabs[1].getAttribute('aria-label')).toBe('角色名单 · 已确认')
    expect(tabs[2].getAttribute('aria-label')).toBe('世界观 · 待生成')
    expect(tabs[3].getAttribute('aria-label')).toBe('情节大纲 · 待生成')
    expect(tabs.every(tab => tab.getAttribute('aria-controls') === 'pk-ma-arch-panel')).toBe(true)
    expect(q('[role="tabpanel"]')?.id).toBe('pk-ma-arch-panel')
    expect(q('[role="tabpanel"]')?.getAttribute('aria-labelledby')).toBe('pk-ma-arch-tab-premise')
    expect(qa('.arch-section')).toHaveLength(1)
    let section = q('.arch-section')!
    expect(section.dataset.section).toBe('premise')
    expect(section.querySelector('.arch-badge')?.textContent).toBe('已确认')
    expect(section.querySelector('.arch-section-summary')?.textContent).toContain('暴雨封锁渡口的那一夜')
    // 页头只保留更多菜单，主操作在吸底条
    expect(qa('.arch-header .pi-btn:not(.pi-btn--icon)')).toHaveLength(0)
    expect(buttonByLabel('架构的更多操作')).toBeTruthy()
    const cta = q('.pk-ma-arch-cta')!
    expect(buttonByText('继续生成架构', cta)).toBeTruthy()
    expect(buttonByText('下一步：章节蓝图', cta)).toBeTruthy()
    const ctaRect = cta.getBoundingClientRect()
    expect(ctaRect.bottom).toBeLessThanOrEqual(844 + 1)
    expect(ctaRect.top).toBeGreaterThan(600)
    expect(ctaRect.height).toBeGreaterThanOrEqual(100)
    expect(buttonByText('继续生成架构', cta)?.disabled).toBe(false)
    expect(buttonByText('下一步：章节蓝图', cta)?.disabled).toBe(true)

    // 清空此节：更多菜单 → 危险确认弹层（取消不写入）
    await click(buttonByLabel('「故事前提」的更多操作'), '故事前提更多操作')
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull(), { timeout: 3000 })
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expectFits(menu, '更多菜单')
    expectTouchControls(menu, '更多菜单')
    await click(buttonByText('清空此节…', menu), '清空此节…')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull(), { timeout: 3000 })
    const confirmDialog = expectDialogFits('清空确认')
    expect(confirmDialog.textContent).toContain('清空「故事前提」？')
    await click(buttonByText('取消', confirmDialog), '取消清空')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:project-core-update')).toHaveLength(0)

    // 切到角色名单：2 列角色卡片，点卡片进角色详情（角色页签 + 选中）
    await click(tabByName('角色名单'), '角色名单页签')
    expect(tabByName('角色名单')?.getAttribute('aria-selected')).toBe('true')
    expect(qa('.arch-section')).toHaveLength(1)
    section = q('.arch-section')!
    expect(section.dataset.section).toBe('characters')
    const cards = qa<HTMLButtonElement>('.pk-ma-cast-card')
    expect(cards).toHaveLength(3)
    expect(cards[0].textContent).toContain('林岚')
    expect(cards[0].textContent).toContain('主角')
    expect(cards[2].textContent).toContain('The Extraordinarily Long-Named')
    const cardRects = cards.map(card => card.getBoundingClientRect())
    expect(Math.abs(cardRects[0].top - cardRects[1].top)).toBeLessThan(1.5)
    expect(cardRects[2].top).toBeGreaterThan(cardRects[0].bottom - 1)
    expect(cardRects[0].width).toBeGreaterThan(120)
    expectFits(arch, '角色名单页签')
    expectNoHorizontalOverflow(scroller, '角色名单滚动区')
    expectTouchControls(arch, '角色名单页签')
    await click(cards[1], '沈砚卡片')
    expect(useCharacterStore.getState().selectedId).toBe('c-shenyan')
    expect(useEditorStore.getState().tabs.some(tab => tab.type === 'character')).toBe(true)

    // 切到世界观：空状态动作「自己写 / AI 生成此节」；AI 生成此节 → 预选该节的生成对话框
    await click(tabByName('世界观'), '世界观页签')
    section = q('.arch-section')!
    expect(section.dataset.section).toBe('worldbuilding')
    expect(section.querySelector('.arch-badge')?.textContent).toBe('待生成')
    expect(section.querySelector('.arch-section-summary')?.textContent).toContain('还没有内容')
    const writeBtn = buttonByText('自己写', section)
    expect(writeBtn).toBeTruthy()
    expect(buttonByText('AI 生成此节', section)).toBeTruthy()
    await act(async () => { writeBtn!.click() })
    await vi.waitFor(() => expect(useEditorStore.getState().tabs.find(tab => tab.type === 'arch-file')).toMatchObject({ filePath: 'ai-novel://core/worldbuilding', content: '' }))
    await click(buttonByText('AI 生成此节', section), 'AI 生成此节')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull(), { timeout: 3000 })
    const generateDialog = expectDialogFits('生成架构弹层')
    expect(generateDialog.textContent).toContain('生成架构')
    const enhance = [...generateDialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('作者指导'))
    expect(enhance).toBeTruthy()
    await click(enhance, '作者指导')
    await vi.waitFor(() => expect(generateDialog.querySelector('textarea.arch-guidance-input')).not.toBeNull())
    expectDialogFits('生成架构弹层（展开作者指导）')
    await click(buttonByText('取消', generateDialog), '取消生成')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())

    // 切到情节大纲（空）：空状态
    await click(tabByName('情节大纲'), '情节大纲页签')
    section = q('.arch-section')!
    expect(section.dataset.section).toBe('synopsis')
    expect(section.querySelector('.arch-badge')?.textContent).toBe('待生成')
    expect(buttonByText('AI 生成此节', section)).toBeTruthy()
    expectFits(arch, '情节大纲页签')
    expectNoHorizontalOverflow(scroller, '情节大纲滚动区')
    expectTouchControls(arch, '情节大纲页签')
  })

  it('情节大纲部分完成（16/24）：页签带状态、提示条续写打开范围对话框并提交生成', async () => {
    core = { premise: PREMISE, worldbuilding: WORLD_LONG, synopsis: '', totalChapters: 24, writingLanguage: 'zh-CN' }
    seedPartialOutline()
    useWorkflowStore.setState({ activeRuns: [], history: [], waitingRuns: {}, globalLogs: [], startWorkflow: vi.fn(async () => 'r-run'), getResourceConflict: () => null } as never)
    await mountArchitecture()
    const arch = q('.pk-ma-arch')!
    expect(arch.querySelector('.arch-eyebrow')?.textContent).toContain('3 / 4 已确认')
    expect(tabByName('情节大纲')?.getAttribute('aria-label')).toBe('情节大纲 · 部分完成 · 16 / 24 章')
    expect(tabByName('世界观')?.getAttribute('aria-label')).toBe('世界观 · 已确认')
    const cta = q('.pk-ma-arch-cta')!
    expect(buttonByText('继续生成架构', cta)).toBeTruthy()
    expect(buttonByText('下一步：章节蓝图', cta)?.disabled).toBe(true)

    await click(tabByName('情节大纲'), '情节大纲页签')
    const section = q('.arch-section')!
    expect(section.querySelector('.arch-badge')?.textContent).toBe('部分完成 · 16 / 24 章')
    expect(section.textContent).toContain('第 17–24 章还没有大纲')
    expect(section.textContent).toContain('续写只追加缺少的章节')
    expectFits(arch, '部分完成大纲页签')
    expectTouchControls(arch, '部分完成大纲页签')

    await click(buttonByText('续写第 17 章起', section), '续写第 17 章起')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull(), { timeout: 3000 })
    const dialog = expectDialogFits('续写范围弹层')
    const from = dialog.querySelector<HTMLInputElement>('input[aria-label="本次生成范围的起始章"]')!
    expect(from.value).toBe('17')
    expect(dialog.querySelector('[data-step="synopsis"] .arch-mark')?.textContent).toBe('续写')
    await click([...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('作者指导')), '作者指导')
    await vi.waitFor(() => expect(dialog.querySelector('textarea.arch-guidance-input')).not.toBeNull())
    expectDialogFits('续写范围弹层（展开作者指导）')
    const submit = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('开始生成 1 项'))!
    expect(submit.disabled).toBe(false)
    await act(async () => { submit.click() })
    await vi.waitFor(() => expect(useWorkflowStore.getState().startWorkflow).toHaveBeenCalled())
    const definition = vi.mocked(useWorkflowStore.getState().startWorkflow).mock.calls[0][0] as unknown as { steps: { key: string }[] }
    expect(definition.steps.map(step => step.key)).toEqual(['synopsis'])
  })

  it('四节齐全（4/4）：页签全部已确认，吸底主按钮变「下一步：章节蓝图」并进入蓝图', async () => {
    core = { premise: PREMISE, worldbuilding: WORLD_LONG, synopsis: OUTLINE_LONG.repeat(3), totalChapters: 24, writingLanguage: 'zh-CN' }
    rosterStatus = 'ready'
    await mountArchitecture()
    const arch = q('.pk-ma-arch')!
    expect(arch.querySelector('.arch-eyebrow')?.textContent).toContain('4 / 4 已确认')
    expect(qa('.pk-ma-arch-tab').every(tab => tab.getAttribute('aria-label')?.endsWith('已确认'))).toBe(true)
    const cta = q('.pk-ma-arch-cta')!
    expect(buttonByText('继续生成架构', cta)).toBeUndefined()
    const next = buttonByText('下一步：章节蓝图', cta)!
    expect(next.disabled).toBe(false)
    expectTouchControls(arch, '四节齐全架构页')
    expectFits(arch, '四节齐全架构页')
    await click(next, '下一步：章节蓝图')
    expect(useEditorStore.getState().tabs.some(tab => tab.type === 'chapter-card')).toBe(true)
  })

  it('架构节编辑页（ArchFileViewer）390px：工具条换行、按钮 ≥44px、编辑器可用且无横向溢出', async () => {
    core = { premise: PREMISE, worldbuilding: '', synopsis: '', totalChapters: 24, writingLanguage: 'zh-CN' }
    useEditorStore.setState({
      tabs: [{ id: 'arch-premise', name: '故事前提', type: 'arch-file', projectKey: PATH, filePath: 'ai-novel://core/premise', content: PREMISE, savedContent: '', dirty: false }] as never,
      activeTabId: 'arch-premise',
    })
    await mount(
      <ArchFileViewer tabId="arch-premise" filePath="ai-novel://core/premise" projectKey={PATH} content={PREMISE} savedContent="" />,
      390,
      { height: 760 },
    )
    await vi.waitFor(() => expect(q('.pk-ma-archfile .cm-editor')).not.toBeNull())
    const file = q('.pk-ma-archfile')!
    expect(q('.pk-ma-archfile-bar')).not.toBeNull()
    expectNoHorizontalOverflow(file, '架构文档编辑页')
    expectFits(file, '架构文档编辑页')
    expectTouchControls(file, '架构文档编辑页')
    expect(file.querySelector('.cm-content')?.textContent).toContain('暴雨封锁渡口')
    const tools = q('.pk-ma-archfile-tools')!
    expect(buttonByText('AI 重新生成', tools)).toBeTruthy()
    expect(buttonByLabel('从磁盘重新加载（AI 生成完成后可点击刷新）', tools)).toBeTruthy()
  })
})

/* ============================================================
   3. 角色名单与角色详情（C-03）
   ============================================================ */
async function mountCharacters() {
  await mount(<StageCharacters projectKey={PATH} />, 390)
  await vi.waitFor(() => expect(q('.pk-ma-cast')).not.toBeNull())
}
async function waitSuggestions(text: string) {
  await vi.waitFor(() => expect(q('.cast-suggestions')?.textContent).toContain(text), { timeout: 3000 })
}
const charTab = (name: string) => buttonByText(name, q('.pk-ma-char-tabs')!)

describe('角色名单与角色详情移动适配（390px）', () => {
  it('名单卡片栅格、建议采用/保留/稍后与状态接受、详情四 Tab 单列、保存与返回', async () => {
    await mountCharacters()
    const cast = q('.pk-ma-cast')!

    // 名单视图 + 待处理建议条
    await waitSuggestions('4 项待处理的角色建议')
    expect(q('.pk-ma-roster')).not.toBeNull()
    expect(q('.pk-ma-profile')).toBeNull()
    expectNoHorizontalOverflow(cast, '角色名单页')
    expectFits(cast, '角色名单页')
    expectTouchControls(cast, '角色名单页')
    const rows = qa<HTMLButtonElement>('.pk-ma-cast-list .cast-row')
    expect(rows).toHaveLength(3)
    expect(rows.map(row => row.querySelector('.cast-row-name')?.textContent)).toEqual(['林岚', '沈砚', longName.name])
    const rowRects = rows.map(row => row.getBoundingClientRect())
    expect(Math.abs(rowRects[0].top - rowRects[1].top)).toBeLessThan(1.5)
    expect(rowRects[2].top).toBeGreaterThan(rowRects[0].bottom - 1)
    expect(rowRects[0].width).toBeGreaterThan(120)
    expect(rowRects[0].height).toBeGreaterThanOrEqual(64)

    // 建议：关系建议 → 检查 → 以后再说（不提交）→ 保留原设定（decline）→ 另一条采用（accept）→ 计数 4→3→2
    const suggestions = q('.cast-suggestions')!
    expectNoHorizontalOverflow(suggestions, '待处理建议')
    expectFits(suggestions, '待处理建议')
    expectTouchControls(suggestions, '待处理建议')
    const relationReview8 = () => buttonByLabel(/^检查定稿关系建议：林岚 → 沈砚 · 第 8 章/)
    await click(relationReview8(), '检查关系建议')
    await vi.waitFor(() => expect(q('.cast-suggestion-open[data-kind="relation"]')).not.toBeNull())
    const openRelation = q('.cast-suggestion-open[data-kind="relation"]')!
    expect(openRelation.textContent).toContain('你的设定：师徒')
    expect(openRelation.textContent).toContain('正文里：决裂')
    expect(openRelation.querySelector('blockquote')?.textContent).toBe('林岚当众折断师门信物，与沈砚恩断义绝。')
    expectFits(suggestions, '展开的关系建议')
    expectNoHorizontalOverflow(suggestions, '展开的关系建议')
    expectTouchControls(suggestions, '展开的关系建议')
    await click(buttonByText('以后再说', openRelation), '以后再说')
    expect(relationDecisions).toHaveLength(0)
    expect(q('.cast-suggestion-open[data-kind="relation"]')).toBeNull()
    await click(relationReview8(), '再次检查关系建议')
    await vi.waitFor(() => expect(q('.cast-suggestion-open[data-kind="relation"]')).not.toBeNull())
    await click(buttonByText('保留原设定', q('.cast-suggestion-open[data-kind="relation"]')!), '保留原设定')
    await vi.waitFor(() => expect(relationDecisions).toHaveLength(1))
    expect(relationDecisions[0]).toMatchObject({ candidateKey: 'fcs-relation:1', decision: 'decline' })
    await waitSuggestions('3 项待处理的角色建议')
    await click(buttonByLabel(/^检查定稿关系建议：林岚 → 沈砚 · 第 9 章/), '检查第 9 章关系建议')
    await vi.waitFor(() => expect(q('.cast-suggestion-open[data-kind="relation"]')?.textContent).toContain('正文里：反目成仇'))
    await click(buttonByText('采用', q('.cast-suggestion-open[data-kind="relation"]')!), '采用关系建议')
    await vi.waitFor(() => expect(relationDecisions).toHaveLength(2))
    expect(relationDecisions[1]).toMatchObject({ candidateKey: 'fcs-relation:2', decision: 'accept' })
    await waitSuggestions('2 项待处理的角色建议')

    // 状态建议 → 检查（当前 vs 建议）→ 接受 → 计数 2→1
    await click(buttonByLabel('检查定稿状态建议：林岚 · 位置'), '检查状态建议')
    await vi.waitFor(() => expect(q('.cast-suggestion-open[data-kind="state"]')).not.toBeNull())
    const openState = q('.cast-suggestion-open[data-kind="state"]')!
    expect(openState.textContent).toContain('当前：北堤灯塔')
    expect(openState.textContent).toContain('建议：码头仓库')
    expectFits(suggestions, '展开的状态建议')
    expectTouchControls(suggestions, '展开的状态建议')
    await click(buttonByText('接受状态建议', openState), '接受状态建议')
    await vi.waitFor(() => expect(stateDecisions).toHaveLength(1))
    expect(stateDecisions[0]).toMatchObject({ candidateKey: 's-location', decision: 'accept' })
    expect(store.load).toHaveBeenCalled()
    await waitSuggestions('1 项待处理的角色建议')
    expect(q('.cast-suggestion[data-kind="decision"]')?.textContent).toContain('第 7 章待确认的人物：灰棉袄女子')

    // 搜索过滤
    const search = q<HTMLInputElement>('.cast-search-input')!
    await fill(search, '沈')
    expect(qa('.pk-ma-cast-list .cast-row')).toHaveLength(1)
    expect(q('.cast-row-name')?.textContent).toBe('沈砚')
    expectFits(cast, '搜索过滤后名单')
    await fill(search, '')
    expect(qa('.pk-ma-cast-list .cast-row')).toHaveLength(3)

    // 点卡片进入详情（基础设定 Tab）
    await click(qa<HTMLButtonElement>('.pk-ma-cast-list .cast-row').find(row => row.querySelector('.cast-row-name')?.textContent === '林岚'), '林岚卡片')
    await vi.waitFor(() => expect(q('.pk-ma-profile')).not.toBeNull())
    expect(q('.pk-ma-roster')).toBeNull()
    const back = q<HTMLButtonElement>('.pk-ma-back-btn')!
    expect(back.textContent).toContain('角色名单')
    expect(back.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    const backBarRect = q('.pk-ma-detail-bar')!.getBoundingClientRect()
    expect(backBarRect.top).toBeGreaterThanOrEqual(-1)
    expect(backBarRect.bottom).toBeLessThanOrEqual(844 + 1)
    expect(cast.scrollTop).toBe(0)
    expect(q('.cast-profile-name')?.textContent).toBe('林岚')
    expect(q('.cast-role-badge')?.textContent).toBe('主角')
    const tabButtons = () => qa<HTMLButtonElement>('.pk-ma-char-tabs .pi-seg-item')
    expect(tabButtons().map(tab => tab.textContent)).toEqual(['基础设定', '当前状态', '关系', '时间线'])
    expect(tabButtons()[0].getAttribute('aria-pressed')).toBe('true')
    expect(q('.pk-ma-profile-body .cast-timeline')).toBeNull()
    const baseLabels = () => qa('.pk-ma-profile-body .cast-field-label > label').map(label => label.textContent)
    expect(baseLabels()).toEqual(['姓名', '性别', '年龄', '定位', '外貌', '性格', '背景', '动机', '能力', '成长轨迹', '备注'])
    expectFits(cast, '角色详情·基础设定')
    expectNoHorizontalOverflow(cast, '角色详情·基础设定')
    expectTouchControls(cast, '角色详情·基础设定')

    // 编辑动机 → store 更新；保存角色 → saveAll
    const motivation = qa('.pk-ma-profile-body .cast-field').find(field => field.querySelector('label')?.textContent === '动机')!.querySelector('textarea')!
    await fill(motivation, '查清父亲失踪的真相，并守住雾钟的规矩')
    expect(useCharacterStore.getState().characters[0].motivation).toBe('查清父亲失踪的真相，并守住雾钟的规矩')
    await click(buttonByText('保存角色'), '保存角色')
    expect(store.saveAll).toHaveBeenCalledWith(PATH)

    // Tab 2 当前状态：时间线摘要可展开 + 六项状态字段 + 手改后出现生效章选择
    await click(charTab('当前状态'), '当前状态页签')
    await vi.waitFor(() => expect(q('.pk-ma-profile-body .cast-timeline')).not.toBeNull())
    expect(charTab('当前状态')!.getAttribute('aria-pressed')).toBe('true')
    const timelineDetails = q<HTMLDetailsElement>('.pk-ma-profile-body details.cast-timeline')!
    expect(timelineDetails.open).toBe(false)
    expect(timelineDetails.querySelector('summary')?.textContent).toContain('时间线 · 3 处变化')
    expect(timelineDetails.querySelector('summary')?.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await click(timelineDetails.querySelector('summary'), '展开时间线')
    expect(timelineDetails.open).toBe(true)
    expect(qa('.pk-ma-profile-body .cast-timeline-chapter > h3').map(h3 => h3.textContent)).toEqual(['第 7 章', '第 4 章', '第 3 章'])
    const stateLabels = qa('.pk-ma-profile-body .cast-field-label > label').map(label => label.textContent)
    expect(stateLabels).toEqual(['当前位置/阵营', '修为境界/能力等级', '身体状态（伤势/BUFF/外貌）', '心理状态（愿望/恐惧/心态）', '关键道具/资源', '最近重要事件'])
    const stateHints = qa('.pk-ma-profile-body .cast-field-hint').map(hint => hint.textContent)
    expect(stateHints).toContain('作者输入')
    expect(stateHints).toContain('历史派生（非当前）')
    expect(q('.pk-ma-profile-body .cast-field-history')?.textContent).toContain('疲惫但清醒')
    expectFits(cast, '角色详情·当前状态')
    expectNoHorizontalOverflow(cast, '角色详情·当前状态')
    expectTouchControls(cast, '角色详情·当前状态')

    const locationInput = q<HTMLTextAreaElement>('.pk-ma-profile-body .cast-grid textarea')!
    await fill(locationInput, '旧站')
    expect(useCharacterStore.getState().characters[0].currentState?.location).toBe('旧站')
    await vi.waitFor(() => expect(q('.pk-ma-state-note .cast-state-chapter')).not.toBeNull())
    const chapterNote = q('.pk-ma-state-note .cast-state-chapter')!
    expect(chapterNote.textContent).toContain('手改的状态从第 8 章起生效')
    expectFits(cast, '生效章说明')
    expectTouchControls(cast, '生效章说明')
    await click(buttonByText('改章号', chapterNote), '改章号')
    const chapterInput = chapterNote.querySelector<HTMLInputElement>('input')!
    expect(chapterInput.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await fill(chapterInput, '12')
    expect(chapterNote.textContent).toContain('手改的状态从第 12 章起生效')
    expectFits(chapterNote, '生效章输入')
    expectTouchControls(chapterNote, '生效章输入')

    // Tab 3 关系：关系网编辑 + 定稿关系列表「采用」
    await click(charTab('关系'), '关系页签')
    expect(q('.pk-ma-rel-tab')).not.toBeNull()
    const relTextarea = q<HTMLTextAreaElement>('.pk-ma-rel-tab textarea')!
    expect(relTextarea.value).toContain('沈砚')
    const relationCard = q('.cast-finalized-relations .cast-finalized-relation')!
    expect(relationCard.textContent).toContain('正文里：沈砚，恩断义绝（第 7 章）')
    expect(relationCard.textContent).toContain('现在写的是：师徒')
    const adoptInTab = buttonByLabel(/^采用到林岚的关系网：沈砚，恩断义绝/)
    expect(adoptInTab).toBeTruthy()
    expectFits(cast, '角色详情·关系')
    expectNoHorizontalOverflow(cast, '角色详情·关系')
    expectTouchControls(cast, '角色详情·关系')
    await click(adoptInTab, '详情内采用关系')
    await vi.waitFor(() => expect(relationDecisions.some(item => item.candidateKey === 'fcs-relation:line' && item.decision === 'accept')).toBe(true))

    // Tab 4 时间线：直接展开按章倒序列表 + 原文引用可展开（只读）
    await click(charTab('时间线'), '时间线页签')
    await vi.waitFor(() => expect(q('.pk-ma-timeline-full')).not.toBeNull())
    expect(q('.pk-ma-profile-body details.cast-timeline')).toBeNull()
    expect(q('.pk-ma-timeline-heading')?.textContent).toBe('时间线 · 3 处变化')
    expect(qa('.pk-ma-timeline-tab .cast-timeline-chapter > h3').map(h3 => h3.textContent)).toEqual(['第 7 章', '第 4 章', '第 3 章'])
    expect(q('.pk-ma-timeline-tab')?.textContent).toContain('当前位置/阵营')
    expect(q('.pk-ma-timeline-tab')?.textContent).toContain('定稿记录')
    expect(q('.pk-ma-timeline-tab')?.textContent).toContain('林岚 → 沈砚：彼此信任')
    const quote = q<HTMLDetailsElement>('.pk-ma-timeline-tab .cast-timeline-quote')!
    await click(quote.querySelector('summary'), '展开原文引用')
    expect(quote.open).toBe(true)
    expect(quote.querySelector('blockquote')?.textContent).toBe('她走回旧站。')
    expectFits(cast, '角色详情·时间线')
    expectNoHorizontalOverflow(cast, '角色详情·时间线')
    expectTouchControls(cast, '角色详情·时间线')

    // 返回名单（保留原名单）
    await click(q('.pk-ma-back-btn'), '返回角色名单')
    expect(q('.pk-ma-roster')).not.toBeNull()
    expect(q('.pk-ma-profile')).toBeNull()
    expect(qa('.pk-ma-cast-list .cast-row')).toHaveLength(3)

    // 详情内更多操作 → 删除确认（取消不删）
    await click(qa<HTMLButtonElement>('.pk-ma-cast-list .cast-row').find(row => row.querySelector('.cast-row-name')?.textContent === '林岚'), '再次打开林岚')
    await vi.waitFor(() => expect(q('.pk-ma-profile')).not.toBeNull())
    await click(buttonByLabel('角色的更多操作'), '角色更多操作')
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull(), { timeout: 3000 })
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!
    expectFits(menu, '角色更多菜单')
    expectTouchControls(menu, '角色更多菜单')
    await click(buttonByText(/^删除角色「林岚」…$/, menu), '删除角色')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull(), { timeout: 3000 })
    const dialog = expectDialogFits('删除角色确认')
    expect(dialog.textContent).toContain('删除角色「林岚」？')
    await click(buttonByText('取消', dialog), '取消删除')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
    expect(store.deleteCharacter).not.toHaveBeenCalled()
  })

  it('名单为空：空状态说明 + 新建角色进入未命名详情并提示先保存再选头像', async () => {
    useCharacterStore.setState({ characters: [], selectedId: null } as never)
    await mountCharacters()
    const cast = q('.pk-ma-cast')!
    expect(q('.cast-list-empty')?.textContent).toContain('还没有角色')
    expectFits(cast, '空名单')
    expectTouchControls(cast, '空名单')
    await click(buttonByText('新建角色'), '新建角色')
    await vi.waitFor(() => expect(q('.pk-ma-profile')).not.toBeNull())
    const draftName = q('.cast-profile-name')?.textContent ?? ''
    expect(draftName.startsWith('新角色_')).toBe(true)
    expect(q('.cast-profile-note')?.textContent).toContain('先保存角色，再选择头像')
    expectFits(cast, '新建角色详情')
    expectNoHorizontalOverflow(cast, '新建角色详情')
    expectTouchControls(cast, '新建角色详情')
    await click(q('.pk-ma-back-btn'), '返回名单')
    expect(qa('.pk-ma-cast-list .cast-row')).toHaveLength(1)
    expect(q('.cast-row-name')?.textContent).toBe(draftName)
  })

  it('时间线尚无记录 / 读取失败时给出说明；关系 Tab 无定稿关系时不显示空列表', async () => {
    timeline = { nodes: [], chapterRange: { next: 1, last: 20 }, relations: [] }
    await mountCharacters()
    await click(qa<HTMLButtonElement>('.pk-ma-cast-list .cast-row')[0], '林岚卡片')
    await vi.waitFor(() => expect(q('.pk-ma-profile')).not.toBeNull())
    await click(charTab('时间线'), '时间线页签')
    await vi.waitFor(() => expect(q('.pk-ma-timeline-tab')?.textContent).toContain('时间线 · 还没有逐章记录'))
    expectFits(q('.pk-ma-cast')!, '空时间线')
    await click(charTab('关系'), '关系页签')
    expect(q('.pk-ma-rel-tab')).not.toBeNull()
    expect(q('.cast-finalized-relations')).toBeNull()
    expectFits(q('.pk-ma-cast')!, '无定稿关系')
    expectTouchControls(q('.pk-ma-cast')!, '无定稿关系')
  })
})

/* ============================================================
   4. 英文界面 + 长英文文案（390px）
   ============================================================ */
describe('英文界面与长文案（390px）', () => {
  it('英文设定页、架构页、角色名单与详情四 Tab：长英文/URL 不撑破、按钮不截断、控件 ≥44px', async () => {
    useLocaleStore.setState({ locale: 'en-US', interfaceLocale: 'en-US' })
    setProject({
      genre: '悬疑', targetAudience: '全龄', totalChapters: 120, wordsPerChapter: 3000,
      subGenre: 'slow-burn coastal mystery with an extraordinarily long English subgenre label to verify wrapping',
      coreOutline: 'A storm seals the ferry crossing for one long night; detective Lin Lan is forced back to the lighthouse and finds the fog bell tolling early.',
      worldSetting: WORLD_LONG, writingStyle: 'Spare sentences, long silences, and a very long English style description that keeps going across multiple lines.',
    })
    useEditorStore.setState({ tabs: [{ id: 'config', name: 'Novel configuration', type: 'config', projectKey: PATH, dirty: false }] as never, activeTabId: 'config' })
    await mount(<StageSetup projectKey={PATH} />, 390)
    const setup = q('.pk-ma-setup')!
    expect(setup.querySelector('.stage-setup-title')?.textContent).toBe('Set up this book.')
    expectFits(setup, '英文设定页')
    expectNoHorizontalOverflow(setup, '英文设定页')
    expectTouchControls(setup, '英文设定页')
    const row = qa('.pk-ma-sheet-row')[1]
    await click(row.querySelector('.pk-ma-sheet-toggle'), '英文世界观手风琴')
    expectFits(setup, '英文设定页（展开世界观）')
    expectTouchControls(setup, '英文设定页（展开世界观）')
    expect(buttonByText('Fill the rest with AI')?.disabled).toBe(false)
    expect(buttonByText('Next: story architecture')?.disabled).toBe(false)
    expectNoHorizontalOverflow(q('.stage-setup-scroll')!, '英文设定滚动区')
    await unmount()

    // 英文架构页：四页签、长英文摘要、角色卡片、生成弹层
    core = { premise: `${PREMISE} ${'A very long English premise sentence repeats to verify wrapping inside the architecture section. '.repeat(2)}`, worldbuilding: '', synopsis: '', totalChapters: 24, writingLanguage: 'en-US' }
    rosterStatus = 'ready'
    await mountArchitecture()
    const arch = q('.pk-ma-arch')!
    expect(qa('.pk-ma-arch-tab').map(tab => tab.textContent?.trim())).toEqual(['Premise', 'Cast', 'World', 'Outline'])
    expectFits(arch, '英文架构页')
    expectNoHorizontalOverflow(arch, '英文架构页')
    expectTouchControls(arch, '英文架构页')
    expect(buttonByText('Continue architecture', q('.pk-ma-arch-cta')!)).toBeTruthy()
    await click(tabByName('Cast'), '英文角色名单页签')
    expect(qa('.pk-ma-cast-card')).toHaveLength(3)
    expectFits(arch, '英文架构页·角色卡片')
    expectTouchControls(arch, '英文架构页·角色卡片')
    const castCard = qa<HTMLButtonElement>('.pk-ma-cast-card').find(card => card.textContent?.includes('Extraordinarily'))!
    expect(castCard.getBoundingClientRect().right).toBeLessThanOrEqual(390)
    await click(tabByName('World'), '英文世界观页签')
    await click(buttonByText('Generate', q('.arch-section')!), '英文 AI 生成此节')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull(), { timeout: 3000 })
    expectDialogFits('英文生成架构弹层')
    await click(buttonByText('Cancel', document.querySelector('[role="dialog"]')!), '取消')
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
    await unmount()

    // 英文角色名单 + 详情四 Tab（长英文姓名/背景/状态/关系建议）
    timeline = {
      nodes: buildTimelineNodes(), chapterRange: { next: 8, last: 20 },
      relations: [{ ...relationLine, value: 'A very long English relationship value that must wrap cleanly inside the finalized relation card', authorRelations: ['mentor'] }],
      unfinalizedChapters: [],
    }
    await mountCharacters()
    await waitSuggestions('4 pending character suggestions')
    const cast = q('.pk-ma-cast')!
    expectFits(cast, '英文角色名单')
    expectNoHorizontalOverflow(cast, '英文角色名单')
    expectTouchControls(cast, '英文角色名单')
    const relationReview = buttonByLabel(/^Review finalized relationship suggestion: 林岚 → 沈砚/)
    await click(relationReview, '英文检查关系建议')
    await vi.waitFor(() => expect(q('.cast-suggestion-open[data-kind="relation"]')).not.toBeNull())
    expectFits(q('.cast-suggestions')!, '英文关系建议')
    expectTouchControls(q('.cast-suggestions')!, '英文关系建议')
    await click(buttonByText('Decide later', q('.cast-suggestion-open[data-kind="relation"]')!), '以后再说')
    const longCard = qa<HTMLButtonElement>('.pk-ma-cast-list .cast-row').find(row => row.textContent?.includes('Extraordinarily'))!
    await click(longCard, '英文长名角色卡片')
    await vi.waitFor(() => expect(q('.pk-ma-profile')).not.toBeNull())
    expect(q('.cast-profile-name')?.textContent).toContain('Extraordinarily')
    expectFits(cast, '英文角色详情·Profile')
    expectTouchControls(cast, '英文角色详情·Profile')
    for (const [tab, marker] of [['Current state', '.cast-grid'], ['Relations', '.pk-ma-rel-tab'], ['Timeline', '.pk-ma-timeline-tab']] as const) {
      await click(charTab(tab), `英文角色页签 ${tab}`)
      await vi.waitFor(() => expect(q(marker)).not.toBeNull())
      expectFits(cast, `英文角色详情·${tab}`)
      expectNoHorizontalOverflow(cast, `英文角色详情·${tab}`)
      expectTouchControls(cast, `英文角色详情·${tab}`)
    }
    await vi.waitFor(() => expect(q('.pk-ma-timeline-tab')?.textContent).toContain('Timeline · 3 changes'))
  })
})

/* ============================================================
   5. 真实 StageShell 390px 接入 + 桌面 1280px 零回归
   ============================================================ */
describe('StageShell 接入', () => {
  it('真实 StageShell 390px：设定/架构/角色标签渲染移动结构，桌面流程脊与顶栏隐藏', async () => {
    core = { premise: PREMISE, worldbuilding: WORLD_LONG, synopsis: OUTLINE_LONG.repeat(3), totalChapters: 24, writingLanguage: 'zh-CN' }
    rosterStatus = 'ready'
    setProject({ genre: '悬疑', targetAudience: '全龄', coreOutline: '暴雨封锁渡口的那一夜，刑警林岚被迫回到北堤灯塔。', worldSetting: WORLD_LONG, protagonistProfile: '林岚：档案修复师。' })
    useStageStore.setState({ work: { session: SESSION, architecture: { premise: true, characters: true, worldbuilding: true, synopsis: true }, blueprints: [] } } as never)
    useEditorStore.setState({
      tabs: [
        { id: 'config', name: '设定', type: 'config', projectKey: PATH },
        { id: 'world-building-editor', name: '故事架构', type: 'world-building', projectKey: PATH },
        { id: 'character-editor', name: '角色名单', type: 'character', projectKey: PATH },
      ] as never,
      activeTabId: 'config',
    })
    await mount(<StageShell theme="light" />, 390)
    await vi.waitFor(() => expect(q('.pk-m-rail')).not.toBeNull())
    expect(q('.stage-shell')!.dataset.mobile).toBe('true')
    expect(q('.stage-spine')).toBeNull()
    expect(q('.stage-topbar')).toBeNull()

    await vi.waitFor(() => expect(q('.pk-ma-setup')).not.toBeNull())
    expectFits(q('.pk-ma-setup')!, 'StageShell 设定')
    expectTouchControls(q('.pk-ma-setup')!, 'StageShell 设定')

    await act(async () => useEditorStore.setState({ activeTabId: 'world-building-editor' }))
    await vi.waitFor(() => expect(q('.pk-ma-arch-tabs')).not.toBeNull())
    expect(q('.pk-ma-arch-cta')).not.toBeNull()
    expectFits(q('.pk-ma-arch')!, 'StageShell 架构')

    await act(async () => useEditorStore.setState({ activeTabId: 'character-editor' }))
    await vi.waitFor(() => expect(q('.pk-ma-cast')).not.toBeNull())
    await waitSuggestions('4 项待处理的角色建议')
    expect(q('.pk-ma-roster')).not.toBeNull()
    expectFits(q('.pk-ma-cast')!, 'StageShell 角色名单')
    expectTouchControls(q('.pk-ma-cast')!, 'StageShell 角色名单')
  })
})

describe('桌面 1280px 零回归', () => {
  it('StageShell 不写 data-mobile，设定/架构/角色页保持原桌面 DOM 与样式，无任何 pk-ma-* 移动类', async () => {
    useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
    core = { premise: PREMISE, worldbuilding: WORLD_LONG, synopsis: OUTLINE_LONG.repeat(3), totalChapters: 24, writingLanguage: 'zh-CN' }
    rosterStatus = 'ready'
    setProject({ genre: '悬疑', targetAudience: '全龄', coreOutline: '暴雨封锁渡口的那一夜，刑警林岚被迫回到北堤灯塔。', worldSetting: WORLD_LONG, protagonistProfile: '林岚：档案修复师。' })
    useStageStore.setState({ work: { session: SESSION, architecture: { premise: true, characters: true, worldbuilding: true, synopsis: true }, blueprints: [] } } as never)
    const tabs = [
      { id: 'config', name: '设定', type: 'config', projectKey: PATH },
      { id: 'world-building-editor', name: '故事架构', type: 'world-building', projectKey: PATH },
      { id: 'character-editor', name: '角色名单', type: 'character', projectKey: PATH },
    ] as never
    useEditorStore.setState({ tabs, activeTabId: 'config' })
    await mount(<StageShell theme="light" />, 1280, { height: 900 })
    await vi.waitFor(() => expect(q('.stage-topbar')).not.toBeNull())
    expect(q('.stage-shell')!.dataset.mobile).toBeUndefined()
    expect(q('.pk-m-topbar')).toBeNull()
    expect(q('.pk-m-rail')).toBeNull()
    expect(q('.stage-spine')).not.toBeNull()

    // 设定页（桌面原 DOM：六行细则直接显示 textarea、无手风琴；基本设定多列网格）
    await vi.waitFor(() => expect(q('.stage-setup-inner')).not.toBeNull())
    expect(q('.pk-ma-setup')).toBeNull()
    expect(q('.pk-ma-sheet-row')).toBeNull()
    expect(q('.pk-ma-sheet-toggle')).toBeNull()
    expect(qa('.stage-setup-row')).toHaveLength(6)
    expect(qa('.stage-setup-row').every(row => isVisible(row.querySelector('textarea')!))).toBe(true)
    expect(getComputedStyle(q('.stage-setup-basics')!).gridTemplateColumns.split(' ').length).toBeGreaterThan(1)
    expect(getComputedStyle(q('.stage-setup-inner')!).paddingLeft).toBe('40px')
    expect(q('.stage-setup-foot > .pi-btn--primary')?.getBoundingClientRect().height).toBeLessThan(44)

    // 架构页（桌面原 DOM：四节同时平铺、无页签、无移动 CTA）
    await act(async () => useEditorStore.setState({ activeTabId: 'world-building-editor' }))
    await vi.waitFor(() => expect(qa('.arch-section')).toHaveLength(4))
    await vi.waitFor(() => expect(q('.arch-page[data-loading], .arch-page[data-status-unread]')).toBeNull())
    expect(q('.pk-ma-arch')).toBeNull()
    expect(q('.pk-ma-arch-tabs')).toBeNull()
    expect(q('.pk-ma-arch-cta')).toBeNull()
    expect(qa('.arch-section').map(section => section.dataset.section)).toEqual(['premise', 'characters', 'worldbuilding', 'synopsis'])
    expect(getComputedStyle(q('.arch-inner')!).paddingLeft).toBe('48px')
    expect(getComputedStyle(q('.arch-section-head')!).display).toBe('grid')
    expect(q('.arch-header .pi-btn--primary')?.textContent?.trim()).toBe('下一步：章节蓝图')

    // 角色页（桌面原 DOM：左名单 + 右档案并排、3 个视图分段、无返回条）
    await act(async () => useEditorStore.setState({ activeTabId: 'character-editor' }))
    await vi.waitFor(() => expect(q('.cast-body')).not.toBeNull())
    expect(q('.pk-ma-cast')).toBeNull()
    expect(q('.pk-ma-back-btn')).toBeNull()
    expect(q('.pk-ma-char-tabs')).toBeNull()
    expect(q('.cast-roster')).not.toBeNull()
    expect(q('.cast-profile')).not.toBeNull()
    expect(qa('.cast-view-switch .pi-seg-item').map(tab => tab.textContent)).toEqual(['基础设定', '当前状态', '关系图谱'])
    expect(getComputedStyle(q('.cast-body')!).gridTemplateColumns.startsWith('272px')).toBe(true)
    expect(getComputedStyle(q('.cast-profile-head')!).paddingLeft).toBe('40px')
    expect(getComputedStyle(q('.cast-view-switch')!).marginLeft).toBe('40px')
    expect(qa('.cast-suggestion-list').length).toBeLessThanOrEqual(1)
  })
})
