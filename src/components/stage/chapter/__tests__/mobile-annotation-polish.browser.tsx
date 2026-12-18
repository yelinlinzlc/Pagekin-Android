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
const REFINED = '他第三次缓缓展开那张信纸。'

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

async function openDraft(content = ORIGINAL) {
  const draft = backend.addDraft({ status: 'draft', content })
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const listed = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draft.id)!
  await act(async () => { await openDraftTab(listed, '第 3 章 · 雨夜车站', SESSION) })
  await expect.poll(() => host!.querySelector('.stage-ch-actions .pi-btn')).not.toBeNull()
  await expect.poll(() => host!.querySelector('.cm-line')?.textContent).toBe(ORIGINAL.split('\n')[0])
  return draft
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

async function selectAnnotated() {
  const view = viewOf()
  const start = ORIGINAL.indexOf(ANNOTATED)
  await act(async () => { view.dispatch({ selection: { anchor: start, head: start + ANNOTATED.length } }) })
  await expect.poll(() => host!.querySelector('.pk-me-selbar')).not.toBeNull()
  return view
}

function installInlineMock(content: string) {
  const answer = backend.invoke.getMockImplementation()!
  let recovery: { view: { handle: object; status: string; artifacts: unknown[] }; modelId: string; sourceStatus: string; context: object } | null = null
  backend.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
    if (channel === 'editor-inline:begin') {
      const input = (args[0] as { input: { documentText: string } }).input
      const documentHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input.documentText))), byte => byte.toString(16).padStart(2, '0')).join('')
      const handle = { projectId: SESSION.projectId, epoch: SESSION.leaseId, rootActionId: 'root', runId: 'preview' }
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
    if (channel === 'editor-inline:cancel') {
      recovery = { ...recovery!, view: { ...recovery!.view, status: 'cancelled' } }
      return recovery.view
    }
    return answer(channel, ...args)
  })
}

function expectTouch(target: Element | null, label: string) {
  expect(target, label).toBeTruthy()
  const rect = target!.getBoundingClientRect()
  expect(rect.height, `${label} 高度`).toBeGreaterThanOrEqual(43.5)
  expect(rect.width, `${label} 宽度`).toBeGreaterThanOrEqual(43.5)
}

