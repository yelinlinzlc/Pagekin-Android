/* eslint-disable react-refresh/only-export-components -- 测试内联 Harness 组件不需要 Fast Refresh */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'
import { EditorView } from '@codemirror/view'
import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../../../styles/mobile.css'
import ChapterProseEditor from '../ChapterProseEditor'

import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore, type EditorTab } from '../../../../stores/editor-store'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { openDraftTab } from '../../../../stores/open-draft-tab'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import StageShell from '../../StageShell'
import ProseDocument from '../ProseDocument'
import { SESSION, chapterProject, createChapterBackend, generationModel } from './chapter-fixture'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const restores = [useEditorStore, useLayoutStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore, useDraftStore, useWorkflowStore].map(store => {
  const typed = store as StoreApi<unknown>
  const state = typed.getState()
  return () => typed.setState(state, true)
})

const BODY = [
  '林岚走了。林岚回头。林岚笑了。',
  '守塔人说昨夜林岚没有听错。',
  '海鸥又叫了两声，林岚把铅笔别在耳后。',
].join('\n\n')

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
  useStageStore.setState({ work: null, spineFacts: null, chapterRequest: null, writeRequest: null, sheet: null, palette: null, focus: false, proseFind: null })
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

async function open(width: number, height: number, status: 'draft' | 'finalized' = 'draft', content = BODY) {
  await page.viewport(width, height)
  const draft = backend.addDraft({ status, content })
  host = document.createElement('div')
  host.style.cssText = `width:${width}px;height:${height}px;display:flex`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageShell theme="light" />))
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const listed = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draft.id)!
  await act(async () => { await openDraftTab(listed, '第 3 章 · 雨夜车站', SESSION) })
  await expect.poll(() => host!.querySelector('.stage-ch-actions .pi-btn')).not.toBeNull()
  await expect.poll(() => host!.querySelector('.cm-line')?.textContent).toBe(content.split('\n')[0])
  return draft
}

function editorView(): EditorView {
  const editor = host!.querySelector<HTMLElement>('.cm-editor')
  expect(editor).toBeTruthy()
  const view = EditorView.findFromDOM(editor!)
  expect(view).toBeTruthy()
  return view!
}

