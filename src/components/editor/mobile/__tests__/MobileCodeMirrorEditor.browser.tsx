import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EditorView } from '@codemirror/view'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../../../styles/mobile.css'
import '../../../../styles/mobile-editor.css'
import MobileCodeMirrorEditor from '../MobileCodeMirrorEditor'
import CodeMirrorEditor, { type ProseLocator } from '../../CodeMirrorEditor'
import { scrollCursorIntoViewOnResize } from '../mobile-editor-extensions'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

async function mount(node: ReactNode, { width = 390, height = 640 }: { width?: number; height?: number } = {}) {
  host = document.createElement('div')
  host.className = 'paper-ink'
  host.dataset.mobile = 'true'
  host.dataset.theme = 'light'
  host.style.cssText = `width: ${width}px; height: ${height}px;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
  return host
}

function editorView(): EditorView {
  const editor = host!.querySelector<HTMLElement>('.cm-editor')
  expect(editor).toBeTruthy()
  const view = EditorView.findFromDOM(editor!)
  expect(view).toBeTruthy()
  return view!
}

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(async () => {
  await page.viewport(390, 844)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

describe('MobileCodeMirrorEditor（真实浏览器，390px 容器）', () => {
  it('容器 ≤820px 自动开启移动模式：键盘快捷条出现；缩进插两个全角空格，撤销/重做撤销栈可用', async () => {
    const onChange = vi.fn()
    await mount(<MobileCodeMirrorEditor content="林岚走进北塔。" mode="prose" onChange={onChange} />)
    await vi.waitFor(() => expect(host!.querySelector('[data-mobile-editor="true"]')).not.toBeNull())

    const view = editorView()
    expect(host!.querySelector('.pk-me-acc')).not.toBeNull()
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
    expect(host!.querySelector('.pk-me-find')).toBeNull()

    const button = (action: string) => host!.querySelector<HTMLButtonElement>(`.pk-me-acc [data-action="${action}"]`)!
    await act(async () => { button('indent').click() })
    expect(view.state.doc.toString()).toBe('\u3000\u3000林岚走进北塔。')
    expect(onChange).toHaveBeenLastCalledWith('\u3000\u3000林岚走进北塔。')
    expect(view.state.selection.main.head).toBe(2)

    await act(async () => { button('undo').click() })
    expect(view.state.doc.toString()).toBe('林岚走进北塔。')
    await act(async () => { button('redo').click() })
    expect(view.state.doc.toString()).toBe('\u3000\u3000林岚走进北塔。')

    // 收起键盘按钮让 contentDOM 失焦
    view.focus()
    expect(view.hasFocus).toBe(true)
    await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-acc-dismiss')!.click() })
    expect(view.hasFocus).toBe(false)
  })

  it('选中文字出现 MobileSelectionBar（不渲染桌面浮条）；IME 组合期间隐藏；批注/按意见改复用批注输入表单；关闭折叠选区', async () => {
    await mount(<MobileCodeMirrorEditor content="林岚走进北塔。" mode="prose" />)
    await vi.waitFor(() => expect(host!.querySelector('[data-mobile-editor="true"]')).not.toBeNull())
    const view = editorView()

    await act(async () => { view.dispatch({ selection: { anchor: 0, head: 2 } }) })
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-selbar')).not.toBeNull())
    // 移动模式空闲选区不再渲染桌面浮动 .cm-selbar
    expect(host!.querySelector('.cm-selbar')).toBeNull()
    const actions = [...host!.querySelectorAll<HTMLButtonElement>('.pk-me-selbar .pk-me-sel-btn')]
    expect(actions.map(button => button.dataset.action)).toEqual(['continue', 'refine', 'expand', 'dialogue', 'instruct', 'annotate'])
    // .pk-me-dock 内为纵向堆叠（不再 fixed）：选区条贴在键盘快捷条上方，不互相遮挡
    const dock = host!.querySelector<HTMLElement>('.pk-me-dock')!
    const selbarEl = dock.querySelector<HTMLElement>('.pk-me-selbar')!
    const accEl = dock.querySelector<HTMLElement>('.pk-me-acc')!
    expect(getComputedStyle(selbarEl).position).toBe('relative')
    expect(getComputedStyle(accEl).position).toBe('relative')
    const selRect = selbarEl.getBoundingClientRect()
    const accRect = accEl.getBoundingClientRect()
    expect(Math.abs(selRect.bottom - accRect.top)).toBeLessThanOrEqual(1)
    expect(Math.abs(accRect.bottom - window.innerHeight)).toBeLessThanOrEqual(1)

    // 组合输入期间隐藏选区快捷条，组合结束恢复
    const content = host!.querySelector<HTMLElement>('.cm-content')!
    await act(async () => { content.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-selbar')).toBeNull())
    await act(async () => { content.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-selbar')).not.toBeNull())

    // 添加批注：复用既有批注输入表单
    await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-selbar [data-action="annotate"]')!.click() })
    await vi.waitFor(() => expect(host!.querySelector('.cm-selbar-note')).not.toBeNull())
    expect(host!.querySelector<HTMLTextAreaElement>('.cm-selbar-note-input')!.getAttribute('aria-label')).toBe('批注意见')
    expect(host!.querySelector<HTMLButtonElement>('.cm-selbar-note button[type="submit"]')!.textContent).toBe('添加批注')
    await act(async () => { host!.querySelector<HTMLButtonElement>('.cm-selbar-note button[type="button"]')!.click() })
    await vi.waitFor(() => expect(host!.querySelector('.cm-selbar-note')).toBeNull())

    // 按意见改：同一表单切换为 instruct 意图
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-selbar')).not.toBeNull())
    await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-selbar [data-action="instruct"]')!.click() })
    await vi.waitFor(() => expect(host!.querySelector('.cm-selbar-note')).not.toBeNull())
    expect(host!.querySelector<HTMLTextAreaElement>('.cm-selbar-note-input')!.getAttribute('aria-label')).toBe('修改意见')
    const submit = host!.querySelector<HTMLButtonElement>('.cm-selbar-note button[type="submit"]')!
    expect(submit.textContent).toBe('开始')
    expect(submit.disabled).toBe(true)
    await act(async () => { host!.querySelector<HTMLButtonElement>('.cm-selbar-note button[type="button"]')!.click() })
    await vi.waitFor(() => expect(host!.querySelector('.cm-selbar-note')).toBeNull())

    // 快捷条关闭按钮：折叠选区并隐藏快捷条
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-selbar')).not.toBeNull())
    await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-sel-close')!.click() })
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-selbar')).toBeNull())
    expect(view.state.selection.main.empty).toBe(true)
  })

  it('查找替换全链路：计数/循环/高亮/替换/全部替换/撤销/关闭清除高亮', async () => {
    await mount(<MobileCodeMirrorEditor content="林岚走了。林岚回头。林岚笑了。" mode="prose" />)
    await vi.waitFor(() => expect(host!.querySelector('[data-mobile-editor="true"]')).not.toBeNull())
    const view = editorView()

    await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-acc [data-action="find"]')!.click() })
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-find')).not.toBeNull())
    const panel = host!.querySelector<HTMLElement>('.pk-me-find')!
    const status = () => panel.querySelector<HTMLElement>('.pk-me-find-status')!.textContent
    const search = panel.querySelector<HTMLInputElement>('input[name="search"]')!
    await vi.waitFor(() => expect(document.activeElement).toBe(search))
    expect(status()).toBe('输入要找的文字')
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()

    await setInputValue(search, '林岚')
    await vi.waitFor(() => expect(status()).toBe('第 1 / 3 处'))
    await vi.waitFor(() => expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(3))
    expect(host!.querySelectorAll('.pk-me-find-hit--cur').length).toBe(1)
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('林岚')
    expect(view.state.selection.main.from).toBe(0)

    const next = panel.querySelector<HTMLButtonElement>('button[name="next"]')!
    const prev = panel.querySelector<HTMLButtonElement>('button[name="prev"]')!
    await act(async () => { next.click() })
    await vi.waitFor(() => expect(status()).toBe('第 2 / 3 处'))
    expect(view.state.selection.main.from).toBe(5)
    await act(async () => { prev.click() })
    await vi.waitFor(() => expect(status()).toBe('第 1 / 3 处'))
    await act(async () => { prev.click() })
    await vi.waitFor(() => expect(status()).toBe('第 3 / 3 处'))
    expect(view.state.selection.main.from).toBe(10)

    const replaceInput = panel.querySelector<HTMLInputElement>('input[name="replace"]')!
    await setInputValue(replaceInput, '她')
    await act(async () => { panel.querySelector<HTMLButtonElement>('button[name="replace"]')!.click() })
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('林岚走了。林岚回头。她笑了。'))
    await vi.waitFor(() => expect(status()).toBe('第 1 / 2 处'))
    expect(panel.querySelector('.pk-me-find-replaced')?.textContent).toBe('已替换 1 处')

    await act(async () => { panel.querySelector<HTMLButtonElement>('button[name="replaceAll"]')!.click() })
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('她走了。她回头。她笑了。'))
    await vi.waitFor(() => expect(status()).toBe('没有找到「林岚」'))
    expect(panel.dataset.state).toBe('none')
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(0)
    expect(panel.querySelector('.pk-me-find-replaced')?.textContent).toBe('已替换 2 处')
    expect(panel.querySelector<HTMLButtonElement>('button[name="replaceAll"]')!.disabled).toBe(true)

    // 通过键盘快捷条撤销「全部替换」（CodeMirror history 单步可撤销）
    await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-acc [data-action="undo"]')!.click() })
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('林岚走了。林岚回头。她笑了。'))
    await vi.waitFor(() => expect(status()).toBe('第 1 / 2 处'))

    // 关闭面板：清除高亮，保留当前选区，焦点回编辑器
    await act(async () => { panel.querySelector<HTMLButtonElement>('button[name="close"]')!.click() })
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-find')).toBeNull())
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(0)
    expect(view.state.doc.toString()).toBe('林岚走了。林岚回头。她笑了。')
    expect(view.hasFocus).toBe(true)
  })

  it('只读稿：不显示键盘快捷条；经 ref.openFind() 打开只读查找面板（无替换行）', async () => {
    const locatorRef: { current: ProseLocator | null } = { current: null }
    await mount(<MobileCodeMirrorEditor content="林岚走了。林岚回头。" mode="prose" editable={false} ref={node => { locatorRef.current = node }} />)
    await vi.waitFor(() => expect(host!.querySelector('[data-mobile-editor="true"]')).not.toBeNull())
    await vi.waitFor(() => expect(locatorRef.current).not.toBeNull())
    expect(host!.querySelector('.pk-me-acc')).toBeNull()
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
    await act(async () => { locatorRef.current!.openFind() })
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-find')).not.toBeNull())
    const panel = host!.querySelector<HTMLElement>('.pk-me-find')!
    expect(panel.dataset.readonly).toBe('true')
    expect(panel.querySelector('input[name="replace"]')).toBeNull()
    expect(panel.textContent).toContain('定稿章只能查找；要修改先重新打开修改。')
    const search = panel.querySelector<HTMLInputElement>('input[name="search"]')!
    await setInputValue(search, '林岚')
    await vi.waitFor(() => expect(panel.querySelector('.pk-me-find-status')!.textContent).toBe('第 1 / 2 处'))
  })

  it('visualViewport / resize 监听：窗口尺寸变化触发光标滚入与遮挡回调，清理后不再触发', async () => {
    await mount(<MobileCodeMirrorEditor content="第一行\n第二行\n第三行" mode="prose" />)
    await vi.waitFor(() => expect(host!.querySelector('[data-mobile-editor="true"]')).not.toBeNull())
    const view = editorView()
    const onInsetChange = vi.fn()
    const cleanup = scrollCursorIntoViewOnResize(view, { onInsetChange })
    await act(async () => {
      window.dispatchEvent(new Event('resize'))
      await new Promise(resolve => setTimeout(resolve, 40))
    })
    expect(onInsetChange).toHaveBeenCalled()
    expect(typeof onInsetChange.mock.calls[0]![0]).toBe('number')
    cleanup()
    const callsBefore = onInsetChange.mock.calls.length
    window.dispatchEvent(new Event('resize'))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(onInsetChange).toHaveBeenCalledTimes(callsBefore)
  })

  it('代码块协作：移动模式打开查找后忽略 isComposing 的 Enter 不触发替换', async () => {
    await mount(<MobileCodeMirrorEditor content="林岚走了。林岚回头。" mode="prose" />)
    await vi.waitFor(() => expect(host!.querySelector('[data-mobile-editor="true"]')).not.toBeNull())
    const view = editorView()
    await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-acc [data-action="find"]')!.click() })
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-find')).not.toBeNull())
    const panel = host!.querySelector<HTMLElement>('.pk-me-find')!
    const search = panel.querySelector<HTMLInputElement>('input[name="search"]')!
    await setInputValue(search, '林岚')
    await vi.waitFor(() => expect(panel.querySelector('.pk-me-find-status')!.textContent).toBe('第 1 / 2 处'))
    // 组合输入中按 Enter 不跳下一处
    await act(async () => {
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true }))
    })
    expect(panel.querySelector('.pk-me-find-status')!.textContent).toBe('第 1 / 2 处')
    await act(async () => {
      search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    await vi.waitFor(() => expect(panel.querySelector('.pk-me-find-status')!.textContent).toBe('第 2 / 2 处'))
    expect(view.state.doc.toString()).toBe('林岚走了。林岚回头。')
  })
})

describe('桌面零回归', () => {
  it('CodeMirrorEditor 直接使用（mobile 默认 false）在 390px 也不输出任何 pk-me 节点', async () => {
    await mount(<CodeMirrorEditor content="桌面默认" mode="prose" />)
    expect(host!.querySelector('.cm-editor')).not.toBeNull()
    expect(host!.querySelector('.pk-me-dock')).toBeNull()
    expect(host!.querySelector('.pk-me-acc')).toBeNull()
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
    expect(host!.querySelector('.pk-me-root')).toBeNull()
  })

  it('MobileCodeMirrorEditor 在 >820px 容器按桌面渲染：无移动快捷条与查找面板', async () => {
    await page.viewport(1280, 800)
    await mount(<MobileCodeMirrorEditor content="宽屏桌面" mode="prose" />, { width: 960, height: 600 })
    await vi.waitFor(() => expect(host!.querySelector('[data-mobile-editor="false"]')).not.toBeNull())
    expect(host!.querySelector('.cm-editor')).not.toBeNull()
    expect(host!.querySelector('.pk-me-dock')).toBeNull()
    expect(host!.querySelector('.pk-me-acc')).toBeNull()
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
  })
})