describe('D-05 批注移动化收尾（390px）', () => {
  it('添加批注改为底部面板（引用/字数/编辑/关闭×/取消）→ 提交后批注列表抽屉；关闭/遮罩/定位收起后由「批注 N」chip 重新打开，删除后消失', async () => {
    await mountShell(390, 844)
    await openDraft()
    const view = await selectAnnotated()
    expect(host!.querySelector('.cm-selbar')).toBeNull()

    await clickEl(host!.querySelector('.pk-me-selbar [data-action="annotate"]'))
    await expect.poll(() => host!.querySelector('.pk-me-sheet[data-kind="note"]')).not.toBeNull()
    const sheet = () => host!.querySelector<HTMLElement>('.pk-me-sheet')!
    expect(host!.querySelector('.cm-selbar')).toBeNull()
    expect(host!.querySelector('.cm-selbar-note')).not.toBeNull()
    expect(sheet().getAttribute('role')).toBe('region')
    expect(sheet().getAttribute('aria-label')).toBe('添加批注')
    expect(sheet().querySelector('.pk-me-note-quote-text')?.textContent).toBe(`“${ANNOTATED}”`)
    expect(sheet().querySelector('.pk-me-note-count')?.textContent).toBe('0/2000')

    // 底部面板贴在键盘快捷条上方、不超出 390px、无横向溢出
    const sheetRect = sheet().getBoundingClientRect()
    const accRect = host!.querySelector<HTMLElement>('.pk-me-acc')!.getBoundingClientRect()
    expect(sheetRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(sheetRect.right).toBeLessThanOrEqual(390.5)
    expect(sheetRect.bottom).toBeLessThanOrEqual(accRect.top + 1)
    expect(sheet().scrollWidth).toBeLessThanOrEqual(sheet().clientWidth + 1)

    const textarea = sheet().querySelector<HTMLTextAreaElement>('.cm-selbar-note-input')!
    expect(textarea.getAttribute('aria-label')).toBe('批注意见')
    expectTouch(sheet().querySelector('.pk-me-sheet-close'), '关闭面板')
    expectTouch(sheet().querySelector('.pk-me-note-quote-close'), '取消选区')
    expectTouch(sheet().querySelector('.cm-selbar-note button[type="submit"]'), '添加批注')
    expectTouch(sheet().querySelector('.cm-selbar-note button[type="button"]'), '取消')
    expect(sheet().querySelector<HTMLButtonElement>('.cm-selbar-note button[type="submit"]')!.disabled).toBe(true)

    // 编辑批注文字：字数随输入更新，清空后主按钮禁用
    await act(async () => page.getByRole('textbox', { name: '批注意见' }).fill('改'))
    expect(sheet().querySelector('.pk-me-note-count')?.textContent).toBe('1/2000')
    expect(sheet().querySelector<HTMLButtonElement>('.cm-selbar-note button[type="submit"]')!.disabled).toBe(false)
    await act(async () => page.getByRole('textbox', { name: '批注意见' }).fill(INSTRUCTION))
    expect(sheet().querySelector('.pk-me-note-count')?.textContent).toBe(`${Array.from(INSTRUCTION).length}/2000`)

    // 关闭面板 ×：不改正文、不新增批注，选区仍在 → 快捷条回来
    await clickEl(sheet().querySelector('.pk-me-sheet-close'))
    await expect.poll(() => host!.querySelector('.pk-me-sheet')).toBeNull()
    expect(host!.querySelector('.cm-annotations')).toBeNull()
    expect(view.state.doc.toString()).toBe(ORIGINAL)
    await expect.poll(() => host!.querySelector('.pk-me-selbar')).not.toBeNull()

    // 再次打开并提交
    await clickEl(host!.querySelector('.pk-me-selbar [data-action="annotate"]'))
    await expect.poll(() => host!.querySelector('.pk-me-sheet')).not.toBeNull()
    await act(async () => page.getByRole('textbox', { name: '批注意见' }).fill(INSTRUCTION))
    await clickEl(host!.querySelector('.cm-selbar-note button[type="submit"]'))
    await expect.poll(() => host!.querySelector('.cm-annotations')).not.toBeNull()
    expect(host!.querySelector('.pk-me-sheet')).toBeNull()
    expect(host!.querySelector('.cm-selbar')).toBeNull()
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
    const dock = host!.querySelector<HTMLElement>('.stage-ch-sheet-slot .cm-annotations')!
    expect(dock.textContent).toContain('本章批注 · 1')
    expect(dock.textContent).toContain(INSTRUCTION)
    expect(dock.querySelector('.cm-annotation-quote')?.textContent).toBe(ANNOTATED)
    expect(host!.querySelector('.pk-m-anno-scrim')).not.toBeNull()
    expect(host!.querySelector('.cm-editor-annotation')?.textContent).toBe(ANNOTATED)
    expectTouch(dock.querySelector('.pk-me-anno-close'), '关闭批注列表')
    expect(dock.scrollWidth).toBeLessThanOrEqual(dock.clientWidth + 1)

    // 关闭列表：无遮罩/列表，出现「批注 N」chip
    await clickEl(dock.querySelector('.pk-me-anno-close'))
    await expect.poll(() => host!.querySelector('.cm-annotations')).toBeNull()
    expect(host!.querySelector('.pk-m-anno-scrim')).toBeNull()
    const chip = () => host!.querySelector<HTMLButtonElement>('.pk-me-anno-chip')
    await expect.poll(() => chip()).not.toBeNull()
    expect(chip()!.textContent?.trim()).toBe('批注 1')
    expectTouch(chip(), '批注 N chip')
    expect(chip()!.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)

    // 点 chip 重新打开；点遮罩收起
    await clickEl(chip())
    await expect.poll(() => host!.querySelector('.cm-annotations')).not.toBeNull()
    expect(host!.querySelector('.pk-m-anno-scrim')).not.toBeNull()
    expect(chip()).toBeNull()
    await clickEl(host!.querySelector('.pk-m-anno-scrim'))
    await expect.poll(() => host!.querySelector('.cm-annotations')).toBeNull()
    await expect.poll(() => chip()).not.toBeNull()

    // 点批注引用定位：选中原文并收起列表
    await clickEl(chip())
    await expect.poll(() => host!.querySelector('.cm-annotations')).not.toBeNull()
    await clickEl(host!.querySelector('.cm-annotation-quote'))
    await expect.poll(() => host!.querySelector('.cm-annotations')).toBeNull()
    const sel = view.state.selection.main
    expect(view.state.sliceDoc(sel.from, sel.to)).toBe(ANNOTATED)
    await expect.poll(() => chip()).not.toBeNull()

    // 删除最后一条批注：列表与 chip 都消失，正文标记清除
    await clickEl(chip())
    await expect.poll(() => host!.querySelector('.cm-annotations')).not.toBeNull()
    await clickEl(host!.querySelector('.cm-annotation > .pi-btn'))
    await expect.poll(() => host!.querySelector('.cm-annotations')).toBeNull()
    expect(chip()).toBeNull()
    expect(host!.querySelector('.cm-editor-annotation')).toBeNull()
    expect(view.state.doc.toString()).toBe(ORIGINAL)
  })

  it('AI 预览改为底部面板（润色）：长文本换行滚动、不溢出、按钮 ≥44；取消不改正文，再次预览替换写回并同步标签', async () => {
    const longResult = Array.from({ length: 24 }, (_, index) => `第 ${index + 1} 句：${REFINED}`).join('')
    installInlineMock(longResult)
    await mountShell(390, 844)
    await openDraft()
    const view = await selectAnnotated()

    await clickEl(host!.querySelector('.pk-me-selbar [data-action="refine"]'))
    await expect.poll(() => host!.querySelector('.pk-me-sheet[data-kind="preview"]')).not.toBeNull()
    await expect.poll(() => host!.querySelector('.pk-me-sheet .cm-selbar-text')?.textContent).toBe(longResult)
    const sheet = host!.querySelector<HTMLElement>('.pk-me-sheet')!
    expect(host!.querySelector('.cm-selbar')).toBeNull()
    expect(sheet.getAttribute('aria-label')).toBe('润色预览')
    expect(sheet.querySelector('.cm-selbar-title')?.textContent).toContain('润色预览')
    const sheetRect = sheet.getBoundingClientRect()
    const accRect = host!.querySelector<HTMLElement>('.pk-me-acc')!.getBoundingClientRect()
    expect(sheetRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(sheetRect.right).toBeLessThanOrEqual(390.5)
    expect(sheetRect.top).toBeGreaterThanOrEqual(-0.5)
    expect(sheetRect.bottom).toBeLessThanOrEqual(accRect.top + 1)
    expect(sheet.scrollWidth).toBeLessThanOrEqual(sheet.clientWidth + 1)
    const scroller = sheet.querySelector<HTMLElement>('.pk-me-sheet-scroll')!
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight)
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth + 1)
    const textEl = sheet.querySelector<HTMLElement>('.cm-selbar-text')!
    expect(textEl.scrollWidth).toBeLessThanOrEqual(textEl.clientWidth + 1)
    expectTouch(sheet.querySelector('.pk-me-sheet-close'), '关闭预览')
    const actionButtons = [...sheet.querySelectorAll<HTMLButtonElement>('.cm-selbar-actions .pi-btn')]
    expect(actionButtons.map(button => button.textContent?.trim())).toEqual(['复制', '取消', '替换'])
    for (const button of actionButtons) expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)

    // 取消：不改正文，选区保留 → 快捷条回来
    await clickEl(actionButtons.find(button => button.textContent?.trim() === '取消'))
    await expect.poll(() => host!.querySelector('.pk-me-sheet')).toBeNull()
    expect(view.state.doc.toString()).toBe(ORIGINAL)
    await expect.poll(() => host!.querySelector('.pk-me-selbar')).not.toBeNull()
    expect(host!.querySelector('.cm-selbar')).toBeNull()

    // 再次润色并替换：写回正文并同步受控标签
    await clickEl(host!.querySelector('.pk-me-selbar [data-action="refine"]'))
    await expect.poll(() => host!.querySelector('.pk-me-sheet[data-kind="preview"]')).not.toBeNull()
    await expect.poll(() => host!.querySelector('.pk-me-sheet .cm-selbar-text')?.textContent).toBe(longResult)
    const replaceButton = [...host!.querySelectorAll<HTMLButtonElement>('.pk-me-sheet .cm-selbar-actions .pi-btn')].find(button => button.textContent?.trim() === '替换')!
    await clickEl(replaceButton)
    const expected = ORIGINAL.replace(ANNOTATED, longResult)
    await expect.poll(() => view.state.doc.toString()).toBe(expected)
    await expect.poll(() => useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)?.content).toBe(expected)
    await expect.poll(() => host!.querySelector('.pk-me-sheet')).toBeNull()
    expect(host!.querySelector('.cm-selbar')).toBeNull()
    expect(host!.querySelector('.stage-ch-scroll')!.scrollWidth).toBeLessThanOrEqual(host!.querySelector<HTMLElement>('.stage-ch-scroll')!.clientWidth + 1)
  })
})

