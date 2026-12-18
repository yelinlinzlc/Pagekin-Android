import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'
import { EditorView } from '@codemirror/view'
import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../../../styles/mobile.css'
import StageShell from '../../StageShell'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { parseHumanConfirmedReviewSnapshot } from '../../../../shared/human-confirmed-review'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { openDraftTab } from '../../../../stores/open-draft-tab'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import { ORIGINAL, SESSION, chapterProject, createChapterBackend, generationModel } from './chapter-fixture'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const restores = [useEditorStore, useLayoutStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore, useDraftStore, useWorkflowStore].map(store => {
  const typed = store as StoreApi<unknown>
  const state = typed.getState()
  return () => typed.setState(state, true)
})

let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>
let startWorkflow: ReturnType<typeof vi.fn>

beforeEach(async () => {
  backend = createChapterBackend()
  const answer = backend.invoke.getMockImplementation()!
  backend.invoke.mockImplementation(async (channel, ...args) => {
    try {
      return await answer(channel, ...args)
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('unexpected IPC')) throw error
      return channel.endsWith('-list') || channel.endsWith('get-all') ? [] : undefined
    }
  })
  backend.install()
  startWorkflow = vi.fn(async () => 'chapter-run')
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: chapterProject(), recentProjects: [] })
  setActiveProjectSessionContext(SESSION)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: false })
  useStageStore.setState({ work: null, spineFacts: null, chapterRequest: null, writeRequest: null, sheet: null, palette: null, focus: false, proseFind: null, mergeChoices: {} })
  useLLMStore.setState({ models: [generationModel('grok'), generationModel('glm')], defaultModelId: 'grok', loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [], startWorkflow: startWorkflow as never, addLog: vi.fn() as never, getResourceConflict: (() => null) as never })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  document.querySelectorAll('[data-test-layer]').forEach(node => node.remove())
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

async function mountShell(width: number, height: number) {
  await page.viewport(width, height)
  host = document.createElement('div')
  host.style.cssText = `width:${width}px;height:${height}px;display:flex`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageShell theme="light" />))
}

async function openDraft(draftId: number) {
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const listed = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draftId)!
  await act(async () => { await openDraftTab(listed, '第 3 章 · 雨夜车站', SESSION) })
}

const clickEl = (element: Element | null | undefined) => act(async () => {
  expect(element).toBeTruthy()
  ;(element as HTMLElement).click()
})

const mobileSheet = () => host!.querySelector<HTMLElement>('.pi-sheet.pk-mr-sheet')
const reviewCards = () => [...(mobileSheet()?.querySelectorAll<HTMLElement>('.stage-ch-issues .stage-ch-issue') ?? [])]
const checkboxOf = (card: HTMLElement) => card.querySelector<HTMLInputElement>('input[type="checkbox"]')!
const cardButton = (card: HTMLElement, name: string) =>
  [...card.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === name)!
const footerButton = (name: string | RegExp) =>
  [...(mobileSheet()?.querySelectorAll<HTMLButtonElement>('.pi-sheet-foot button') ?? [])]
    .find(button => typeof name === 'string' ? button.textContent?.trim() === name : name.test(button.textContent?.trim() ?? ''))!
const activeTab = () => useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)

function addUnverifiedFindings(review: ReturnType<ReturnType<typeof createChapterBackend>['addReview']>) {
  const cycle = backend.state.cycles.get(review.id)!
  backend.state.cycles.set(review.id, {
    ...cycle,
    findings: [0, 1, 2].map(index => ({ findingId: `finding-${index}`, reviewItemIndex: index, category: '', kind: 'literary' as const, status: 'unverified' as const })),
  })
}

