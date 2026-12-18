import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'
import { EditorView } from '@codemirror/view'
import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../../../styles/mobile.css'
import StageShell from '../../StageShell'
import InlineAnnotationReview from '../../../editor/InlineAnnotationReview'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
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

const ANNOTATED = '他第三次展开信纸。'
const INSTRUCTION = '补充信纸上的字，语气更克制'
const AFTER2 = ORIGINAL.replace('雨从傍晚开始就没有停过。', '雨从黄昏起就没有停过。').replace(ANNOTATED, '他第三次展开信纸，上面只有两个字：等我。')

let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>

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
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: chapterProject(), recentProjects: [] })
  setActiveProjectSessionContext(SESSION)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: false })
  useStageStore.setState({ work: null, spineFacts: null, chapterRequest: null, writeRequest: null, sheet: null, palette: null, focus: false, proseFind: null, mergeChoices: {} })
  useLLMStore.setState({ models: [generationModel('grok')], defaultModelId: 'grok', loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [], startWorkflow: vi.fn() as never, addLog: vi.fn() as never, getResourceConflict: (() => null) as never })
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

function viewOf(): EditorView {
  const editor = host!.querySelector<HTMLElement>('.cm-editor')
  expect(editor).not.toBeNull()
  return EditorView.findFromDOM(editor!)!
}

function installInlineMock(content = AFTER2) {
  const answer = backend.invoke.getMockImplementation()!
  let recovery: { view: { handle: object; status: string; artifacts: unknown[] }; modelId: string; sourceStatus: string; context: object } | null = null
  backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    if (channel === 'editor-inline:begin') {
      const input = (args[0] as { input: { documentText: string } }).input
      const documentHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.documentText))), byte => byte.toString(16).padStart(2, '0')).join('')
      const handle = { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: 'root', runId: 'batch' }
      recovery = { view: { handle, status: 'running', artifacts: [] }, modelId: 'grok', sourceStatus: 'current', context: { ...input, kind: 'author-draft', documentHash } }
      return recovery
    }
    if (channel === 'editor-inline:execute') {
      const run = { ...recovery!.view, status: 'completed', artifacts: [{ ...(recovery!.view as { handle: object }).handle, artifactId: 'proof', textHash: 'proof-hash', text: content, status: 'completed', compositionEligible: true }] }
      recovery = { ...recovery!, view: run }
      return { run, sourceStatus: 'current', outcome: { status: 'completed', content, finishReason: 'stop', receipt: { finishReason: 'stop' } } }
    }
    if (channel === 'editor-inline:read-recovery') return recovery
    if (channel === 'editor-inline:delivered') return undefined
    if (channel === 'db:annotation-commit') {
      const { draftId, after } = args[0] as { draftId: number; after: string }
      Object.assign(backend.state.drafts.find(draft => draft.id === draftId)!, { content: after })
      return { success: true }
    }
    return answer(channel, ...args)
  })
}

const annotationCommits = () => backend.invoke.mock.calls.filter(([channel]) => channel === 'db:annotation-commit')

async function annotateInMobile() {
  const view = viewOf()
  const start = ORIGINAL.indexOf(ANNOTATED)
  await act(async () => { view.dispatch({ selection: { anchor: start, head: start + ANNOTATED.length } }) })
  await expect.poll(() => host!.querySelector('.pk-me-selbar')).not.toBeNull()
  await clickEl(host!.querySelector('.pk-me-selbar [data-action="annotate"]'))
  await expect.poll(() => host!.querySelector('.cm-selbar-note')).not.toBeNull()
  const noteForm = host!.querySelector<HTMLElement>('.cm-selbar-note')!
  const noteRect = noteForm.getBoundingClientRect()
  expect(noteRect.left).toBeGreaterThanOrEqual(-0.5)
  expect(noteRect.right).toBeLessThanOrEqual(390.5)
  expect(host!.querySelector('.cm-selbar-note-input')?.getAttribute('aria-label')).toBe('批注意见')
  await act(async () => page.getByRole('textbox', { name: '批注意见' }).fill(INSTRUCTION))
  await clickEl(host!.querySelector('.cm-selbar-note button[type="submit"]'))
}