describe('D-05 桌面零回归（1280px）', () => {
  it('桌面仍走原 .cm-selbar 浮条与批注表单，无移动底部面板 / 遮罩 / 关闭 / chip', async () => {
    await mountShell(1280, 800)
    await openDraft()
    const view = viewOf()
    const start = ORIGINAL.indexOf(ANNOTATED)
    await act(async () => { view.dispatch({ selection: { anchor: start, head: start + ANNOTATED.length } }) })
    await expect.poll(() => host!.querySelector('.cm-selbar')).not.toBeNull()
    expect(host!.querySelector('.cm-selbar')!.getAttribute('aria-label')).toBe('选中文字的操作')
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
    expect(host!.querySelector('.pk-me-sheet')).toBeNull()

    await clickEl([...host!.querySelectorAll<HTMLButtonElement>('.cm-selbar .cm-selbar-tool')].find(button => button.textContent?.trim() === '添加批注'))
    await expect.poll(() => host!.querySelector('.cm-selbar .cm-selbar-note')).not.toBeNull()
    expect(host!.querySelector('.pk-me-sheet')).toBeNull()
    expect(host!.querySelector('.pk-me-note-quote')).toBeNull()
    expect(host!.querySelector('.pk-me-note-count')).toBeNull()
    await act(async () => page.getByRole('textbox', { name: '批注意见' }).fill(INSTRUCTION))
    await clickEl(host!.querySelector('.cm-selbar-note button[type="submit"]'))

    await expect.poll(() => host!.querySelector('.stage-ch-sheet-slot .cm-annotations')).not.toBeNull()
    expect(host!.querySelector('.stage-ch-sheet-slot .cm-annotations')!.textContent).toContain(INSTRUCTION)
    expect(host!.querySelector('.pk-me-sheet')).toBeNull()
    expect(host!.querySelector('.pk-m-anno-scrim')).toBeNull()
    expect(host!.querySelector('.pk-me-anno-close')).toBeNull()
    expect(host!.querySelector('.pk-me-anno-chip')).toBeNull()
  })
})
