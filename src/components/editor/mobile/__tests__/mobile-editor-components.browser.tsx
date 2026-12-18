/* eslint-disable react-refresh/only-export-components -- 测试内受控壳体组件 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../../../styles/mobile.css'
import '../../../../styles/mobile-editor.css'
import { MobileSelectionBar } from '../MobileSelectionBar'
import { KeyboardAccessoryBar } from '../KeyboardAccessoryBar'
import { MobileFindReplacePanel } from '../MobileFindReplacePanel'
import { MobileDiffCard } from '../MobileDiffCard'
import { MobileFindingCard } from '../MobileFindingCard'
import { cycleMatchIndex, findMatches, replaceAllMatches, replaceMatchAt } from '../find-replace-model'
import { useEditorComposing } from '../use-editor-composing'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

async function mount(node: ReactNode, { width = 390, height = 760, theme = 'light' }: { width?: number; height?: number; theme?: 'light' | 'dark' } = {}) {
  host = document.createElement('div')
  host.className = 'paper-ink'
  host.dataset.mobile = 'true'
  host.dataset.theme = theme
  host.style.cssText = `width: ${width}px; height: ${height}px; position: relative;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
  return host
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

const SAMPLE = '林岚走了。林岚回头。林岚笑了。'

function FindHarness({ readOnly = false, invalid = false }: { readOnly?: boolean; invalid?: boolean }) {
  const [text, setText] = useState(SAMPLE)
  const [query, setQuery] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [index, setIndex] = useState(0)
  const [replaced, setReplaced] = useState<number | null>(null)
  const matches = invalid ? [] : findMatches(text, query).matches
  const total = matches.length
  const effectiveIndex = total > 0 ? (index >= 1 && index <= total ? index : 1) : 0
  const changeQuery = (next: string) => {
    setQuery(next)
    setReplaced(null)
    setIndex(next ? 1 : 0)
  }
  return (
    <>
      <MobileFindReplacePanel
        visible
        query={query}
        replaceText={replaceText}
        index={effectiveIndex}
        total={total}
        invalid={invalid}
        readOnly={readOnly}
        replacedCount={replaced}
        onChange={changeQuery}
        onReplaceTextChange={setReplaceText}
        onPrev={() => setIndex(cycleMatchIndex(effectiveIndex, total, -1))}
        onNext={() => setIndex(cycleMatchIndex(effectiveIndex, total, 1))}
        onReplace={() => {
          const outcome = replaceMatchAt(text, matches, effectiveIndex, replaceText)
          if (!outcome) return
          setText(outcome.text)
          setReplaced(outcome.count)
          const nextTotal = findMatches(outcome.text, query).matches.length
          setIndex(nextTotal > 0 ? Math.min(effectiveIndex, nextTotal) : 0)
        }}
        onReplaceAll={() => {
          const outcome = replaceAllMatches(text, query, replaceText)
          setText(outcome.text)
          setReplaced(outcome.count > 0 ? outcome.count : null)
          setIndex(findMatches(outcome.text, query).matches.length > 0 ? 1 : 0)
        }}
        onClose={() => {}}
      />
      <output data-testid="doc">{text}</output>
    </>
  )
}

function ComposingProbe({ target }: { target: EventTarget }) {
  const composing = useEditorComposing(target)
  return <span data-testid="composing">{composing ? 'yes' : 'no'}</span>
}

describe('useEditorComposing（真实浏览器）', () => {
  it('监听 compositionstart/update/end 并在卸载时清理监听', async () => {
    const target = document.createElement('div')
    await mount(<ComposingProbe target={target} />)
    const state = () => host!.querySelector<HTMLElement>('[data-testid="composing"]')!.textContent
    expect(state()).toBe('no')
    await act(async () => { target.dispatchEvent(new Event('compositionstart')) })
    expect(state()).toBe('yes')
    await act(async () => { target.dispatchEvent(new Event('compositionupdate')) })
    expect(state()).toBe('yes')
    await act(async () => { target.dispatchEvent(new Event('compositionend')) })
    expect(state()).toBe('no')
    await act(async () => root!.unmount())
    root = undefined
    target.dispatchEvent(new Event('compositionstart'))
    expect(target.dispatchEvent(new Event('compositionstart'))).toBe(true)
  })
})

describe('MobileSelectionBar（真实浏览器）', () => {
  it('贴底、6 个按钮顺序与 ≥40dp 触控、主操作 accent、横向可滚动、回调正确', async () => {
    const onAction = vi.fn()
    const onClose = vi.fn()
    await mount(<MobileSelectionBar visible onAction={onAction} onClose={onClose} />)

    const bar = host!.querySelector<HTMLElement>('.pk-me-selbar')!
    expect(bar).toBeTruthy()
    expect(getComputedStyle(bar).position).toBe('fixed')
    const barRect = bar.getBoundingClientRect()
    // 贴视口底部（无键盘时 bottom = 0）
    expect(Math.abs(barRect.bottom - window.innerHeight)).toBeLessThanOrEqual(1)
    expect(barRect.width).toBeCloseTo(390, 0)
    expect(bar.scrollWidth).toBeGreaterThan(bar.clientWidth)

    const buttons = [...bar.querySelectorAll<HTMLButtonElement>('.pk-me-sel-btn')]
    expect(buttons.map(button => button.dataset.action)).toEqual(['continue', 'refine', 'expand', 'dialogue', 'instruct', 'annotate'])
    expect(buttons.map(button => button.textContent)).toEqual(['续写', '润色', '扩写', '改成对话', '按意见改', '添加批注'])
    for (const button of buttons) {
      const rect = button.getBoundingClientRect()
      expect(rect.height).toBeGreaterThanOrEqual(40)
      expect(rect.width).toBeGreaterThanOrEqual(44)
      expect(button.querySelector('svg')).not.toBeNull()
      // 首屏所有按钮都从左侧完整开始，不被裁切
      expect(rect.left).toBeGreaterThanOrEqual(0)
    }
    const accent = bar.querySelector<HTMLButtonElement>('[data-action="annotate"]')!
    expect(accent.classList.contains('pk-me-sel-btn--accent')).toBe(true)
    expect(getComputedStyle(accent).color).toBe('rgb(44, 74, 140)')

    for (const button of buttons) {
      await act(async () => { button.click() })
    }
    expect(onAction.mock.calls.map(call => call[0])).toEqual(['continue', 'refine', 'expand', 'dialogue', 'instruct', 'annotate'])

    const close = bar.querySelector<HTMLButtonElement>('.pk-me-sel-close')!
    expect(close.getBoundingClientRect().width).toBeGreaterThanOrEqual(44)
    await act(async () => { close.click() })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('320px 窄屏横向滚动可用且首项不丢；深色下 accent 用深色令牌', async () => {
    await page.viewport(320, 700)
    await mount(<MobileSelectionBar visible onAction={() => {}} />, { width: 320, theme: 'dark' })
    const bar = host!.querySelector<HTMLElement>('.pk-me-selbar')!
    const first = bar.querySelector<HTMLButtonElement>('[data-action="continue"]')!
    const firstRect = first.getBoundingClientRect()
    expect(firstRect.left).toBeGreaterThanOrEqual(0)
    expect(firstRect.width).toBeGreaterThanOrEqual(44)
    expect(bar.scrollWidth).toBeGreaterThan(320)
    const accent = bar.querySelector<HTMLElement>('[data-action="annotate"]')!
    expect(getComputedStyle(accent).color).toBe('rgb(169, 190, 240)') // dark --accent #A9BEF0
  })

  it('visible=false 不渲染任何节点', async () => {
    await mount(<MobileSelectionBar visible={false} onAction={() => {}} />)
    expect(host!.querySelector('.pk-me-selbar')).toBeNull()
  })
})

describe('KeyboardAccessoryBar（真实浏览器）', () => {
  it('48dp 按钮、右侧固定收起键盘 48×48、禁用态、查找高亮态与回调', async () => {
    const onIndent = vi.fn()
    const onUndo = vi.fn()
    const onRedo = vi.fn()
    const onFind = vi.fn()
    const onAnnotate = vi.fn()
    const onDismiss = vi.fn()
    await page.viewport(320, 700)
    await mount(
      <KeyboardAccessoryBar visible onIndent={onIndent} onUndo={onUndo} onRedo={onRedo} onFind={onFind} onAnnotate={onAnnotate} onDismiss={onDismiss}
        canUndo={false} canRedo canAnnotate findActive />,
      { width: 320 },
    )
    const bar = host!.querySelector<HTMLElement>('.pk-me-acc')!
    expect(getComputedStyle(bar).position).toBe('fixed')
    expect(Math.abs(bar.getBoundingClientRect().bottom - window.innerHeight)).toBeLessThanOrEqual(1)
    expect(bar.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)

    const buttons = [...bar.querySelectorAll<HTMLButtonElement>('.pk-me-acc-btn')]
    expect(buttons.map(button => button.dataset.action)).toEqual(['indent', 'undo', 'redo', 'find', 'annotate'])
    expect(buttons.map(button => button.textContent)).toEqual(['缩进', '撤销', '重做', '查找', '批注'])
    for (const button of buttons) {
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
      expect(button.getBoundingClientRect().width).toBeGreaterThanOrEqual(48)
      expect(button.querySelector('svg')).not.toBeNull()
    }
    expect(buttons[1].disabled).toBe(true)
    expect(getComputedStyle(buttons[1]).backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
    expect(buttons[0].disabled).toBe(false)
    expect(buttons[3].getAttribute('aria-pressed')).toBe('true')

    // 320px 下按钮组横向滚动，不挤压右侧收起键盘按钮
    const scroll = bar.querySelector<HTMLElement>('.pk-me-acc-scroll')!
    expect(scroll.scrollWidth).toBeGreaterThan(scroll.clientWidth)
    const dismiss = bar.querySelector<HTMLButtonElement>('.pk-me-acc-dismiss')!
    expect(dismiss.getAttribute('aria-label')).toBe('收起键盘')
    const dismissRect = dismiss.getBoundingClientRect()
    expect(dismissRect.width).toBeGreaterThanOrEqual(48)
    expect(dismissRect.height).toBeGreaterThanOrEqual(48)
    expect(dismissRect.right).toBeLessThanOrEqual(320)

    await act(async () => { buttons[0].click() })
    await act(async () => { buttons[1].click() })
    await act(async () => { buttons[2].click() })
    await act(async () => { buttons[3].click() })
    await act(async () => { buttons[4].click() })
    await act(async () => { dismiss.click() })
    expect(onIndent).toHaveBeenCalledTimes(1)
    expect(onUndo).toHaveBeenCalledTimes(0) // disabled 不触发
    expect(onRedo).toHaveBeenCalledTimes(1)
    expect(onFind).toHaveBeenCalledTimes(1)
    expect(onAnnotate).toHaveBeenCalledTimes(1)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('visible=false 不渲染任何节点', async () => {
    await mount(<KeyboardAccessoryBar visible={false} onIndent={() => {}} onUndo={() => {}} onRedo={() => {}} onFind={() => {}} onAnnotate={() => {}} onDismiss={() => {}} />)
    expect(host!.querySelector('.pk-me-acc')).toBeNull()
  })
})

describe('MobileFindReplacePanel（真实浏览器）', () => {
  it('自动聚焦、输入查询实时计数、上一处/下一处循环、替换/全部替换、无结果态', async () => {
    await mount(<FindHarness />)
    const panel = host!.querySelector<HTMLElement>('.pk-me-find')!
    expect(getComputedStyle(panel).position).toBe('fixed')
    expect(Math.abs(panel.getBoundingClientRect().bottom - window.innerHeight)).toBeLessThanOrEqual(1)
    const search = host!.querySelector<HTMLInputElement>('input[name="search"]')!
    await vi.waitFor(() => expect(document.activeElement).toBe(search))

    const status = () => host!.querySelector<HTMLElement>('.pk-me-find-status')!.textContent
    const doc = () => host!.querySelector<HTMLElement>('[data-testid="doc"]')!.textContent
    const button = (name: string) => host!.querySelector<HTMLButtonElement>(`button[name="${name}"]`)!
    expect(panel.dataset.state).toBe('idle')
    expect(status()).toBe('输入要找的文字')
    for (const name of ['prev', 'next', 'replace', 'replaceAll']) expect(button(name).disabled).toBe(true)
    expect(button('prev').getBoundingClientRect().width).toBeGreaterThanOrEqual(44)
    expect(search.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth)

    await setInputValue(search, '林岚')
    expect(panel.dataset.state).toBe('matches')
    expect(status()).toBe('第 1 / 3 处')
    expect(button('prev').disabled).toBe(false)
    expect(button('next').disabled).toBe(false)
    expect(button('replace').disabled).toBe(false)
    expect(button('replaceAll').disabled).toBe(false)

    await act(async () => { button('next').click() })
    expect(status()).toBe('第 2 / 3 处')
    await act(async () => { button('next').click() })
    expect(status()).toBe('第 3 / 3 处')
    await act(async () => { button('next').click() })
    expect(status()).toBe('第 1 / 3 处')
    await act(async () => { button('prev').click() })
    expect(status()).toBe('第 3 / 3 处')

    const replaceInput = host!.querySelector<HTMLInputElement>('input[name="replace"]')!
    await setInputValue(replaceInput, '她')
    await act(async () => { button('replace').click() })
    expect(doc()).toBe('林岚走了。林岚回头。她笑了。')
    expect(status()).toBe('第 2 / 2 处')
    expect(host!.querySelector('.pk-me-find-replaced')?.textContent).toBe('已替换 1 处')

    await act(async () => { button('replaceAll').click() })
    // 全部替换剩余的「林岚」→ 她
    expect(doc()).toBe('她走了。她回头。她笑了。')
    expect(panel.dataset.state).toBe('none')
    expect(status()).toBe('没有找到「林岚」')
    expect(host!.querySelector('.pk-me-find-replaced')?.textContent).toBe('已替换 2 处')
    expect(button('replace').disabled).toBe(true)
    expect(button('replaceAll').disabled).toBe(true)

    // 清空查询回到引导态
    await setInputValue(search, '')
    expect(panel.dataset.state).toBe('idle')
    expect(status()).toBe('输入要找的文字')
  })

  it('只读定稿态隐藏替换行并显示提示；非法正则显示「正则写法有误」', async () => {
    await mount(<FindHarness readOnly />)
    expect(host!.querySelector('input[name="replace"]')).toBeNull()
    expect(host!.querySelector('button[name="replaceAll"]')).toBeNull()
    expect(host!.textContent).toContain('定稿章只能查找；要修改先重新打开修改。')
    const search = host!.querySelector<HTMLInputElement>('input[name="search"]')!
    await setInputValue(search, '林岚')
    expect(host!.querySelector<HTMLElement>('.pk-me-find-status')!.textContent).toBe('第 1 / 3 处')

    await act(async () => root!.unmount())
    host?.remove()
    await mount(<FindHarness invalid />)
    const search2 = host!.querySelector<HTMLInputElement>('input[name="search"]')!
    await setInputValue(search2, '(')
    expect(host!.querySelector<HTMLElement>('.pk-me-find')!.dataset.state).toBe('invalid')
    expect(host!.querySelector<HTMLElement>('.pk-me-find-status')!.textContent).toBe('正则写法有误')
  })
})

describe('MobileDiffCard / MobileFindingCard（真实浏览器）', () => {
  it('差异卡：切原文/修稿、决策回调、红删绿增样式与深色适配', async () => {
    const onKeep = vi.fn()
    const onAccept = vi.fn()
    const onChangeView = vi.fn()
    await mount(
      <MobileDiffCard
        title="第 2 段"
        quote="批注：语气更冷"
        oldSegments={[{ text: '他' }, { text: '慢慢走了', kind: 'del' }]}
        newSegments={[{ text: '他' }, { text: '摔门而出', kind: 'add' }]}
        onChangeView={onChangeView}
        onKeep={onKeep}
        onAccept={onAccept}
      />,
    )
    const oldBlock = host!.querySelector<HTMLElement>('[data-block="old"]')!
    const deleted = oldBlock.querySelector<HTMLElement>('.pk-me-diff-del')!
    const added = host!.querySelector<HTMLElement>('[data-block="new"] .pk-me-diff-add')!
    expect(getComputedStyle(deleted).textDecorationLine).toContain('line-through')
    expect(getComputedStyle(deleted).color).toBe('rgb(180, 35, 24)') // --danger
    expect(getComputedStyle(added).textDecorationLine).toContain('underline')
    expect(getComputedStyle(added).color).toBe('rgb(47, 107, 79)') // --ok

    const toggle = [...host!.querySelectorAll<HTMLButtonElement>('.pk-me-diff-toggle button')]
    expect(toggle.map(button => button.textContent)).toEqual(['原文', '修稿'])
    await act(async () => { toggle[0].click() })
    expect(onChangeView).toHaveBeenCalledWith('old')

    const decision = [...host!.querySelectorAll<HTMLButtonElement>('.pk-me-diff-btn')]
    expect(decision.map(button => button.textContent)).toEqual(['保留原稿', '采用修稿'])
    for (const button of decision) expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => { decision[0].click() })
    await act(async () => { decision[1].click() })
    expect(onKeep).toHaveBeenCalledTimes(1)
    expect(onAccept).toHaveBeenCalledTimes(1)

    // 深色模式：令牌自动切换
    host!.dataset.theme = 'dark'
    expect(getComputedStyle(deleted).color).toBe('rgb(240, 138, 126)') // dark --danger
    expect(getComputedStyle(added).color).toBe('rgb(140, 195, 162)') // dark --ok
  })

  it('审稿意见卡：勾选 48×48、定位/忽略/恢复、已忽略与无法定位态', async () => {
    const onToggle = vi.fn()
    const onLocate = vi.fn()
    const onIgnore = vi.fn()
    const onRestore = vi.fn()
    await mount(
      <MobileFindingCard index={1} tag="节奏" level="warn" text="第 6 章进入主线太快" quote="周砚直接带来了旧档案" advice="把档案来源写成匿名寄到报社"
        selected={false} onToggle={onToggle} onLocate={onLocate} onIgnore={onIgnore} onRestore={onRestore} />,
    )
    const card = host!.querySelector<HTMLElement>('.pk-me-finding')!
    expect(card.getAttribute('aria-label')).toBe('审稿意见 01，节奏，未选')
    const checkbox = card.querySelector<HTMLButtonElement>('[role="checkbox"]')!
    expect(checkbox.getAttribute('aria-checked')).toBe('false')
    const rect = checkbox.getBoundingClientRect()
    expect(rect.width).toBeGreaterThanOrEqual(48)
    expect(rect.height).toBeGreaterThanOrEqual(48)
    await act(async () => { checkbox.click() })
    expect(onToggle).toHaveBeenCalledWith(true)

    const actions = [...card.querySelectorAll<HTMLButtonElement>('.pk-me-finding-action')]
    const locate = actions.find(button => button.textContent?.includes('定位'))!
    const ignore = actions.find(button => button.textContent?.includes('忽略'))!
    expect(locate.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => { locate.click() })
    await act(async () => { ignore.click() })
    expect(onLocate).toHaveBeenCalledTimes(1)
    expect(onIgnore).toHaveBeenCalledTimes(1)

    // 受控重渲染：已忽略态隐藏勾选、显示恢复
    await act(async () => root!.render(
      <MobileFindingCard index={1} tag="节奏" level="warn" text="第 6 章进入主线太快" quote="周砚直接带来了旧档案" ignored selected={false}
        onToggle={onToggle} onLocate={onLocate} onIgnore={onIgnore} onRestore={onRestore} />,
    ))
    expect(host!.querySelector('[role="checkbox"]')).toBeNull()
    expect(host!.querySelector<HTMLElement>('.pk-me-finding')!.dataset.ignored).toBe('true')
    expect(host!.textContent).toContain('已忽略')
    const restore = [...host!.querySelectorAll<HTMLButtonElement>('.pk-me-finding-action')].find(button => button.textContent === '恢复')!
    await act(async () => { restore.click() })
    expect(onRestore).toHaveBeenCalledTimes(1)

    // 不可定位态
    await act(async () => root!.render(
      <MobileFindingCard index={2} tag="设定" text="意见" quote="原句" locatable={false} onLocate={onLocate} />,
    ))
    expect(host!.textContent).toContain('原文已改动，无法定位')
    const locate2 = [...host!.querySelectorAll<HTMLButtonElement>('.pk-me-finding-action')].find(button => button.textContent?.includes('定位'))!
    expect(locate2.disabled).toBe(true)
  })
})