describe('移动批注与统一修改（390×844 移动壳）', () => {
  it('选区快捷条添加批注 → 底部批注抽屉（无溢出、触控 ≥44px）→ 统一修改逐处差异卡：红删绿增/编辑/单处接受/取消不改正文/接受全部保存', async () => {
    installInlineMock()
    const draft = backend.addDraft({ status: 'draft', content: ORIGINAL })
    await mountShell(390, 844)
    await openDraft(draft.id)
    await expect.poll(() => host!.querySelector('.cm-editor')).not.toBeNull()
    await expect.poll(() => host!.querySelector('.pk-me-acc')).not.toBeNull()
    expect(host!.querySelector('.cm-annotations')).toBeNull()

    await annotateInMobile()
    await expect.poll(() => host!.querySelector('.cm-annotations')).not.toBeNull()
    const dock = host!.querySelector<HTMLElement>('.stage-ch-sheet-slot .cm-annotations')!
    expect(dock.textContent).toContain(INSTRUCTION)
    expect(dock.querySelector('.cm-annotation-quote')?.textContent).toBe(ANNOTATED)
    expect(host!.querySelector('.cm-editor-annotation')?.textContent).toBe(ANNOTATED)
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
    // 底部抽屉风格：贴底槽、宽度不超出 390、底部让出 48dp 键盘快捷条
    const dockRect = dock.getBoundingClientRect()
    const accRect = host!.querySelector<HTMLElement>('.pk-me-acc')!.getBoundingClientRect()
    expect(dockRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(dockRect.right).toBeLessThanOrEqual(390.5)
    expect(dockRect.bottom).toBeLessThanOrEqual(accRect.top + 1)
    expect(dock.scrollWidth).toBeLessThanOrEqual(dock.clientWidth + 1)
    expect(dock.querySelector('.cm-annotation-quote')?.textContent).toBe(ANNOTATED)
    // 触控尺寸：清空/删除/统一修改 ≥44px
    const clearButton = dock.querySelector<HTMLButtonElement>('.cm-annotations-head .pi-btn')!
    const deleteButton = dock.querySelector<HTMLButtonElement>('.cm-annotation > .pi-btn')!
    const unifyButton = [...dock.querySelectorAll<HTMLButtonElement>('.cm-annotations-foot .pi-btn')].find(button => button.textContent?.includes('统一修改（1）'))!
    expect(clearButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(deleteButton.getBoundingClientRect().width).toBeGreaterThanOrEqual(44)
    expect(deleteButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(unifyButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    // 底部操作列纵向排布：说明在上、主按钮独占一行
    const foot = dock.querySelector<HTMLElement>('.cm-annotations-foot')!
    expect(getComputedStyle(foot).flexDirection).toBe('column')
    expect(unifyButton.getBoundingClientRect().width).toBeGreaterThanOrEqual(250)
    expect(viewOf().state.doc.toString()).toBe(ORIGINAL)

    // 统一修改 → 进入移动差异审阅
    await clickEl(unifyButton)
    await expect.poll(() => host!.querySelector('.inline-annotation-review.pk-mr-anno')).not.toBeNull()
    await expect.poll(() => host!.querySelectorAll('.pk-mr-anno .pk-me-diff').length).toBe(2)
    const review = host!.querySelector<HTMLElement>('.pk-mr-anno')!
    expect(review.getAttribute('aria-label')).toBe('批注修改对比')
    expect(host!.querySelector('.cm-annotations')).toBeNull()
    const scroller = host!.querySelector<HTMLElement>('.stage-ch-scroll')!
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1)
    expect(review.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)
    // 说明句 + 图例 + 逐处卡片（红删绿增）
    expect(review.querySelector('.pk-mr-anno-note')?.textContent).toContain('红色为删除，绿色为新增')
    expect([...review.querySelectorAll('.pk-mr-legend-item')].map(node => node.textContent)).toEqual(['删除', '新增'])
    const cards = () => [...review.querySelectorAll<HTMLElement>('.pk-me-diff')]
    const [card1, card2] = cards()
    expect(cards().map(card => card.querySelector('.pk-me-diff-title')?.textContent)).toEqual(['修改 1', '批注 2'])
    expect(card2.querySelector('.pk-me-diff-quote')?.textContent).toBe(INSTRUCTION)
    expect(card1.querySelector('[data-block="old"] .pk-me-diff-del')?.textContent).toBe('傍晚开始')
    expect(card1.querySelector('[data-block="new"] .pk-me-diff-add')?.textContent).toBe('黄昏起')
    expect(getComputedStyle(card1.querySelector<HTMLElement>('.pk-me-diff-del')!).textDecorationLine).toContain('line-through')
    expect(getComputedStyle(card1.querySelector<HTMLElement>('.pk-me-diff-add')!).textDecorationLine).toContain('underline')
    expect(card2.querySelector('[data-block="old"] .pk-me-diff-placeholder')?.textContent).toBe('（原文为空，新增段落）')
    expect(card2.querySelector('[data-block="new"] .pk-me-diff-add')?.textContent).toBe('，上面只有两个字：等我')
    for (const card of cards()) {
      expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)
      expect(card.querySelectorAll('.pk-me-diff-text').length).toBe(2)
    }

    // 吸底底栏：取消 / 接受全部（2 处），高 ≥44px
    const footButtons = () => [...review.querySelectorAll<HTMLButtonElement>('.pk-mr-anno-foot-actions .pi-btn')]
    const cancelButton = () => footButtons().find(button => button.textContent?.trim() === '取消')!
    const acceptAllButton = () => footButtons().find(button => button.textContent?.includes('接受全部'))!
    expect(footButtons().map(button => button.textContent?.trim())).toEqual(['取消', '接受全部（2 处）'])
    const acceptAllRect = acceptAllButton().getBoundingClientRect()
    expect(acceptAllRect.height).toBeGreaterThanOrEqual(44)
    expect(acceptAllRect.right).toBeLessThanOrEqual(390.5)
    expect(cancelButton().getBoundingClientRect().height).toBeGreaterThanOrEqual(44)

    // 编辑第一处：展开 textarea，改成「清晨」，再点「接受」仅标该处已采用（未全部接受不提交）
    const cardButton = (card: HTMLElement, label: string) =>
      [...card.querySelectorAll<HTMLButtonElement>('.pk-me-diff-btn')].find(button => button.textContent?.trim() === label)!
    expect(cardButton(card1, '接受').getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(cardButton(card1, '重新生成').getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await clickEl(cardButton(card1, '编辑'))
    await expect.poll(() => Boolean(review.querySelector('textarea[aria-label="编辑修改 1"]'))).toBe(true)
    const editArea = review.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑修改 1"]')!
    expect(editArea.value).toBe('黄昏起')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(editArea, '清晨')
      editArea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(cardButton(card1, '收起')).toBeTruthy()
    await clickEl(cardButton(card1, '接受'))
    await expect.poll(() => card1.dataset.status).toBe('accepted')
    expect(card1.querySelector('.pk-me-chip')?.textContent).toBe('已采用')
    expect(review.querySelector('textarea[aria-label="编辑修改 1"]')).toBeNull()
    expect(card1.querySelector('[data-block="new"] .pk-me-diff-add')?.textContent).toBe('清晨')
    expect(card1.textContent).toContain('清晨')
    expect(card2.dataset.status).toBe('pending')
    expect(annotationCommits()).toHaveLength(0)
    expect(viewOf().state.doc.toString()).toBe(ORIGINAL)

    // 取消：丢弃本次统一修改，正文不变，批注仍在（可重新统一修改）
    await clickEl(cancelButton())
    await expect.poll(() => host!.querySelector('.pk-mr-anno')).toBeNull()
    await expect.poll(() => host!.querySelector('.cm-annotations')).not.toBeNull()
    expect(host!.querySelector('.cm-annotations')?.textContent).toContain(INSTRUCTION)
    expect(viewOf().state.doc.toString()).toBe(ORIGINAL)
    expect(annotationCommits()).toHaveLength(0)

    // 再次统一修改 → 接受全部（2 处）：沿用既有提交 → db:annotation-commit 写回正文并清空批注
    const again = [...host!.querySelectorAll<HTMLButtonElement>('.cm-annotations-foot .pi-btn')].find(button => button.textContent?.includes('统一修改（1）'))!
    await clickEl(again)
    await expect.poll(() => host!.querySelectorAll('.pk-mr-anno .pk-me-diff').length).toBe(2)
    const reviewAgain = host!.querySelector<HTMLElement>('.pk-mr-anno')!
    expect((reviewAgain.querySelectorAll('.pk-me-diff')[0] as HTMLElement).querySelector('[data-block="new"] .pk-me-diff-add')?.textContent).toBe('黄昏起')
    const acceptAllAgain = [...reviewAgain.querySelectorAll<HTMLButtonElement>('.pk-mr-anno-foot-actions .pi-btn')].find(button => button.textContent?.includes('接受全部（2 处）'))!
    await clickEl(acceptAllAgain)
    await vi.waitFor(() => expect(annotationCommits()).toHaveLength(1))
    const payload = annotationCommits()[0]![1] as { draftId: number; before: string; after: string; annotations: Array<{ instruction: string; selectedText: string }> }
    expect(payload).toMatchObject({ draftId: draft.id, before: ORIGINAL, after: AFTER2 })
    expect(payload.annotations.map(annotation => ({ instruction: annotation.instruction, selectedText: annotation.selectedText })))
      .toEqual([{ instruction: INSTRUCTION, selectedText: ANNOTATED }])
    await expect.poll(() => host!.querySelector('.pk-mr-anno')).toBeNull()
    await expect.poll(() => viewOf().state.doc.toString()).toBe(AFTER2)
    expect(host!.querySelector('.cm-annotations')).toBeNull()
    expect(useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)?.content).toBe(AFTER2)
    expect(backend.state.drafts.find(candidate => candidate.id === draft.id)?.content).toBe(AFTER2)
    expect(host!.querySelector('.stage-ch-scroll')!.scrollWidth).toBeLessThanOrEqual(host!.querySelector<HTMLElement>('.stage-ch-scroll')!.clientWidth + 1)
  })

  it('390px：批注历史版本折叠区在移动版可展开，只读展示批注与红删绿增全文且不横向溢出', async () => {
    const answer = backend.invoke.getMockImplementation()!
    backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'db:annotation-history-list') {
        return [{
          id: 1,
          version: 2,
          before: ORIGINAL,
          after: AFTER2,
          annotations: [{ id: 'note-1', from: 30, to: 39, selectedText: ANNOTATED, instruction: INSTRUCTION }],
          createdAt: '2026-10-13 21:30:00',
        }]
      }
      return answer(channel, ...args)
    })
    const draft = backend.addDraft({ status: 'draft', content: ORIGINAL })
    await mountShell(390, 844)
    await openDraft(draft.id)
    await expect.poll(() => host!.querySelector('.annotation-revision-history')).not.toBeNull()
    const history = host!.querySelector<HTMLDetailsElement>('details.annotation-revision-history')!
    expect(history.querySelector(':scope > summary')?.textContent).toBe('批注历史版本（1）')
    expect(history.open).toBe(false)
    expect(history.querySelector<HTMLElement>(':scope > summary')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await clickEl(history.querySelector(':scope > summary'))
    await expect.poll(() => history.open).toBe(true)
    const entry = history.querySelector<HTMLDetailsElement>('details details')!
    expect(entry.querySelector('summary')?.textContent).toMatch(/^草稿 v2 · .* · 新增 \d+ 处，删除 \d+ 处$/)
    expect(entry.querySelector<HTMLElement>('summary')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await clickEl(entry.querySelector('summary'))
    await expect.poll(() => entry.open).toBe(true)
    expect(entry.querySelector('.cm-annotation-quote')?.textContent).toBe(ANNOTATED)
    expect(entry.querySelector('.cm-annotation p')?.textContent).toBe(INSTRUCTION)
    const prose = entry.querySelector<HTMLElement>('.inline-annotation-prose')!
    expect(prose.querySelectorAll('del').length).toBeGreaterThan(0)
    expect(prose.querySelectorAll('ins').length).toBeGreaterThan(0)
    expect(prose.textContent).toContain('上面只有两个字：等我')
    expect(getComputedStyle(prose).fontSize).toBe('16px')
    const scroller = host!.querySelector<HTMLElement>('.stage-ch-scroll')!
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1)
    expect(prose.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)
    expect(host!.querySelector('.pk-me-acc')).not.toBeNull()
  })
})

describe('InlineAnnotationReview 独立挂载：data-mobile 作用域判定与提交失败提示', () => {
  it('390px 且祖先 data-mobile=true：走移动差异卡（无桌面 inline-annotation-prose / 固定右下 footer）；提交失败在底部显示红字原因并保留修改', async () => {
    await page.viewport(390, 844)
    const commit = vi.fn(async () => { throw new Error('SOURCE_DRAFT_CHANGED') })
    const cancel = vi.fn()
    host = document.createElement('div')
    host.style.cssText = 'width:390px;height:844px;display:flex;flex-direction:column'
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(
      <div className="paper-ink stage-shell" data-mobile="true" data-theme="light" style={{ width: 390, height: 844, display: 'flex', flexDirection: 'column' }}>
        <div className="stage-ch" style={{ height: '100%' }}>
          <div className="stage-ch-scroll" style={{ overflowY: 'auto', padding: '16px' }}>
            <article className="stage-ch-page">
              <InlineAnnotationReview before="春风吹过山坡，天色明亮。" after="秋风吹过山坡，天色昏暗。" annotations={[]} onCommit={commit} onCancel={cancel} />
            </article>
          </div>
        </div>
      </div>,
    ))
    await expect.poll(() => host!.querySelector('.inline-annotation-review.pk-mr-anno')).not.toBeNull()
    expect(host!.querySelector('.inline-annotation-prose')).toBeNull()
    expect(host!.querySelector('.inline-annotation-footer')).toBeNull()
    expect(host!.querySelector('.pk-mr-anno-note')?.textContent).toContain('逐处查看、编辑或接受')
    const cards = [...host!.querySelectorAll<HTMLElement>('.pk-mr-anno .pk-me-diff')]
    expect(cards.length).toBe(2)
    expect(cards.map(card => card.querySelector('.pk-me-diff-title')?.textContent)).toEqual(['修改 1', '修改 2'])
    expect(cards[0]!.querySelector('.pk-me-diff-del')?.textContent).toBe('春')
    expect(cards[0]!.querySelector('.pk-me-diff-add')?.textContent).toBe('秋')
    // 重新生成按钮存在且默认可用（真实调用见桌面测试）；逐处接受/取消可控
    expect(cards[0]!.querySelectorAll('.pk-me-diff-btn').length).toBe(3)
    const footer = host!.querySelector<HTMLElement>('.pk-mr-anno-foot')!
    const acceptAll = [...footer.querySelectorAll<HTMLButtonElement>('.pi-btn')].find(button => button.textContent?.includes('接受全部（2 处）'))!
    await clickEl(acceptAll)
    await vi.waitFor(() => expect(commit).toHaveBeenCalledOnce())
    expect(commit).toHaveBeenCalledWith('秋风吹过山坡，天色昏暗。')
    await expect.poll(() => footer.querySelector('[role="alert"]')?.textContent)
      .toBe('正文或来源已变化，这次修改不能保存。取消后可重新统一修改。')
    // 失败后修改仍在
    expect(host!.querySelectorAll('.pk-mr-anno .pk-me-diff').length).toBe(2)
    expect(host!.querySelector('.inline-annotation-review.pk-mr-anno')).not.toBeNull()
    // 取消回调仍可用
    const cancelButton = [...footer.querySelectorAll<HTMLButtonElement>('.pi-btn')].find(button => button.textContent?.trim() === '取消')!
    await clickEl(cancelButton)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('1280px 桌面（无 data-mobile）：仍是桌面内联逐段审阅 DOM（inline-annotation-prose / inline-annotation-footer），不出现移动差异卡', async () => {
    await page.viewport(1280, 800)
    host = document.createElement('div')
    host.style.cssText = 'width:1280px;height:800px;display:flex;flex-direction:column'
    document.body.append(host)
    root = createRoot(host)
    const commit = vi.fn(async () => {})
    await act(async () => root!.render(
      <div className="paper-ink stage-shell" style={{ width: 1280, height: 800, display: 'flex', flexDirection: 'column' }}>
        <InlineAnnotationReview before="春风吹过山坡，天色明亮。" after="秋风吹过山坡，天色昏暗。" annotations={[]} onCommit={commit} onCancel={() => {}} />
      </div>,
    ))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(host!.querySelector('.stage-shell')?.hasAttribute('data-mobile')).toBe(false)
    expect(host!.querySelector('.inline-annotation-review')).not.toBeNull()
    expect(host!.querySelector('.inline-annotation-review')?.classList.contains('pk-mr-anno')).toBe(false)
    expect(host!.querySelector('.inline-annotation-prose')).not.toBeNull()
    expect(host!.querySelector('.inline-annotation-prose del')?.textContent).toBeTruthy()
    expect(host!.querySelector('.inline-annotation-prose ins')?.textContent).toBeTruthy()
    expect(host!.querySelector('.inline-annotation-footer')).not.toBeNull()
    for (const selector of ['.pk-mr-anno', '.pk-mr-anno-foot', '.pk-me-diff', '.pk-mr-legend']) {
      expect(host!.querySelector(selector), selector).toBeNull()
    }
    expect([...host!.querySelectorAll<HTMLButtonElement>('.inline-annotation-footer .pi-btn')].map(button => button.textContent?.trim())).toEqual(['取消', '接受全部'])
    // 桌面原有内联交互照旧：点查看修改 → 接受 → 全部接受提交
    await act(async () => page.getByRole('button', { name: '查看修改 1' }).click())
    await act(async () => page.getByRole('button', { name: '接受', exact: true }).click())
    await act(async () => page.getByRole('button', { name: '接受全部' }).click())
    expect(commit).toHaveBeenCalledWith('秋风吹过山坡，天色昏暗。')
    expect(annotationCommits()).toHaveLength(0)
  })
})