describe('移动审稿报告（390×844 移动壳）', () => {
  it('已审稿稿自动打开全屏审稿报告：三格统计/意见卡整卡可点勾选带计数/添加我的意见/总体指导/按 N 项意见修稿按钮不遮挡', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    addUnverifiedFindings(backend.addReview(draft))
    await mountShell(390, 844)
    await openDraft(draft.id)
    await expect.poll(() => mobileSheet()).not.toBeNull()
    await expect.poll(() => reviewCards().length).toBe(3)

    const sheet = mobileSheet()!
    expect(host!.querySelector<HTMLElement>('.stage-shell')!.dataset.mobile).toBe('true')
    // 移动全屏页：覆盖整个章节区、无圆角，宽度不超过 390，无横向溢出
    const sheetRect = sheet.getBoundingClientRect()
    const chapterRect = host!.querySelector<HTMLElement>('.stage-ch')!.getBoundingClientRect()
    expect(sheetRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(sheetRect.right).toBeLessThanOrEqual(390.5)
    expect(Math.abs(sheetRect.top - chapterRect.top)).toBeLessThanOrEqual(1)
    expect(Math.abs(sheetRect.bottom - chapterRect.bottom)).toBeLessThanOrEqual(1)
    expect(sheetRect.height).toBeGreaterThanOrEqual(600)
    expect(getComputedStyle(sheet).borderRadius).toBe('0px')
    expect(getComputedStyle(sheet).flexDirection).toBe('column')
    const body = sheet.querySelector<HTMLElement>('.pi-sheet-body')!
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth + 1)

    // 三格统计：严重/建议/待核实 + 总评
    const stats = [...sheet.querySelectorAll<HTMLElement>('.pi-stat')].map(cell => ({
      label: cell.querySelector('.pi-stat-label')?.textContent,
      value: cell.querySelector('.pi-stat-value')?.textContent,
      id: cell.dataset.stat,
    }))
    expect(stats).toEqual([
      { label: '严重', value: '1', id: 'error' },
      { label: '建议', value: '1', id: 'warning' },
      { label: '待核实', value: '1', id: 'unknown' },
    ])
    expect(getComputedStyle(sheet.querySelector<HTMLElement>(".pi-stat[data-stat='error'] .pi-stat-value")!).color).toBe('rgb(180, 35, 24)')
    expect(getComputedStyle(sheet.querySelector<HTMLElement>(".pi-stat[data-stat='warning'] .pi-stat-value")!).color).toBe('rgb(181, 71, 8)')
    expect(sheet.querySelector('.stage-ch-sheet-summary')?.textContent).toBe('节奏偏慢，有一处前后矛盾。')

    // 意见卡：类别·级别标签、引用原文、建议行；检查通过项折叠
    const [errorCard, warningCard, unknownCard] = reviewCards()
    expect(errorCard.querySelector('.stage-ch-issue-tag')?.textContent).toBe('严重问题 · 前后矛盾')
    expect(warningCard.querySelector('.stage-ch-issue-tag')?.textContent).toBe('改进建议 · 节奏')
    expect(unknownCard.querySelector('.stage-ch-issue-tag')?.textContent).toBe('待核实 · 本章必现')
    expect(errorCard.querySelector('.stage-ch-issue-quote')?.textContent).toContain('他想起母亲说过，这座车站在三十年前就该拆了。')
    expect(errorCard.querySelector('.stage-ch-issue-hint')?.textContent).toBe('强烈建议修复')
    expect([...sheet.querySelectorAll('details > summary')].map(node => node.textContent)).toContain('检查通过 1 项')
    expect(checkboxOf(errorCard).checked).toBe(true)
    expect(checkboxOf(warningCard).checked).toBe(true)
    expect(checkboxOf(unknownCard).checked).toBe(false)

    // 底部主按钮：计数 2 / 3，按 2 项意见修稿，完整可见不遮挡
    expect(sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('2 / 3')
    const cta = footerButton('按 2 项意见修稿')
    expect(cta).toBeTruthy()
    expect(cta.disabled).toBe(false)
    const ctaRect = cta.getBoundingClientRect()
    expect(ctaRect.height).toBeGreaterThanOrEqual(44)
    expect(ctaRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(ctaRect.right).toBeLessThanOrEqual(390.5)
    expect(ctaRect.bottom).toBeLessThanOrEqual(844.5)
    expect(ctaRect.top).toBeGreaterThanOrEqual(0)
    expect(ctaRect.width).toBeGreaterThanOrEqual(300)
    // 卡片动作按钮 ≥44px
    expect(cardButton(errorCard, '不修改此项').getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(cardButton(errorCard, '编辑').getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    // 勾选框 24×24 可见，点击热区 ≥44
    const checkBox = errorCard.querySelector<HTMLElement>('.pi-check-box')!
    expect(Math.round(checkBox.getBoundingClientRect().width)).toBeGreaterThanOrEqual(24)
    expect(errorCard.querySelector<HTMLElement>('.pi-check')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)

    // 整卡可点：把第三张卡滚进视口，点卡片右侧留白命中 label 的整卡命中层 → 勾选「待核实」计入修稿
    unknownCard.scrollIntoView({ block: 'center' })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    const hitPoint = { x: unknownCard.clientWidth - 6, y: 20 }
    const cardRect = unknownCard.getBoundingClientRect()
    const hit = document.elementFromPoint(cardRect.left + hitPoint.x, cardRect.top + hitPoint.y)
    expect(hit?.closest('label.pi-check')).not.toBeNull()
    await act(async () => { await userEvent.click(unknownCard, { position: hitPoint }) })
    await expect.poll(() => checkboxOf(unknownCard).checked).toBe(true)
    expect(sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('3 / 3')
    expect(footerButton('按 3 项意见修稿')).toBeTruthy()

    // 点意见正文也可切换勾选：取消严重项 → 2 / 3，取消其余两项 → 0 / 3 且主按钮禁用并提示
    await clickEl(errorCard.querySelector('.stage-ch-issue-text'))
    await expect.poll(() => checkboxOf(errorCard).checked).toBe(false)
    expect(sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('2 / 3')
    expect(footerButton('按 2 项意见修稿')).toBeTruthy()
    await clickEl(warningCard.querySelector('.stage-ch-issue-text'))
    await clickEl(unknownCard.querySelector('.stage-ch-issue-text'))
    await expect.poll(() => checkboxOf(warningCard).checked).toBe(false)
    expect(checkboxOf(unknownCard).checked).toBe(false)
    expect(sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('0 / 3')
    const zeroCta = footerButton('按 0 项意见修稿')
    expect(zeroCta.disabled).toBe(true)
    expect(sheet.querySelector('.pk-mr-foot-hint')?.textContent).toBe('至少勾选一项意见')

    // 重新勾选严重项与建议项 → 2 / 3
    await clickEl(errorCard.querySelector('.stage-ch-issue-text'))
    await clickEl(warningCard.querySelector('.stage-ch-issue-text'))
    await expect.poll(() => sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('2 / 3')

    // 不修改此项 / 重新选择
    await clickEl(cardButton(errorCard, '不修改此项'))
    await expect.poll(() => cardButton(errorCard, '重新选择')).toBeTruthy()
    expect(errorCard.querySelector('.stage-ch-issue-status')?.textContent).toBe('作者选择不修改')
    expect(sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('1 / 3')
    expect(footerButton('按 1 项意见修稿')).toBeTruthy()
    await clickEl(cardButton(errorCard, '重新选择'))
    await expect.poll(() => cardButton(errorCard, '不修改此项')).toBeTruthy()
    expect(checkboxOf(errorCard).checked).toBe(false)
    expect(sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('1 / 3')
    await clickEl(errorCard.querySelector('.stage-ch-issue-text'))
    await expect.poll(() => checkboxOf(errorCard).checked).toBe(true)
    expect(sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('2 / 3')

    // 添加我的意见：新卡默认展开编辑态，填入描述后自动计入；移除后回到 2 / 3
    await clickEl(sheet.querySelector('.stage-ch-add'))
    await expect.poll(() => reviewCards().length).toBe(4)
    const authorCard = reviewCards()[3]
    expect(authorCard.querySelector<HTMLInputElement>('input[aria-label="问题分类"]')?.value).toBe('作者补充')
    expect(authorCard.querySelector<HTMLSelectElement>('select[aria-label="严重程度"]')?.value).toBe('warning')
    const description = authorCard.querySelector<HTMLTextAreaElement>('textarea[aria-label="审稿问题"]')!
    expect(description.placeholder).toBe('写下要在这次修稿里解决的问题')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(description, '补一句灯塔的光，呼应开头的雾。')
      description.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await expect.poll(() => checkboxOf(authorCard).checked).toBe(true)
    expect(sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('3 / 4')
    expect(getComputedStyle(description).fontSize).toBe('16px')
    expect(description.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await clickEl(cardButton(authorCard, '移除'))
    await expect.poll(() => reviewCards().length).toBe(3)
    expect(sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('2 / 3')
    expect(footerButton('按 2 项意见修稿')).toBeTruthy()

    // 再添加一条并保留；展开总体修稿指导并填写
    await clickEl(sheet.querySelector('.stage-ch-add'))
    await expect.poll(() => reviewCards().length).toBe(4)
    const authorAgain = reviewCards()[3]
    const authorText = authorAgain.querySelector<HTMLTextAreaElement>('textarea[aria-label="审稿问题"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(authorText, '补一句灯塔的光，呼应开头的雾。')
      authorText.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await expect.poll(() => sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('3 / 4')
    const guidance = sheet.querySelector<HTMLDetailsElement>('details.stage-ch-guidance')!
    expect(guidance.open).toBe(false)
    await clickEl(guidance.querySelector('summary'))
    await expect.poll(() => guidance.open).toBe(true)
    const guidanceInput = guidance.querySelector<HTMLTextAreaElement>('textarea[aria-label="总体修稿指导"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(guidanceInput, '保持克制，不要一次说完。')
      guidanceInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // 滚动到报告底部后再确认主按钮仍完整可见、无横向溢出
    body.scrollTop = body.scrollHeight
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    const ctaAgain = footerButton('按 3 项意见修稿')
    const ctaAgainRect = ctaAgain.getBoundingClientRect()
    expect(ctaAgainRect.bottom).toBeLessThanOrEqual(844.5)
    expect(ctaAgainRect.top).toBeGreaterThanOrEqual(0)
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth + 1)

    // 修稿选项（模型单选）折叠可用：默认 refinement 路由模型 grok，可切换 glm
    const options = sheet.querySelector<HTMLDetailsElement>('.pk-mr-opts')!
    await clickEl(options.querySelector('summary'))
    await expect.poll(() => options.open).toBe(true)
    const modelSelect = options.querySelector<HTMLSelectElement>('select')!
    expect(modelSelect.value).toBe('grok')
    await act(async () => {
      modelSelect.value = 'glm'
      modelSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await expect.poll(() => modelSelect.value).toBe('glm')

    // 点「按 3 项意见修稿」：先保存不可变确认快照，再按选择的模型启动修稿，成功后收起报告
    await clickEl(footerButton('按 3 项意见修稿'))
    await vi.waitFor(() => expect(backend.writes('db:review-create')).toHaveLength(1))
    const created = backend.writes('db:review-create')[0]![0] as { content: string }
    const snapshot = parseHumanConfirmedReviewSnapshot(created.content)!
    expect(snapshot.authorGuidance).toBe('保持克制，不要一次说完。')
    expect(snapshot.summary).toBe('节奏偏慢，有一处前后矛盾。')
    expect(snapshot.items.filter(item => item.severity !== 'pass').map(item => ({ category: item.category, severity: item.severity, decision: item.decision, origin: item.origin, description: item.description }))).toEqual([
      { category: '前后矛盾', severity: 'error', decision: 'apply', origin: 'ai', description: '第 2 章写明母亲在他出生前离开。' },
      { category: '节奏', severity: 'warning', decision: 'apply', origin: 'ai', description: '晚点与道歉两句信息重叠。' },
      { category: '本章必现', severity: 'unknown', decision: 'ignore', origin: 'ai', description: '「不要回头」的伏笔是否回收，由你决定。' },
      { category: '作者补充', severity: 'warning', decision: 'apply', origin: 'author', description: '补一句灯塔的光，呼应开头的雾。' },
    ])
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    const [definition] = startWorkflow.mock.calls[0] as [{ title: string; generationModelId?: string }]
    expect(definition.title).toBe('第 3 章 · 审稿修复')
    expect(definition.generationModelId).toBe('glm')
    await expect.poll(() => mobileSheet()).toBeNull()
  })

  it('390px：点引用原文跳回正文选中并收起报告；找不到时保留报告并轻提示', async () => {
    const existing = '他想起母亲说过，这座车站在三十年前就该拆了。'
    const missing = '这一句早就删掉了。'
    const report = JSON.stringify({
      summary: '有一处前后矛盾。',
      items: [
        { category: '前后矛盾', severity: 'error', description: '与第 2 章冲突。', quote: existing },
        { category: '措辞', severity: 'warning', description: '这句改过。', quote: missing },
      ],
    })
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft, report)
    await mountShell(390, 844)
    await openDraft(draft.id)
    await expect.poll(() => mobileSheet()).not.toBeNull()
    await expect.poll(() => reviewCards().length).toBe(2)

    const [conflictCard, missingCard] = reviewCards()
    const missingJump = [...missingCard.querySelectorAll<HTMLButtonElement>('.stage-ch-issue-jump')].find(button => button.textContent?.includes('这一句早就删掉了'))!
    expect(missingJump.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await clickEl(missingJump)
    await expect.poll(() => page.getByText('正文里没找到这句，可能已经改过。').elements().length).toBeGreaterThan(0)
    expect(mobileSheet()).not.toBeNull()

    const existingJump = [...conflictCard.querySelectorAll<HTMLButtonElement>('.stage-ch-issue-jump')].find(button => button.textContent?.includes(existing))!
    await clickEl(existingJump)
    await expect.poll(() => mobileSheet()).toBeNull()
    const view = EditorView.findFromDOM(host!.querySelector<HTMLElement>('.cm-editor')!)!
    await expect.poll(() => view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(existing)
    expect(activeTab()?.content).toBe(ORIGINAL)
    expect(host!.querySelector('.cm-editor-annotation')).toBeNull()
  })

  it('390px：审稿通过无意见 → 显示定稿，添加我的意见后变按 1 项意见修稿，移除后回到定稿', async () => {
    const report = JSON.stringify({
      summary: '语言通顺，节奏稳。',
      items: [{ category: '措辞', severity: 'pass', description: '语言自然。' }],
    })
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft, report)
    await mountShell(390, 844)
    await openDraft(draft.id)
    await expect.poll(() => mobileSheet()).not.toBeNull()
    const sheet = mobileSheet()!
    expect([...sheet.querySelectorAll('.pi-stat-value')].map(node => node.textContent)).toEqual(['0', '0', '0'])
    expect(sheet.querySelector('.stage-ch-sheet-summary')?.textContent).toBe('语言通顺，节奏稳。')
    expect(reviewCards().length).toBe(0)
    expect([...sheet.querySelectorAll('.stage-ch-sheet-note')].map(node => node.textContent)).toContain('审稿通过，未发现问题')
    expect(footerButton('定稿')).toBeTruthy()
    expect(sheet.querySelector('.pk-mr-foot .stage-ch-sheet-count')?.textContent).toBe('0 / 0')

    await clickEl(sheet.querySelector('.stage-ch-add'))
    await expect.poll(() => reviewCards().length).toBe(1)
    expect(footerButton('按 1 项意见修稿')).toBeTruthy()
    expect(sheet.querySelector('.pk-mr-foot .stage-ch-sheet-count')?.textContent).toBe('1 / 1')
    await clickEl(cardButton(reviewCards()[0], '移除'))
    await expect.poll(() => reviewCards().length).toBe(0)
    expect(footerButton('定稿')).toBeTruthy()
    const body = sheet.querySelector<HTMLElement>('.pi-sheet-body')!
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth + 1)
  })

  it('390px：每条意见都选不修改此项 → 主按钮变确认不修改，确认后把弃修决定写进审稿记录', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    addUnverifiedFindings(backend.addReview(draft))
    await mountShell(390, 844)
    await openDraft(draft.id)
    await expect.poll(() => mobileSheet()).not.toBeNull()
    await expect.poll(() => reviewCards().length).toBe(3)
    const sheet = mobileSheet()!
    for (let left = 3; left > 0; left--) {
      const button = reviewCards().find(card => cardButton(card, '不修改此项'))!
      await clickEl(cardButton(button, '不修改此项'))
      await expect.poll(() => reviewCards().filter(card => cardButton(card, '重新选择')).length).toBe(4 - left)
    }
    expect(sheet.querySelector('.pk-mr-foot .stage-ch-sheet-count')?.textContent).toBe('0 / 3')
    expect(sheet.querySelector('.pk-mr-foot-hint')?.textContent).toBe('这些意见都不修改，确认后记进审稿记录')
    const confirm = footerButton('确认不修改')
    await clickEl(confirm)
    await vi.waitFor(() => expect(backend.writes('db:review-create')).toHaveLength(1))
    const snapshot = parseHumanConfirmedReviewSnapshot((backend.writes('db:review-create')[0]![0] as { content: string }).content)!
    expect(snapshot.items.filter(item => item.severity !== 'pass').map(item => item.decision)).toEqual(['waive', 'waive', 'waive'])
    expect(startWorkflow).not.toHaveBeenCalled()
    // 确认后与桌面一致：报告不自动关，底部提示改为「已确认不修改，可以在「更多」里定稿」
    await expect.poll(() => sheet.querySelector('.pk-mr-foot-hint')?.textContent).toBe('已确认不修改，可以在「更多」里定稿')
    expect(footerButton('按 0 项意见修稿').disabled).toBe(true)
    await clickEl(sheet.querySelector('.pi-sheet-head .pi-btn--icon'))
    await expect.poll(() => mobileSheet()).toBeNull()
  })
})

const MERGED_ORIGINAL_2_CUSTOM_4 = [
  '雨从傍晚开始就没有停过。',
  '最后一班列车晚点了十七分钟，广播里的道歉一遍遍落进空站台。',
  '他第三次展开信纸。',
  '他想起旧报纸上那则很短的消息。',
].join('\n\n')

describe('移动修稿差异确认（390×844 移动壳）', () => {
  it('待合并修稿在 390px 自动进入逐段差异卡：原文/修稿切换、保留原文/接受修稿、手动编辑、计数与完成修稿写入合并结果', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    const revision = backend.addRevision(draft)
    await mountShell(390, 844)
    await openDraft(draft.id)
    await expect.poll(() => host!.querySelector<HTMLElement>('.stage-ch-merge.pk-mr-merge')).not.toBeNull()
    await expect.poll(() => host!.querySelectorAll('.pk-mr-merge .pk-me-diff').length).toBe(2)

    expect(host!.querySelector('.stage-ch-sheet-slot .pk-mr-sheet')).toBeNull()
    const merge = host!.querySelector<HTMLElement>('.pk-mr-merge')!
    const scroller = host!.querySelector<HTMLElement>('.stage-ch-scroll')!
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1)
    expect(merge.querySelector('.stage-ch-hunk')).toBeNull()
    expect([...merge.querySelectorAll('button')].map(button => button.textContent?.trim())).not.toContain('用原稿')
    expect([...merge.querySelectorAll('button')].map(button => button.textContent?.trim())).not.toContain('完成合并')
    // 未改动段一行带过
    expect([...merge.querySelectorAll('.pk-mr-merge-same')].map(node => node.textContent)).toEqual(['第 1 段未改动', '第 3 段未改动'])
    const cards = () => [...merge.querySelectorAll<HTMLElement>('.pk-mr-merge .pk-me-diff')]
    const [card1, card2] = cards()
    const cardRect = card2.getBoundingClientRect()
    expect(cardRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(cardRect.right).toBeLessThanOrEqual(390.5)
    expect(card1.querySelector('.pk-me-diff-title')?.textContent).toBe('第 2 段')
    expect(card2.querySelector('.pk-me-diff-title')?.textContent).toBe('第 4 段')
    expect(card1.querySelector('.pk-me-diff-quote')?.textContent).toMatch(/^说明：原稿 \d+ 字 → 修稿 \d+ 字$/)

    const footer = () => [...merge.querySelectorAll<HTMLButtonElement>('.pk-mr-merge-bar button')]
    const primary = () => footer().find(button => button.classList.contains('pi-btn--primary'))!
    const cardButtonIn = (card: HTMLElement, name: string) =>
      [...card.querySelectorAll<HTMLButtonElement>('.pk-me-diff-btn')].find(button => button.textContent?.trim() === name)!
    const toggle = (card: HTMLElement, name: '原文' | '修稿') =>
      [...card.querySelectorAll<HTMLButtonElement>('.pk-me-diff-toggle button')].find(button => button.textContent?.trim() === name)!

    // 默认：保留原文（未采用），修稿视图显示新文本与绿色新增；可切到原文看红色删除
    expect(card1.dataset.status).toBe('kept')
    expect(card1.querySelector('[data-block="old"]')).toBeNull()
    expect(card1.querySelector('[data-block="new"]')?.textContent).toContain('最后一班列车晚点了十七分钟，广播里的道歉一遍遍落进空站台。')
    expect(card1.querySelectorAll('[data-block="new"] .pk-me-diff-add').length).toBeGreaterThan(0)
    expect(getComputedStyle(card1.querySelector<HTMLElement>('[data-block="new"] .pk-me-diff-add')!).textDecorationLine).toContain('underline')
    expect(card1.querySelector<HTMLElement>('.pk-me-diff-add')!.getBoundingClientRect().right).toBeLessThanOrEqual(cardRect.right + 0.5)
    const keep = () => cardButtonIn(card1, '保留原文')
    const accept = () => cardButtonIn(card1, '接受修稿')
    expect(keep().getAttribute('aria-pressed')).toBe('true')
    expect(accept().getAttribute('aria-pressed')).toBe('false')
    expect(keep().getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(accept().getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    // 两个按钮并排
    expect(Math.abs(keep().getBoundingClientRect().top - accept().getBoundingClientRect().top)).toBeLessThanOrEqual(1)
    expect(accept().getBoundingClientRect().left).toBeGreaterThanOrEqual(keep().getBoundingClientRect().right - 0.5)

    await clickEl(toggle(card1, '原文'))
    await expect.poll(() => Boolean(card1.querySelector('[data-block="old"]'))).toBe(true)
    expect(card1.querySelector('[data-block="new"]')).toBeNull()
    expect(toggle(card1, '原文').getAttribute('aria-pressed')).toBe('true')
    expect(toggle(card1, '修稿').getAttribute('aria-pressed')).toBe('false')
    expect(card1.querySelector('[data-block="old"]')?.textContent).toContain('最后一班列车晚点了十七分钟。广播里的女声重复着同一句道歉。')
    expect(card1.querySelectorAll('[data-block="old"] .pk-me-diff-del').length).toBeGreaterThan(0)
    expect(card1.querySelector<HTMLElement>('.pk-me-diff-del')!.getBoundingClientRect().right).toBeLessThanOrEqual(cardRect.right + 0.5)
    await clickEl(toggle(card1, '修稿'))
    await expect.poll(() => Boolean(card1.querySelector('[data-block="new"]'))).toBe(true)

    // 完成修稿按钮：初始 0 / 2，吸底可达
    const initialPrimary = primary()
    expect(initialPrimary.textContent).toContain('完成修稿（采用 0 / 2 段）')
    const initialPrimaryRect = initialPrimary.getBoundingClientRect()
    expect(initialPrimaryRect.height).toBeGreaterThanOrEqual(44)
    expect(initialPrimaryRect.bottom).toBeLessThanOrEqual(844.5)
    expect(initialPrimaryRect.bottom).toBeGreaterThan(650)
    expect(initialPrimaryRect.top).toBeGreaterThanOrEqual(0)
    expect(initialPrimaryRect.right).toBeLessThanOrEqual(390.5)
    expect(merge.querySelector('.pk-mr-merge-count')?.textContent).toBe('2 处改动：已选 0 处用修稿，0 处手动编辑')

    // 逐段接受/保留切换
    await clickEl(accept())
    await expect.poll(() => card1.dataset.status).toBe('accepted')
    expect(accept().getAttribute('aria-pressed')).toBe('true')
    expect(keep().getAttribute('aria-pressed')).toBe('false')
    expect(card1.querySelector('.pk-me-chip')?.textContent).toBe('已采用')
    expect(primary().textContent).toContain('完成修稿（采用 1 / 2 段）')
    expect(merge.querySelector('.pk-mr-merge-count')?.textContent).toBe('2 处改动：已选 1 处用修稿，0 处手动编辑')

    await clickEl(cardButtonIn(card2, '接受修稿'))
    await expect.poll(() => primary().textContent).toContain('完成修稿（采用 2 / 2 段）')
    expect(card2.dataset.status).toBe('accepted')
    await clickEl(cardButtonIn(card2, '保留原文'))
    await expect.poll(() => primary().textContent).toContain('完成修稿（采用 1 / 2 段）')
    expect(card2.dataset.status).toBe('kept')
    expect(cardButtonIn(card2, '保留原文').getAttribute('aria-pressed')).toBe('true')

    // 批量：全部用修稿 → 2 / 2；全部用原稿 → 0 / 2；再回全部用修稿
    const batchButton = (name: string) => [...merge.querySelectorAll<HTMLButtonElement>('.pk-mr-merge-batch button')].find(button => button.textContent?.trim() === name)!
    expect(batchButton('全部用原稿').getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await clickEl(batchButton('全部用修稿'))
    await expect.poll(() => primary().textContent).toContain('完成修稿（采用 2 / 2 段）')
    expect(cards().map(card => card.dataset.status)).toEqual(['accepted', 'accepted'])
    await clickEl(batchButton('全部用原稿'))
    await expect.poll(() => primary().textContent).toContain('完成修稿（采用 0 / 2 段）')
    expect(cards().map(card => card.dataset.status)).toEqual(['kept', 'kept'])
    await clickEl(batchButton('全部用修稿'))
    await expect.poll(() => primary().textContent).toContain('完成修稿（采用 2 / 2 段）')

    // 手动编辑：第 4 段改为作者手写文字，说明行与计数随之更新
    const items = [...merge.querySelectorAll<HTMLElement>('.pk-mr-merge-item')]
    expect(items.length).toBe(2)
    const manual = [...items[1]!.querySelectorAll<HTMLButtonElement>('.pk-mr-merge-item-foot button')].find(button => button.textContent?.trim() === '手动编辑')!
    expect(manual.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await clickEl(manual)
    const editArea = await vi.waitFor(() => {
      const area = merge.querySelector<HTMLTextAreaElement>('textarea[aria-label="第 4 段的合并文字"]')
      expect(area).not.toBeNull()
      return area!
    })
    expect(editArea.value).toBe('他想起旧报纸上说过，这座车站在三十年前就该拆了。')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(editArea, '他想起旧报纸上那则很短的消息。')
      editArea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await expect.poll(() => merge.querySelector('.pk-mr-merge-count')?.textContent).toBe('2 处改动：已选 1 处用修稿，1 处手动编辑')
    expect(primary().textContent).toContain('完成修稿（采用 1 / 2 段）')
    expect(card2.dataset.status).toBe('edit')
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1)
    bodyScrollCheck('第 4 段的合并文字', editArea)

    // 点底部「完成修稿（采用 1 / 2 段）」：沿用既有 completeMerge → db:revision-merge 写入逐段结果
    await clickEl(primary())
    await vi.waitFor(() => expect(backend.writes('db:revision-merge')).toHaveLength(1))
    const [mergeRequest] = backend.writes('db:revision-merge')[0] as [{ revisionId: number; targetDraftId: number; mergedContent: string }]
    expect(mergeRequest).toMatchObject({ revisionId: revision.id, targetDraftId: draft.id, mergedContent: MERGED_ORIGINAL_2_CUSTOM_4 })
    await expect.poll(() => host!.querySelector('.pk-mr-merge')).toBeNull()
    await expect.poll(() => backend.state.drafts.find(candidate => candidate.id === draft.id)?.content).toBe(MERGED_ORIGINAL_2_CUSTOM_4)
    expect(activeTab()?.content).toBe(MERGED_ORIGINAL_2_CUSTOM_4)
    await expect.poll(() => host!.querySelector<HTMLElement>('.cm-editor')).not.toBeNull()
    expect(host!.querySelector('.stage-ch-scroll')!.scrollWidth).toBeLessThanOrEqual(host!.querySelector<HTMLElement>('.stage-ch-scroll')!.clientWidth + 1)
  })

  it('390px：长英文/长中文段落正常换行不横向溢出；稍后再合并保留选择，重新打开修稿合并后仍在', async () => {
    const longOriginal = [
      ORIGINAL.split('\n\n')[0],
      `Supercalifragilisticexpialidocious-unbroken-token-${'a'.repeat(120)} 广播里的女声重复着同一句道歉。`,
      ORIGINAL.split('\n\n')[2],
      ORIGINAL.split('\n\n')[3],
    ].join('\n\n')
    const longRevised = [
      ORIGINAL.split('\n\n')[0],
      `Supercalifragilisticexpialidocious-unbroken-token-${'b'.repeat(140)} 广播里的道歉一遍遍落进空站台，${'很长的中文说明'.repeat(16)}。`,
      ORIGINAL.split('\n\n')[2],
      ORIGINAL.split('\n\n')[3],
    ].join('\n\n')
    const draft = backend.addDraft({ status: 'draft', content: longOriginal })
    const revision = backend.addRevision(draft)
    revision.content = longRevised
    await mountShell(390, 844)
    await openDraft(draft.id)
    await expect.poll(() => host!.querySelector<HTMLElement>('.pk-mr-merge')).not.toBeNull()
    const merge = host!.querySelector<HTMLElement>('.pk-mr-merge')!
    const scroller = host!.querySelector<HTMLElement>('.stage-ch-scroll')!
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1)
    const card = merge.querySelector<HTMLElement>('.pk-me-diff')!
    expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)
    for (const node of card.querySelectorAll<HTMLElement>('.pk-me-diff-text, .pk-me-diff-add, .pk-me-diff-del')) {
      expect(node.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)
    }
    // 选择「接受修稿」→ 稍后再合并 → 重新打开：选择仍在（沿用 useMergeSegments / store）
    await clickEl([...card.querySelectorAll<HTMLButtonElement>('.pk-me-diff-btn')].find(button => button.textContent?.trim() === '接受修稿'))
    await expect.poll(() => merge.querySelector<HTMLElement>('.pi-btn--primary')?.textContent).toContain('完成修稿（采用 1 / 1 段）')
    const later = [...merge.querySelectorAll<HTMLButtonElement>('.pk-mr-merge-bar button')].find(button => button.textContent?.trim() === '稍后再合并')!
    expect(later.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await clickEl(later)
    await expect.poll(() => host!.querySelector('.pk-mr-merge')).toBeNull()
    await expect.poll(() => host!.querySelector('.stage-ch-actions')).not.toBeNull()
    expect(host!.querySelector('.stage-ch-actions')?.textContent).toContain('打开修稿合并')
    await clickEl([...host!.querySelectorAll<HTMLButtonElement>('.stage-ch-actions button')].find(button => button.textContent?.trim() === '打开修稿合并'))
    await expect.poll(() => host!.querySelector<HTMLElement>('.pk-mr-merge')).not.toBeNull()
    await expect.poll(() => host!.querySelector<HTMLElement>('.pk-mr-merge .pi-btn--primary')?.textContent).toContain('完成修稿（采用 1 / 1 段）')
  })
})

function bodyScrollCheck(label: string, element: HTMLElement) {
  const scroller = host!.querySelector<HTMLElement>('.stage-ch-scroll')!
  expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1)
  expect(element.getAttribute('aria-label')).toBe(label)
  expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)
}

describe('桌面零回归（1280×800，data-mobile 不出现）', () => {
  it('1280px：审稿报告仍是桌面侧页（无 pk-mr 类/全屏结构），勾选计数与按 N 项意见修稿走原桌面逻辑', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    await mountShell(1280, 800)
    await openDraft(draft.id)
    await expect.poll(() => host!.querySelector('.pi-sheet')).not.toBeNull()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    expect(host!.querySelector<HTMLElement>('.stage-shell')!.dataset.mobile).toBeUndefined()
    for (const selector of ['.pk-mr-sheet', '.pk-mr-cta', '.pk-mr-foot', '.pk-mr-merge', '.pk-mr-anno', '.pk-me-dock', '.pk-me-acc']) {
      expect(host!.querySelector(selector), selector).toBeNull()
    }
    const sheet = host!.querySelector<HTMLElement>('.pi-sheet')!
    expect(sheet.classList.contains('pk-mr-sheet')).toBe(false)
    expect(sheet.getBoundingClientRect().width).toBeLessThan(500)
    expect(getComputedStyle(host!.querySelector<HTMLElement>('.stage-ch')!).flexDirection).toBe('row')
    const desktopPage = getComputedStyle(host!.querySelector<HTMLElement>('.stage-ch-page')!)
    expect(desktopPage.borderRadius).toBe('4px')
    expect(desktopPage.paddingLeft).not.toBe('16px')
    expect(host!.querySelector('.pi-sheet-foot .stage-ch-sheet-count')?.textContent).toBe('2 / 3')
    expect(host!.querySelector('.pi-sheet-foot .pk-mr-foot')).toBeNull()
    expect(sheet.querySelector('.stage-ch-sheet-foot')?.textContent).toContain('勾选的意见会用于修稿')

    // 桌面主按钮仍在章节动作条里（SplitAction），勾选变化同步计数
    const actionBar = host!.querySelector<HTMLElement>('.stage-ch-actions')!
    expect(actionBar.querySelector('.pi-split-main')?.textContent).toContain('按 2 项意见修稿')
    const unknownBox = [...sheet.querySelectorAll<HTMLElement>('.stage-ch-issue')].find(card => card.textContent?.includes('本章必现'))!.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => { unknownBox.click() })
    await expect.poll(() => actionBar.querySelector('.pi-split-main')?.textContent).toContain('按 3 项意见修稿')
    expect(sheet.querySelector('.stage-ch-sheet-count')?.textContent).toBe('3 / 3')
    // 桌面点引用不收起报告（仍是侧页），不改桌面行为
    const jump = [...sheet.querySelectorAll<HTMLButtonElement>('.stage-ch-issue-jump')].find(button => button.textContent?.includes('这座车站在三十年前就该拆了'))!
    await clickEl(jump)
    await expect.poll(() => host!.querySelector('.pi-sheet')).not.toBeNull()
    expect(EditorView.findFromDOM(host!.querySelector<HTMLElement>('.cm-editor')!)!).toBeTruthy()
  })

  it('1280px：修稿合并仍是桌面双栏 hunk + 完成合并，不出现移动差异卡/移动底栏', async () => {
    const draft = backend.addDraft({ status: 'draft' })
    backend.addReview(draft)
    backend.addRevision(draft)
    await mountShell(1280, 800)
    await openDraft(draft.id)
    await expect.poll(() => host!.querySelector('.stage-ch-merge')).not.toBeNull()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    expect(host!.querySelector<HTMLElement>('.stage-shell')!.dataset.mobile).toBeUndefined()
    const merge = host!.querySelector<HTMLElement>('.stage-ch-merge')!
    expect(merge.classList.contains('pk-mr-merge')).toBe(false)
    for (const selector of ['.pk-mr-merge', '.pk-mr-merge-bar', '.pk-me-diff', '.pk-mr-merge-summary']) {
      expect(host!.querySelector(selector), selector).toBeNull()
    }
    expect(host!.querySelectorAll('.stage-ch-hunk').length).toBe(2)
    expect(host!.querySelectorAll('.stage-ch-same').length).toBe(2)
    expect([...merge.querySelectorAll('.stage-ch-hunk-head b')].map(node => node.textContent)).toEqual(['第 2 段', '第 4 段'])
    expect(merge.querySelector('.stage-ch-actions-sticky')?.textContent).toContain('完成合并')
    expect(merge.querySelector('.stage-ch-actions-sticky')?.textContent).toContain('全部用原稿')
    expect(merge.querySelector('.stage-ch-actions-sticky')?.textContent).toContain('全部用修稿')
    expect(merge.querySelector('.stage-ch-actions-sticky')?.textContent).toContain('稍后再合并')
    // 桌面 SegmentedControl 交互照旧：选第 2 段用修稿 → 计数更新
    const group = page.getByRole('group', { name: '第 2 段用哪一版' })
    await act(async () => group.getByRole('button', { name: '用修稿' }).click())
    await expect.element(page.getByText('2 处改动：已选 1 处用修稿，0 处手动编辑')).toBeVisible()
    expect(host!.querySelector('.stage-ch-hunk')?.getAttribute('data-pick')).toBe('revised')
  })
})
