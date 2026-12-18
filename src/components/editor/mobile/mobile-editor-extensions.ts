/**
 * CodeMirror 6 移动行为扩展与命令（D3-5 / 08 §6.5、§4.4）。
 * - 缩进：插入两个全角空格 U+3000 U+3000（触屏等价桌面 Tab）
 * - 撤销/重做：复用编辑器已装的 history keymap（不新增 @codemirror/commands 依赖）
 * - 查找高亮：把 find-replace-model 的匹配渲染成 Decoration
 * - IME：contentDOM 的输入属性 + composition 事件转发给 tracker
 * - visualViewport：软键盘弹出/尺寸变化时把光标滚入可视区，并在销毁时清理监听
 */
import { RangeSetBuilder, StateEffect, StateField, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  runScopeHandlers,
  type DecorationSet,
} from '@codemirror/view'
import { CompositionTracker, type CompositionEventKind } from './composition-state'
import type { FindMatch } from './find-replace-model'

/** 移动端「缩进」= 两个全角空格（U+3000 ×2），与 09 D-01 / 08 §6.5 一致 */
export const MOBILE_INDENT = '\u3000\u3000'

export interface IndentPlan {
  change: { from: number; to: number; insert: string }
  selection: { anchor: number; head: number }
  insertedAt: number
}

interface LineDoc {
  lineAt(pos: number): { from: number }
}

/**
 * 计算缩进变更（纯函数）：
 * - 光标（空选区）：在光标处插入两个全角空格，光标落在插入文本之后；
 * - 非空选区（跨行或不跨行）：只在选区首行行首插入（与 08 §6.5「多行选区只在首行行首插入」一致），
 *   选区文本整体后移两个字符，保持原选中内容不变。
 */
export function planIndent(
  doc: LineDoc,
  selection: { from: number; to: number; anchor?: number; head?: number },
  indent: string = MOBILE_INDENT,
): IndentPlan {
  const { from, to } = selection
  const delta = indent.length
  if (from === to) {
    const caret = from + delta
    return {
      change: { from, to: from, insert: indent },
      selection: { anchor: caret, head: caret },
      insertedAt: from,
    }
  }
  const insertedAt = doc.lineAt(from).from
  const anchor = (selection.anchor ?? from) + delta
  const head = (selection.head ?? to) + delta
  return {
    change: { from: insertedAt, to: insertedAt, insert: indent },
    selection: { anchor, head },
    insertedAt,
  }
}

/** 工具栏/快捷条「缩进」命令：只读时返回 false。 */
export function insertIndent(view: EditorView): boolean {
  if (view.state.readOnly) return false
  const main = view.state.selection.main
  const plan = planIndent(view.state.doc, main)
  view.dispatch({
    changes: plan.change,
    selection: plan.selection,
    scrollIntoView: true,
    userEvent: 'input.indent',
  })
  return true
}

function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  const platform = navigator.platform || navigator.userAgent || ''
  return /Mac|iPhone|iPad|iPod/i.test(platform)
}

/**
 * 通过 CodeMirror 已注册的 editor keymap（basicSetup 自带 historyKeymap）执行撤销/重做，
 * 不直接依赖 @codemirror/commands 包（上游未把它列为直接依赖）。
 */
export function runHistoryShortcut(view: EditorView, direction: 'undo' | 'redo'): boolean {
  if (typeof KeyboardEvent === 'undefined') return false
  const apple = isApplePlatform()
  const eventInit: KeyboardEventInit = direction === 'undo'
    ? { key: 'z', code: 'KeyZ', keyCode: 90, ctrlKey: !apple, metaKey: apple, bubbles: true, cancelable: true }
    : apple
      ? { key: 'z', code: 'KeyZ', keyCode: 90, metaKey: true, shiftKey: true, bubbles: true, cancelable: true }
      : { key: 'y', code: 'KeyY', keyCode: 89, ctrlKey: true, bubbles: true, cancelable: true }
  const event = new KeyboardEvent('keydown', eventInit)
  try {
    return runScopeHandlers(view, event, 'editor')
  } catch {
    return false
  }
}

export function mobileUndo(view: EditorView): boolean {
  return runHistoryShortcut(view, 'undo')
}

export function mobileRedo(view: EditorView): boolean {
  return runHistoryShortcut(view, 'redo')
}

/* ---------- 查找高亮装饰 ---------- */

const setMobileFindHighlights = StateEffect.define<{ matches: readonly FindMatch[]; current: number }>()

function buildFindHighlights(matches: readonly FindMatch[], current: number): DecorationSet {
  const sorted = [...matches].filter(match => match.to > match.from).sort((a, b) => a.from - b.from || a.to - b.to)
  const builder = new RangeSetBuilder<Decoration>()
  let lastTo = -1
  sorted.forEach((match, index) => {
    if (match.from < lastTo) return
    lastTo = match.to
    const isCurrent = index + 1 === current
    builder.add(
      match.from,
      match.to,
      Decoration.mark({ class: isCurrent ? 'pk-me-find-hit pk-me-find-hit--cur' : 'pk-me-find-hit' }),
    )
  })
  return builder.finish()
}

export const mobileFindHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = transaction.docChanged ? decorations.map(transaction.changes) : decorations
    for (const effect of transaction.effects) {
      if (effect.is(setMobileFindHighlights)) {
        next = buildFindHighlights(effect.value.matches, effect.value.current)
      }
    }
    return next
  },
  provide: field => EditorView.decorations.from(field),
})

