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
import type { ProseLocator } from '../../CodeMirrorEditor'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

async function mount(node: ReactNode, { width = 390, height = 640 } = {}) {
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

async function openFind() {
  await vi.waitFor(() => expect(host!.querySelector('[data-mobile-editor="true"]')).not.toBeNull())
  await act(async () => { host!.querySelector<HTMLButtonElement>('.pk-me-acc [data-action="find"]')!.click() })
  await vi.waitFor(() => expect(host!.querySelector('.pk-me-find')).not.toBeNull())
  return host!.querySelector<HTMLElement>('.pk-me-find')!
}

const toastTitle = () => document.querySelector<HTMLElement>('.pi-toast .pi-toast-title')?.textContent ?? null
const toastButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.pi-toast button')]
  .find(button => button.textContent?.trim() === label)

beforeEach(async () => {
  await page.viewport(390, 844)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  await vi.waitFor(() => expect(document.querySelectorAll('.pi-toast')).toHaveLength(0))
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

describe('D-06 查找替换选项行、防抖与撤销 Snackbar（390px）', () => {
  it('选项行：Aa 区分大小写 / .* 正则 / 全词 受控可用（勾+文案），输入 120ms 防抖，非法正则不崩且清除高亮', async () => {
    const text = 'Lin lin LIN 林岚笑了。林岚走着。林岚回头。Linear'
    await mount(<MobileCodeMirrorEditor content={text} mode="prose" />)
    const panel = await openFind()
    const status = () => panel.querySelector<HTMLElement>('.pk-me-find-status')!.textContent
    const search = panel.querySelector<HTMLInputElement>('input[name="search"]')!
    const option = (key: string) => panel.querySelector<HTMLButtonElement>(`button[data-option="${key}"]`)!

    // 选项行：三个复选按钮，默认关闭，带字形/文案与勾选位；≥44px
    const options = [...panel.querySelectorAll<HTMLButtonElement>('.pk-me-find-options .pk-me-find-opt')]
    expect(options.map(button => button.dataset.option)).toEqual(['caseSensitive', 'regexp', 'wholeWord'])
    expect(options.map(button => button.getAttribute('role'))).toEqual(['checkbox', 'checkbox', 'checkbox'])
    expect(options.map(button => button.getAttribute('aria-label'))).toEqual(['区分大小写', '正则表达式', '全词匹配'])
    expect(options.map(button => button.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false'])
    expect(options.map(button => button.querySelector('.pk-me-find-opt-glyph')?.textContent)).toEqual(['Aa', '.*', '全词'])
    expect(options.map(button => button.textContent)).toEqual(['Aa区分大小写', '.*正则表达式', '全词全词匹配'])
    for (const button of options) {
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
      expect(button.getBoundingClientRect().width).toBeGreaterThanOrEqual(43.5)
      expect(button.querySelector('.pk-me-find-opt-check')).not.toBeNull()
    }
    expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1)

    // 输入防抖：120ms 窗口内显示「正在查找…」且按钮禁用，随后自动重算并高亮 4 处（忽略大小写）
    await setInputValue(search, 'Lin')
    expect(status()).toBe('正在查找…')
    expect(panel.dataset.pending).toBe('true')
    expect(panel.querySelector<HTMLButtonElement>('button[name="replace"]')!.disabled).toBe(true)
    await vi.waitFor(() => expect(status()).toBe('第 1 / 4 处'))
    expect(panel.dataset.pending).toBeUndefined()
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(4)
    expect(host!.querySelectorAll('.pk-me-find-hit--cur').length).toBe(1)
    expect(editorView().state.sliceDoc(editorView().state.selection.main.from, editorView().state.selection.main.to)).toBe('Lin')

    // 区分大小写：只匹配 Lin、Linear → 2 处（勾 + accent 态）
    await act(async () => option('caseSensitive').click())
    await vi.waitFor(() => expect(status()).toBe('第 1 / 2 处'))
    expect(option('caseSensitive').getAttribute('aria-checked')).toBe('true')
    expect(option('caseSensitive').querySelector('.pk-me-find-opt-check svg')).not.toBeNull()
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(2)

    // 再加全词：\bLin\b 仅 Lin → 1 处
    await act(async () => option('wholeWord').click())
    await vi.waitFor(() => expect(status()).toBe('第 1 / 1 处'))
    expect(option('wholeWord').getAttribute('aria-checked')).toBe('true')
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(1)

    // 取消区分大小写（保留全词，忽略大小写）：Lin / lin / LIN → 3 处，Linear 不算
    await act(async () => option('caseSensitive').click())
    await vi.waitFor(() => expect(status()).toBe('第 1 / 3 处'))
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(3)

    // 关掉全词 → 开启正则：林岚(走着|笑了) → 2 处
    await act(async () => option('wholeWord').click())
    await act(async () => option('regexp').click())
    expect(option('regexp').getAttribute('aria-checked')).toBe('true')
    await setInputValue(search, '林岚(走着|笑了)')
    await vi.waitFor(() => expect(status()).toBe('第 1 / 2 处'))
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(2)
    expect(panel.dataset.state).toBe('matches')

    // 非法正则：显示「正则写法有误」、状态 invalid、高亮清除、不崩溃
    await setInputValue(search, '林岚(')
    await vi.waitFor(() => expect(status()).toBe('正则写法有误'))
    expect(panel.dataset.state).toBe('invalid')
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(0)

    // 修正正则 → 3 处
    await setInputValue(search, '林岚.')
    await vi.waitFor(() => expect(status()).toBe('第 1 / 3 处'))
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(3)
    expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth + 1)
  })

  it('替换 / 全部替换成功后出现带「撤销」的 Snackbar，点撤销走 CodeMirror history 恢复正文与计数', async () => {
    const text = '林岚走了。林岚回头。林岚笑了。'
    await mount(<MobileCodeMirrorEditor content={text} mode="prose" />)
    const panel = await openFind()
    const status = () => panel.querySelector<HTMLElement>('.pk-me-find-status')!.textContent
    const search = panel.querySelector<HTMLInputElement>('input[name="search"]')!
    const replaceInput = panel.querySelector<HTMLInputElement>('input[name="replace"]')!
    await setInputValue(search, '林岚')
    await vi.waitFor(() => expect(status()).toBe('第 1 / 3 处'))
    await setInputValue(replaceInput, '她')

    // 单处替换 → 已替换 1 处 + Snackbar「已替换 1 处」带撤销
    await act(async () => { panel.querySelector<HTMLButtonElement>('button[name="replace"]')!.click() })
    await vi.waitFor(() => expect(editorView().state.doc.toString()).toBe('她走了。林岚回头。林岚笑了。'))
    await vi.waitFor(() => expect(status()).toBe('第 1 / 2 处'))
    expect(panel.querySelector('.pk-me-find-replaced')?.textContent).toBe('已替换 1 处')
    await vi.waitFor(() => expect(toastTitle()).toBe('已替换 1 处'))
    const undo = toastButton('撤销')
    expect(undo).toBeTruthy()
    expect(undo!.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    const toast = document.querySelector<HTMLElement>('.pi-toast')!
    const toastRect = toast.getBoundingClientRect()
    expect(toastRect.left).toBeGreaterThanOrEqual(0)
    expect(toastRect.right).toBeLessThanOrEqual(390.5)
    await act(async () => { undo!.click() })
    await vi.waitFor(() => expect(editorView().state.doc.toString()).toBe(text))
    await vi.waitFor(() => expect(status()).toBe('第 1 / 3 处'))
    await vi.waitFor(() => expect(document.querySelectorAll('.pi-toast')).toHaveLength(0))
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(3)

    // 全部替换 → 已替换 3 处 + Snackbar「已全部替换 3 处」；撤销一次全部恢复
    await act(async () => { panel.querySelector<HTMLButtonElement>('button[name="replaceAll"]')!.click() })
    await vi.waitFor(() => expect(editorView().state.doc.toString()).toBe('她走了。她回头。她笑了。'))
    await vi.waitFor(() => expect(status()).toBe('没有找到「林岚」'))
    expect(panel.querySelector('.pk-me-find-replaced')?.textContent).toBe('已替换 3 处')
    expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(0)
    await vi.waitFor(() => expect(toastTitle()).toBe('已全部替换 3 处'))
    const undoAll = toastButton('撤销')
    expect(undoAll).toBeTruthy()
    await act(async () => { undoAll!.click() })
    await vi.waitFor(() => expect(editorView().state.doc.toString()).toBe(text))
    await vi.waitFor(() => expect(status()).toBe('第 1 / 3 处'))
    await vi.waitFor(() => expect(host!.querySelectorAll('.pk-me-find-hit').length).toBe(3))
    await vi.waitFor(() => expect(document.querySelectorAll('.pi-toast')).toHaveLength(0))
  })

  it('选项参与替换：区分大小写 + 全词 + 全部替换只改匹配项；只读时选项行仍可用、替换行隐藏且无 Snackbar', async () => {
    await mount(<MobileCodeMirrorEditor content="Lin lin LIN Linear" mode="prose" />)
    const panel = await openFind()
    const status = () => panel.querySelector('.pk-me-find-status')!.textContent
    const search = panel.querySelector<HTMLInputElement>('input[name="search"]')!
    const replaceInput = panel.querySelector<HTMLInputElement>('input[name="replace"]')!
    await setInputValue(search, 'Lin')
    await vi.waitFor(() => expect(status()).toBe('第 1 / 4 处'))
    await act(async () => { panel.querySelector<HTMLButtonElement>('button[data-option="caseSensitive"]')!.click() })
    await vi.waitFor(() => expect(status()).toBe('第 1 / 2 处'))
    await act(async () => { panel.querySelector<HTMLButtonElement>('button[data-option="wholeWord"]')!.click() })
    await vi.waitFor(() => expect(status()).toBe('第 1 / 1 处'))
    await setInputValue(replaceInput, 'X')
    await act(async () => { panel.querySelector<HTMLButtonElement>('button[name="replaceAll"]')!.click() })
    await vi.waitFor(() => expect(editorView().state.doc.toString()).toBe('X lin LIN Linear'))
    expect(panel.querySelector('.pk-me-find-replaced')?.textContent).toBe('已替换 1 处')
    expect(toastTitle()).toBe('已全部替换 1 处')
    await act(async () => root!.unmount())
    root = undefined
    host?.remove()
    host = undefined
    await vi.waitFor(() => expect(document.querySelectorAll('.pi-toast')).toHaveLength(0))

    const locatorRef: { current: ProseLocator | null } = { current: null }
    await mount(<MobileCodeMirrorEditor content="Lin lin LIN" mode="prose" editable={false} ref={node => { locatorRef.current = node }} />)
    await vi.waitFor(() => expect(locatorRef.current).not.toBeNull())
    await act(async () => { locatorRef.current!.openFind() })
    await vi.waitFor(() => expect(host!.querySelector('.pk-me-find')).not.toBeNull())
    const roPanel = host!.querySelector<HTMLElement>('.pk-me-find')!
    expect(roPanel.dataset.readonly).toBe('true')
    expect(roPanel.querySelectorAll('.pk-me-find-opt')).toHaveLength(3)
    expect(roPanel.querySelector('input[name="replace"]')).toBeNull()
    await act(async () => { roPanel.querySelector<HTMLButtonElement>('button[data-option="wholeWord"]')!.click() })
    expect(roPanel.querySelector('button[data-option="wholeWord"]')!.getAttribute('aria-checked')).toBe('true')
    const roSearch = roPanel.querySelector<HTMLInputElement>('input[name="search"]')!
    await setInputValue(roSearch, 'zzz')
    await vi.waitFor(() => expect(roPanel.querySelector('.pk-me-find-status')!.textContent).toBe('没有找到「zzz」'))
    expect(document.querySelectorAll('.pi-toast')).toHaveLength(0)
  })

  it('1280px 桌面零回归：桌面编辑器无移动 .pk-me-find 与选项行，仍打开桌面 .cm-search（含三选项复选框）', async () => {
    await page.viewport(1280, 800)
    await mount(<MobileCodeMirrorEditor content="林岚走了。林岚回头。" mode="prose" />, { width: 1280, height: 700 })
    await vi.waitFor(() => expect(host!.querySelector('[data-mobile-editor="false"]')).not.toBeNull())
    for (const selector of ['.pk-me-dock', '.pk-me-acc', '.pk-me-find', '.pk-me-find-options', '.pk-me-find-opt']) {
      expect(host!.querySelector(selector), selector).toBeNull()
    }
    const content = host!.querySelector<HTMLElement>('.cm-content')!
    await act(async () => {
      content.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    await vi.waitFor(() => expect(host!.querySelector('.cm-search')).not.toBeNull())
    expect(host!.querySelector('.pk-me-find')).toBeNull()
    expect(host!.querySelectorAll('.cm-search-options .pi-check')).toHaveLength(3)
    expect(host!.querySelector('.cm-search-options')?.textContent).toBe('区分大小写正则表达式全词匹配')
  })
})