const tabContent = () => useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)?.content ?? ''
const mobileProse = () => host!.querySelector<HTMLElement>('.stage-ch-prose[data-mobile-editor="true"]')
const accButton = (action: string) => host!.querySelector<HTMLButtonElement>(`.pk-me-acc [data-action="${action}"]`)!

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('移动章节编辑面（390px 移动壳）', () => {
  it('390px：章节编辑面切到移动模式，纸面全宽不横向溢出；输入/onChange 写回标签，缩进/撤销/重做/收起键盘可用', async () => {
    await open(390, 844)
    await expect.poll(() => mobileProse()).not.toBeNull()
    await expect.poll(() => host!.querySelector('.pk-me-acc')).not.toBeNull()

    expect(host!.querySelector<HTMLElement>('.stage-shell')!.dataset.mobile).toBe('true')
    expect(host!.querySelector('.pk-me-dock')).not.toBeNull()
    const acc = host!.querySelector<HTMLElement>('.pk-me-acc')!
    expect([...acc.querySelectorAll<HTMLButtonElement>('.pk-me-acc-btn')].map(button => button.dataset.action))
      .toEqual(['indent', 'undo', 'redo', 'find', 'annotate'])
    expect(acc.querySelector('.pk-me-acc-dismiss')).not.toBeNull()
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
    expect(host!.querySelector('.pk-me-find')).toBeNull()
    expect(host!.querySelector('.cm-selbar')).toBeNull()

    // 纸面全宽、正文占满纸面宽度、无横向溢出；底部快捷条贴视口底且 48dp 高
    const scroll = host!.querySelector<HTMLElement>('.stage-ch-scroll')!
    const paper = host!.querySelector<HTMLElement>('.stage-ch-page')!
    const content = host!.querySelector<HTMLElement>('.stage-ch-prose .cm-content')!
    expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth + 1)
    const paperRect = paper.getBoundingClientRect()
    expect(paperRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(paperRect.right).toBeLessThanOrEqual(390.5)
    expect(getComputedStyle(paper).borderRadius).toBe('0px')
    // 移动正文排版：17.5sp 宋体 / 1.95 行高（mobile-chapter.css 命中）
    expect(getComputedStyle(host!.querySelector<HTMLElement>('.stage-ch-prose .cm-editor')!).fontSize).toBe('17.5px')
    const lineHeightRatio = parseFloat(getComputedStyle(content).lineHeight) / parseFloat(getComputedStyle(content).fontSize)
    expect(lineHeightRatio).toBeCloseTo(1.95, 2)
    expect(content.getBoundingClientRect().left).toBeGreaterThanOrEqual(paperRect.left)
    expect(content.getBoundingClientRect().right).toBeLessThanOrEqual(paperRect.right + 0.5)
    const accRect = acc.getBoundingClientRect()
    expect(Math.abs(accRect.bottom - window.innerHeight)).toBeLessThanOrEqual(1)
    expect(Math.round(accRect.height)).toBeGreaterThanOrEqual(48)
    expect(accRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(accRect.right).toBeLessThanOrEqual(390.5)

    // 受控输入：CodeMirror 变更经 onChange 写回 editor-store 标签（dirty 置位）
    const view = editorView()
    await act(async () => { view.dispatch({ changes: { from: 0, insert: '新写的。' } }) })
    await expect.poll(tabContent).toBe(`新写的。${BODY}`)
    expect(useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)?.dirty).toBe(true)
    await act(async () => { view.dispatch({ changes: { from: 0, to: 4 } }) })
    await expect.poll(tabContent).toBe(BODY)

    // 缩进：插入两个全角空格并写回标签；撤销/重做回退与恢复
    await act(async () => { view.dispatch({ selection: { anchor: 0 } }) })
    await act(async () => { accButton('indent').click() })
    await expect.poll(() => view.state.doc.toString()).toBe(`\u3000\u3000${BODY}`)
    expect(tabContent()).toBe(`\u3000\u3000${BODY}`)
    expect(view.state.selection.main.head).toBe(2)

    await act(async () => { accButton('undo').click() })
    await expect.poll(() => view.state.doc.toString()).toBe(BODY)
    await expect.poll(tabContent).toBe(BODY)
    await act(async () => { accButton('redo').click() })
    await expect.poll(() => view.state.doc.toString()).toBe(`\u3000\u3000${BODY}`)
    expect(tabContent()).toBe(`\u3000\u3000${BODY}`)
    await act(async () => { accButton('undo').click() })
    await expect.poll(() => view.state.doc.toString()).toBe(BODY)

    // 收起键盘：编辑器失焦
    await act(async () => { view.focus() })
    expect(view.hasFocus).toBe(true)
    await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-acc-dismiss')!.click() })
    expect(view.hasFocus).toBe(false)
  })

  it('选区快捷条：选中出现 MobileSelectionBar（无桌面浮条），添加批注走既有批注流程并写入本章批注槽；关闭按钮折叠选区', async () => {
    await open(390, 844)
    await expect.poll(() => mobileProse()).not.toBeNull()
    await expect.poll(() => host!.querySelector('.pk-me-acc')).not.toBeNull()
    const view = editorView()

    await act(async () => { view.dispatch({ selection: { anchor: 0, head: 2 } }) })
    await expect.poll(() => host!.querySelector('.pk-me-selbar')).not.toBeNull()
    expect(host!.querySelector('.cm-selbar')).toBeNull()
    const actions = [...host!.querySelectorAll<HTMLButtonElement>('.pk-me-selbar .pk-me-sel-btn')]
    expect(actions.map(button => button.dataset.action)).toEqual(['continue', 'refine', 'expand', 'dialogue', 'instruct', 'annotate'])
    const selbarRect = host!.querySelector<HTMLElement>('.pk-me-selbar')!.getBoundingClientRect()
    const accRect = host!.querySelector<HTMLElement>('.pk-me-acc')!.getBoundingClientRect()
    expect(Math.abs(selbarRect.bottom - accRect.top)).toBeLessThanOrEqual(1)
    expect(selbarRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(selbarRect.right).toBeLessThanOrEqual(390.5)

    // 添加批注：复用 CodeMirrorEditor 既有批注表单 → onAnnotationAdded / 本章批注面板
    await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-selbar [data-action="annotate"]')!.click() })
    await expect.poll(() => host!.querySelector('.cm-selbar-note')).not.toBeNull()
    expect(host!.querySelector<HTMLTextAreaElement>('.cm-selbar-note-input')!.getAttribute('aria-label')).toBe('批注意见')
    await act(async () => page.getByRole('textbox', { name: '批注意见' }).fill('语气更冷，改成第一人称'))
    await act(async () => { host!.querySelector<HTMLButtonElement>('.cm-selbar-note button[type="submit"]')!.click() })

    await expect.poll(() => host!.querySelector('.cm-annotations')).not.toBeNull()
    expect(host!.querySelector('.cm-annotations')?.textContent).toContain('语气更冷，改成第一人称')
    expect(host!.querySelector('.cm-editor-annotation')?.textContent).toBe('林岚')
    // 移动端添加批注后选区与快捷条收起（D-05）
    await expect.poll(() => host!.querySelector('.pk-me-selbar')).toBeNull()
    expect(host!.querySelector('.cm-selbar-note')).toBeNull()
    expect(view.state.selection.main.empty).toBe(true)
    // 批注面板进入章节贴底会话槽，不挤占正文列宽：宽度不超出 390，且底部让出 48dp 快捷条
    const dock = host!.querySelector<HTMLElement>('.cm-annotations')!
    const dockRect = dock.getBoundingClientRect()
    expect(dockRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(dockRect.right).toBeLessThanOrEqual(390.5)
    expect(dockRect.bottom).toBeLessThanOrEqual(accRect.top + 1)
    const scrollEl = host!.querySelector<HTMLElement>('.stage-ch-scroll')!
    const paperRect = host!.querySelector<HTMLElement>('.stage-ch-page')!.getBoundingClientRect()
    // 批注面板进入贴底槽后不再挤占正文列宽：纸面仍占满滚动区可用宽度（扣纵向滚动条）
    expect(paperRect.width).toBeGreaterThanOrEqual(scrollEl.clientWidth - 1)

    // 关闭快捷条：折叠选区并隐藏选区条
    await act(async () => { view.dispatch({ selection: { anchor: 0, head: 2 } }) })
    await expect.poll(() => host!.querySelector('.pk-me-selbar')).not.toBeNull()
    await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-sel-close')!.click() })
    await expect.poll(() => host!.querySelector('.pk-me-selbar')).toBeNull()
    expect(view.state.selection.main.empty).toBe(true)
  })

  it('查找替换：工具条查找打开底部面板；计数/循环/高亮/替换/全部替换/撤销/关闭保留正文与选区；store openFind 与 Ctrl+F 开关', async () => {
    const FIND_BODY = '林岚走了。林岚回头。林岚笑了。'
    await open(390, 844, 'draft', FIND_BODY)
    await expect.poll(() => mobileProse()).not.toBeNull()
    await expect.poll(() => host!.querySelector('.pk-me-acc')).not.toBeNull()
    const view = editorView()
    const original = view.state.doc.toString()

    await act(async () => { accButton('find').click() })
    await expect.poll(() => host!.querySelector('.pk-me-find')).not.toBeNull()
    const panel = () => host!.querySelector<HTMLElement>('.pk-me-find')!
    const status = () => panel().querySelector<HTMLElement>('.pk-me-find-status')!.textContent
    const search = panel().querySelector<HTMLInputElement>('input[name="search"]')!
    await expect.poll(() => document.activeElement).toBe(search)
    expect(accButton('find').getAttribute('aria-pressed')).toBe('true')
    expect(status()).toBe('输入要找的文字')
    const panelRect = panel().getBoundingClientRect()
    const accRect = host!.querySelector<HTMLElement>('.pk-me-acc')!.getBoundingClientRect()
    // 停靠容器内纵向堆叠：查找面板贴在键盘快捷条上方，快捷条贴视口底，互不遮挡
    expect(Math.abs(panelRect.bottom - accRect.top)).toBeLessThanOrEqual(1)
    expect(Math.abs(accRect.bottom - window.innerHeight)).toBeLessThanOrEqual(1)
    expect(panelRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(panelRect.right).toBeLessThanOrEqual(390.5)

    await setInputValue(search, '林岚')
    await expect.poll(status).toBe('第 1 / 3 处')
    await expect.poll(() => host!.querySelectorAll('.pk-me-find-hit').length).toBe(3)
    expect(host!.querySelectorAll('.pk-me-find-hit--cur').length).toBe(1)
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('林岚')
    expect(tabContent()).toBe(original)

    const next = panel().querySelector<HTMLButtonElement>('button[name="next"]')!
    const prev = panel().querySelector<HTMLButtonElement>('button[name="prev"]')!
    await act(async () => { next.click() })
    await expect.poll(status).toBe('第 2 / 3 处')
    await act(async () => { prev.click() })
    await expect.poll(status).toBe('第 1 / 3 处')
    await act(async () => { prev.click() })
    await expect.poll(status).toBe('第 3 / 3 处')
    expect(view.state.selection.main.from).toBe(original.lastIndexOf('林岚'))
    // 回到第一处再替换，替换后跳到下一处（第 1 / 2 处）
    await act(async () => { next.click() })
    await expect.poll(status).toBe('第 1 / 3 处')

    const replace = panel().querySelector<HTMLInputElement>('input[name="replace"]')!
    await setInputValue(replace, '她')
    await act(async () => { panel().querySelector<HTMLButtonElement>('button[name="replace"]')!.click() })
    await expect.poll(() => view.state.doc.toString()).toBe(original.replace('林岚', '她'))
    await expect.poll(tabContent).toBe(original.replace('林岚', '她'))
    await expect.poll(status).toBe('第 1 / 2 处')
    expect(panel().querySelector('.pk-me-find-replaced')?.textContent).toBe('已替换 1 处')

    await act(async () => { panel().querySelector<HTMLButtonElement>('button[name="replaceAll"]')!.click() })
    await expect.poll(() => view.state.doc.toString()).toBe(original.replace(/林岚/g, '她'))
    await expect.poll(tabContent).toBe(original.replace(/林岚/g, '她'))
    await expect.poll(status).toBe('没有找到「林岚」')
    expect(panel().dataset.state).toBe('none')
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(0)
    expect(panel().querySelector('.pk-me-find-replaced')?.textContent).toBe('已替换 2 处')

    // 工具条撤销：一次撤销全部替换，正文与标签同步恢复
    await act(async () => { accButton('undo').click() })
    const afterUndo = original.replace('林岚', '她')
    await expect.poll(() => view.state.doc.toString()).toBe(afterUndo)
    await expect.poll(tabContent).toBe(afterUndo)
    await expect.poll(status).toBe('第 1 / 2 处')

    // 关闭面板：清高亮，保留正文与当前选区，焦点回编辑器，快捷条仍在
    await act(async () => { panel().querySelector<HTMLButtonElement>('button[name="close"]')!.click() })
    await expect.poll(() => host!.querySelector('.pk-me-find')).toBeNull()
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(0)
    expect(view.state.doc.toString()).toBe(afterUndo)
    expect(tabContent()).toBe(afterUndo)
    expect(view.state.selection.main.empty).toBe(false)
    await expect.poll(() => view.hasFocus).toBe(true)
    expect(host!.querySelector('.pk-me-acc')).not.toBeNull()

    // 通过章节 proseFind（「更多 → 查找和替换」/命令面板同一入口）调用 ref.openFind()：移动模式打开底部面板
    await act(async () => { useStageStore.getState().proseFind!.open() })
    await expect.poll(() => host!.querySelector('.pk-me-find')).not.toBeNull()
    expect(host!.querySelector('.cm-search')).toBeNull()
    expect(panel().querySelector<HTMLInputElement>('input[name="search"]')!.value).toBe('林岚')
    await expect.poll(status).toBe('第 1 / 2 处')
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(2)

    // 外接键盘 Ctrl+F：面板打开时关闭，再按打开（不进桌面 .cm-search）
    const ctrlF = () => {
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))
    }
    await act(async () => { ctrlF() })
    await expect.poll(() => host!.querySelector('.pk-me-find')).toBeNull()
    expect(host!.querySelector('.cm-search')).toBeNull()
    await act(async () => { ctrlF() })
    await expect.poll(() => host!.querySelector('.pk-me-find')).not.toBeNull()
    expect(host!.querySelector('.cm-search')).toBeNull()

    // 章节既有入口「更多操作 → 查找和替换」：移动模式下也走 ref.openFind() 打开底部面板（不出现桌面 .cm-search）
    await act(async () => { panel().querySelector<HTMLButtonElement>('button[name="close"]')!.click() })
    await expect.poll(() => host!.querySelector('.pk-me-find')).toBeNull()
    await act(async () => page.getByRole('button', { name: '更多操作', exact: true }).click())
    await act(async () => page.getByRole('menuitem', { name: /查找和替换/ }).click())
    await expect.poll(() => host!.querySelector('.pk-me-find')).not.toBeNull()
    expect(host!.querySelector('.cm-search')).toBeNull()
    expect(panel().querySelector<HTMLInputElement>('input[name="search"]')!.value).toBe('林岚')
  })

  it('定稿只读：不显示工具条/选区条；proseFind.open() 在移动模式打开只读查找面板（无替换行）并可查找', async () => {
    await open(390, 844, 'finalized')
    await expect.poll(() => mobileProse()).not.toBeNull()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    expect(host!.querySelector('.stage-ch-prose')?.getAttribute('data-readonly')).toBe('true')
    expect(host!.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('false')
    expect(host!.querySelector('.pk-me-acc')).toBeNull()
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
    expect(useStageStore.getState().proseFind?.replace).toBe(false)

    await act(async () => { useStageStore.getState().proseFind!.open() })
    await expect.poll(() => host!.querySelector('.pk-me-find')).not.toBeNull()
    const panel = host!.querySelector<HTMLElement>('.pk-me-find')!
    expect(panel.dataset.readonly).toBe('true')
    expect(panel.querySelector('input[name="replace"]')).toBeNull()
    expect(panel.textContent).toContain('定稿章只能查找；要修改先重新打开修改。')
    const search = panel.querySelector<HTMLInputElement>('input[name="search"]')!
    await setInputValue(search, '林岚')
    await expect.poll(() => panel.querySelector('.pk-me-find-status')!.textContent).toBe('第 1 / 5 处')
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(5)
  })

  it('正文编辑面 ProseDocument（恢复候选）：移动模式同样接入 ChapterProseEditor，工具栏与 onChange 写回标签可用', async () => {
    await page.viewport(390, 844)
    const tab = {
      id: 'recovery:candidate-1', name: '恢复候选 · 第3章 雾钟', type: 'chapter', filePath: 'ai-novel://recovery/candidate-1',
      content: '潮水退去，钟声早了一刻。', savedContent: '潮水退去，钟声早了一刻。', dirty: false, projectKey: SESSION.projectPath,
    } as EditorTab
    useEditorStore.setState({ tabs: [tab], activeTabId: tab.id })
    host = document.createElement('div')
    host.style.cssText = 'width:390px;height:844px;display:flex'
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(
      <div className="paper-ink stage-shell" data-mobile="true" data-theme="light" style={{ width: 390, height: 844, display: 'flex', flexDirection: 'column' }}>
        <ProseDocument tab={tab} project={chapterProject()} />
      </div>,
    ))
    await expect.poll(() => host!.querySelector('.stage-ch-prose[data-mobile-editor="true"]')).not.toBeNull()
    await expect.poll(() => host!.querySelector('.pk-me-acc')).not.toBeNull()
    expect(host!.querySelector('.stage-doc')).not.toBeNull()
    expect(host!.querySelector('.stage-ch-prose')?.getAttribute('data-readonly')).toBeNull()
    const view = editorView()
    await act(async () => { accButton('indent').click() })
    await expect.poll(() => view.state.doc.toString()).toBe('\u3000\u3000潮水退去，钟声早了一刻。')
    await expect.poll(() => useEditorStore.getState().tabs[0]?.content).toBe('\u3000\u3000潮水退去，钟声早了一刻。')
    expect(host!.querySelector('.stage-ch-scroll')!.scrollWidth).toBeLessThanOrEqual(host!.querySelector<HTMLElement>('.stage-ch-scroll')!.clientWidth + 1)
  })
})

describe('桌面零回归（≥821px）', () => {
  it('1280px：仍走桌面 CodeMirrorEditor，无移动工具条/面板/选区条；选区浮条与桌面查找框行为不变', async () => {
    await open(1280, 800)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    expect(host!.querySelector<HTMLElement>('.stage-shell')!.dataset.mobile).toBeUndefined()
    expect(host!.querySelector('[data-mobile-editor]')).toBeNull()
    expect(host!.querySelector('.cm-editor')).not.toBeNull()
    expect(host!.querySelector('.stage-ch-prose')?.getAttribute('data-readonly')).toBeNull()
    expect(host!.querySelector('.stage-ch-prose')?.getAttribute('data-mobile-editor')).toBeNull()
    for (const selector of ['.pk-me-dock', '.pk-me-acc', '.pk-me-selbar', '.pk-me-find', '.pk-me-root', '.pk-me-find-hit']) {
      expect(host!.querySelector(selector)).toBeNull()
    }
    // 桌面纸面布局保持原样（mobile-chapter.css 不命中）
    const paper = host!.querySelector<HTMLElement>('.stage-ch-page')!
    expect(getComputedStyle(paper).paddingLeft).toBe('72px')
    expect(getComputedStyle(host!.querySelector<HTMLElement>('.stage-ch')!).flexDirection).toBe('row')

    // 受控输入照常写回标签；选中出现原桌面浮条（不是 MobileSelectionBar）
    const view = editorView()
    await act(async () => { view.dispatch({ changes: { from: 0, insert: '桌面。' } }) })
    await expect.poll(tabContent).toBe(`桌面。${BODY}`)
    await act(async () => { view.dispatch({ changes: { from: 0, to: 3 } }) })
    await expect.poll(tabContent).toBe(BODY)
    await act(async () => { view.dispatch({ selection: { anchor: 0, head: 2 } }) })
    await expect.poll(() => host!.querySelector('.cm-selbar')).not.toBeNull()
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
    expect(host!.querySelector('.cm-selbar')?.getAttribute('aria-label')).toBe('选中文字的操作')

    // 桌面查找：proseFind.open() 仍打开 CodeMirror 自带 .cm-search 查找框，不出现 .pk-me-find
    await act(async () => { view.dispatch({ selection: { anchor: 0 } }) })
    await act(async () => { useStageStore.getState().proseFind!.open() })
    await expect.poll(() => host!.querySelector('.cm-search')).not.toBeNull()
    expect(host!.querySelector('.pk-me-find')).toBeNull()
    const search = host!.querySelector<HTMLInputElement>('.cm-search input[name="search"]')!
    await expect.poll(() => document.activeElement).toBe(search)
    await setInputValue(search, '林岚')
    await expect.poll(() => host!.querySelector('.cm-search [role="status"]')?.textContent).toBe('共 5 处')
  })

  it('900px 桌面窗口：章节栏窄于 820px 也不误切移动编辑器（仍由 StageShell 桌面分支决定）', async () => {
    await open(900, 800)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    expect(host!.querySelector<HTMLElement>('.stage-shell')!.dataset.mobile).toBeUndefined()
    expect(host!.querySelector('.stage-ch')).not.toBeNull()
    expect(host!.querySelector('.stage-ch')!.getBoundingClientRect().width).toBeLessThanOrEqual(820)
    expect(host!.querySelector('[data-mobile-editor]')).toBeNull()
    expect(host!.querySelector('.cm-editor')).not.toBeNull()
    for (const selector of ['.pk-me-dock', '.pk-me-acc', '.pk-me-selbar', '.pk-me-find', '.pk-me-root']) {
      expect(host!.querySelector(selector)).toBeNull()
    }
  })
})

function ProseHarness({ mobileShell, onChange }: { mobileShell: boolean; onChange: (value: string) => void }) {
  const [surface, setSurface] = useState<HTMLDivElement | null>(null)
  const [value, setValue] = useState('林岚走进北塔。')
  return (
    <div
      className="paper-ink"
      data-mobile={mobileShell ? 'true' : undefined}
      data-theme="light"
      style={{ width: '100%', height: '100%' }}
    >
      <div ref={setSurface} className="stage-ch" style={{ height: '100%' }}>
        <div className="stage-ch-scroll">
          <article className="stage-ch-page">
            <ChapterProseEditor
              surface={surface}
              readOnly={false}
              mode="prose"
              fitContent
              paragraphIndent
              content={value}
              onChange={next => { setValue(next); onChange(next) }}
            />
          </article>
        </div>
      </div>
    </div>
  )
}

describe('ChapterProseEditor 容器判定（独立挂载，无 StageShell）', () => {
  it('390px 容器（即使视口 1280px）：按 useIsMobileContainer 开启移动模式，工具栏缩进写回受控 onChange', async () => {
    await page.viewport(1280, 800)
    const onChange = vi.fn()
    host = document.createElement('div')
    host.style.cssText = 'width:390px;height:640px'
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(<ProseHarness mobileShell onChange={onChange} />))
    await expect.poll(() => mobileProse()).not.toBeNull()
    await expect.poll(() => host!.querySelector('.pk-me-acc')).not.toBeNull()
    expect(host!.querySelector<HTMLElement>('.stage-ch')!.getBoundingClientRect().width).toBeLessThanOrEqual(820)
    expect(host!.querySelector('.pk-me-root')).toBeNull()
    const view = editorView()

    await act(async () => { accButton('indent').click() })
    await expect.poll(() => view.state.doc.toString()).toBe('\u3000\u3000林岚走进北塔。')
    expect(onChange).toHaveBeenLastCalledWith('\u3000\u3000林岚走进北塔。')
    await expect.poll(() => host!.querySelector('.stage-ch-prose')?.textContent).toContain('林岚走进北塔。')
    await act(async () => { accButton('undo').click() })
    await expect.poll(() => view.state.doc.toString()).toBe('林岚走进北塔。')
    expect(onChange).toHaveBeenLastCalledWith('林岚走进北塔。')
  })

  it('1280px 容器：按桌面渲染 CodeMirrorEditor，无任何 pk-me 移动节点', async () => {
    await page.viewport(1280, 800)
    const onChange = vi.fn()
    host = document.createElement('div')
    host.style.cssText = 'width:1280px;height:640px'
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(<ProseHarness mobileShell={false} onChange={onChange} />))
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
    expect(host!.querySelector('.stage-ch-prose')).not.toBeNull()
    expect(host!.querySelector('.stage-ch-prose')?.getAttribute('data-mobile-editor')).toBeNull()
    expect(host!.querySelector('.cm-editor')).not.toBeNull()
    for (const selector of ['.pk-me-dock', '.pk-me-acc', '.pk-me-selbar', '.pk-me-find', '.pk-me-root']) {
      expect(host!.querySelector(selector)).toBeNull()
    }
    const view = editorView()
    await act(async () => { view.dispatch({ changes: { from: 0, insert: '改' } }) })
    await expect.poll(() => view.state.doc.toString()).toBe('改林岚走进北塔。')
    await expect.poll(() => onChange).toHaveBeenLastCalledWith('改林岚走进北塔。')
  })
})