/** 更新移动查找面板的匹配高亮；matches 为空时清空。 */
export function setMobileFindHighlightsInView(
  view: EditorView,
  matches: readonly FindMatch[],
  currentIndex: number,
): void {
  view.dispatch({ effects: setMobileFindHighlights.of({ matches, current: currentIndex }) })
}

/* ---------- visualViewport / 软键盘 ---------- */

export interface VisualViewportLike {
  height: number
  offsetTop: number
}

/** 纯函数：由 innerHeight 与 visualViewport 估算软键盘遮挡高度（px，>=0，四舍五入）。 */
export function imeInsetFromViewport(innerHeight: number, viewport: VisualViewportLike | null | undefined): number {
  if (!viewport) return 0
  if (!Number.isFinite(innerHeight) || !Number.isFinite(viewport.height) || !Number.isFinite(viewport.offsetTop)) return 0
  return Math.max(0, Math.round(innerHeight - viewport.height - viewport.offsetTop))
}

export interface RectLike {
  top: number
  bottom: number
}

/** 纯函数：判断光标矩形是否完整落在可视区（含上下余量）。 */
export function isRectVisible(rect: RectLike, viewport: RectLike, margin = 24): boolean {
  return rect.top >= viewport.top + margin && rect.bottom <= viewport.bottom - margin
}

/**
 * 把当前光标/选区头滚动到可视区（优先 nearest，不盲目居中）。
 * 底部留 48dp 余量，符合 08 §4.4（顶部 16、底部 48）。
 */
export function scrollCursorIntoView(view: EditorView, margin = 48): boolean {
  const head = view.state.selection.main.head
  view.dispatch({
    effects: EditorView.scrollIntoView(head, { y: 'nearest', yMargin: margin }),
  })
  return true
}

export interface ScrollOnResizeOptions {
  /** visualViewport 变化时回调软键盘估算高度（px）；SSR / 无 visualViewport 时为 0 */
  onInsetChange?: (inset: number) => void
  margin?: number
}

/**
 * 监听 window.visualViewport 的 resize/scroll（及 window resize），软键盘弹出或尺寸变化时把光标滚入可视区。
 * 返回清理函数；SSR / 无 window 环境安全（直接返回 noop）。
 */
export function scrollCursorIntoViewOnResize(
  view: EditorView,
  options: ScrollOnResizeOptions = {},
): () => void {
  if (typeof window === 'undefined') return () => {}
  const vv = typeof window.visualViewport !== 'undefined' ? window.visualViewport : null
  let rafId: number | null = null
  const run = () => {
    rafId = null
    if (typeof view.contentDOM === 'undefined' || !view.dom.isConnected) return
    try {
      scrollCursorIntoView(view, options.margin ?? 48)
    } catch {
      // 视图销毁边缘 / 测试假视图：不让滚动失败拖垮输入
    }
    options.onInsetChange?.(imeInsetFromViewport(window.innerHeight, vv))
  }
  const schedule = () => {
    if (rafId !== null) return
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(run)
    } else {
      run()
    }
  }
  vv?.addEventListener('resize', schedule)
  vv?.addEventListener('scroll', schedule)
  window.addEventListener('resize', schedule)
  return () => {
    vv?.removeEventListener('resize', schedule)
    vv?.removeEventListener('scroll', schedule)
    window.removeEventListener('resize', schedule)
    if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    rafId = null
  }
}

const mobileViewportPlugin = ViewPlugin.fromClass(class {
  private readonly cleanup: () => void

  constructor(view: EditorView) {
    this.cleanup = scrollCursorIntoViewOnResize(view)
  }

  destroy() {
    this.cleanup()
  }
})

/* ---------- 组合输入 / 输入属性 ---------- */

export interface MobileEditorExtensionOptions {
  /** 传入宿主自己的 tracker 可读取组合输入状态（组合期间推迟保存/重排） */
  tracker?: CompositionTracker
  onComposingChange?: (composing: boolean) => void
}

/** 仅组合输入相关的扩展（宿主已有自己的视图扩展时可单独使用）。 */
export function mobileCompositionExtension(options: MobileEditorExtensionOptions = {}): Extension {
  const tracker = options.tracker ?? new CompositionTracker()
  // 只观察，不拦截默认 IME 行为（返回 false 让 CodeMirror/浏览器继续处理）
  const forward = (kind: CompositionEventKind) => () => {
    const wasComposing = tracker.composing
    tracker.dispatch(kind)
    if (wasComposing !== tracker.composing) options.onComposingChange?.(tracker.composing)
    return false
  }
  return [
    EditorView.contentAttributes.of({
      autocapitalize: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
      enterkeyhint: 'enter',
    }),
    EditorView.domEventHandlers({
      compositionstart: forward('start'),
      compositionupdate: forward('update'),
      compositionend: forward('end'),
    }),
  ]
}

/** CodeMirrorEditor 移动模式追加的扩展集合（不影响桌面模式：只有 mobile=true 时才加入）。 */
export function mobileEditorExtensions(options: MobileEditorExtensionOptions = {}): Extension[] {
  return [
    mobileCompositionExtension(options),
    mobileViewportPlugin,
  ]
}
