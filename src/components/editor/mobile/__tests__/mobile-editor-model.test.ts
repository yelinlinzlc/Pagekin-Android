import { describe, expect, it, vi } from 'vitest'
import { EditorSelection, EditorState } from '@codemirror/state'
import {
  CompositionTracker,
  INITIAL_COMPOSITION_STATE,
  attachCompositionListeners,
  createCompositionTracker,
  reduceComposition,
  shouldDeferSave,
} from '../composition-state'
import {
  MOBILE_INDENT,
  imeInsetFromViewport,
  isRectVisible,
  planIndent,
} from '../mobile-editor-extensions'

describe('composition-state：IME 组合输入状态机', () => {
  it('start/update/end 归约：嵌套 start 要等对应 end 全部结束才退出组合', () => {
    let state = INITIAL_COMPOSITION_STATE
    expect(shouldDeferSave(state)).toBe(false)
    state = reduceComposition(state, 'start')
    expect(state).toMatchObject({ composing: true, depth: 1, revision: 1 })
    expect(shouldDeferSave(state)).toBe(true)
    state = reduceComposition(state, 'update')
    expect(state).toMatchObject({ composing: true, depth: 1, revision: 2 })
    state = reduceComposition(state, 'start')
    expect(state).toMatchObject({ composing: true, depth: 2 })
    state = reduceComposition(state, 'end')
    expect(state).toMatchObject({ composing: true, depth: 1 })
    state = reduceComposition(state, 'end')
    expect(state).toMatchObject({ composing: false, depth: 0 })
    expect(shouldDeferSave(state)).toBe(false)
    // 多余的 end 不出现负 depth
    expect(reduceComposition(state, 'end')).toMatchObject({ composing: false, depth: 0 })
    // 只有 update 没有 start 的输入法也按组合中处理
    expect(reduceComposition(INITIAL_COMPOSITION_STATE, 'update')).toMatchObject({ composing: true, depth: 1 })
  })

  it('CompositionTracker 只在 composing 翻转时通知订阅者，reset 复位', () => {
    const tracker = createCompositionTracker()
    expect(tracker).toBeInstanceOf(CompositionTracker)
    const listener = vi.fn()
    const unsubscribe = tracker.subscribe(listener)
    tracker.dispatch('start')
    tracker.dispatch('update')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(tracker.composing).toBe(true)
    tracker.dispatch('end')
    expect(listener).toHaveBeenCalledTimes(2)
    expect(tracker.composing).toBe(false)
    tracker.dispatch('start')
    tracker.reset()
    expect(tracker.composing).toBe(false)
    expect(listener).toHaveBeenCalledTimes(4)
    unsubscribe()
    tracker.dispatch('start')
    expect(listener).toHaveBeenCalledTimes(4)
  })

  it('attachCompositionListeners 可挂任意 EventTarget，清理后解绑并复位', () => {
    const target = new EventTarget()
    const tracker = new CompositionTracker()
    const detach = attachCompositionListeners(target, tracker)
    target.dispatchEvent(new Event('compositionstart'))
    expect(tracker.composing).toBe(true)
    target.dispatchEvent(new Event('compositionupdate'))
    expect(tracker.stateSnapshot.revision).toBe(2)
    target.dispatchEvent(new Event('compositionend'))
    expect(tracker.composing).toBe(false)
    target.dispatchEvent(new Event('compositionstart'))
    expect(tracker.composing).toBe(true)
    detach()
    expect(tracker.composing).toBe(false)
    target.dispatchEvent(new Event('compositionstart'))
    expect(tracker.composing).toBe(false)
  })
})

describe('planIndent：两个全角空格缩进（08 §6.5）', () => {
  it('缩进常量是两个 U+3000', () => {
    expect(MOBILE_INDENT).toBe('\u3000\u3000')
    expect([...MOBILE_INDENT]).toHaveLength(2)
    expect(MOBILE_INDENT.length).toBe(2)
  })

  it('空选区：光标处插入两个全角空格，光标落在插入文本之后', () => {
    const doc = { lineAt: () => ({ from: 0 }) }
    const plan = planIndent(doc, { from: 5, to: 5 })
    expect(plan).toEqual({
      change: { from: 5, to: 5, insert: '\u3000\u3000' },
      selection: { anchor: 7, head: 7 },
      insertedAt: 5,
    })
  })

  it('非空选区：只在选区首行行首插入，选区内容整体后移两位（含反向选区）', () => {
    const state = EditorState.create({
      doc: '第一段。\n第二段文字。\n第三段。',
      selection: EditorSelection.range(7, 11), // 第二行内的选区（行首 5）
    })
    const lineStart = state.doc.line(2).from
    expect(lineStart).toBe(5)
    const plan = planIndent(state.doc, state.selection.main)
    expect(plan.insertedAt).toBe(lineStart)
    expect(plan.change).toEqual({ from: lineStart, to: lineStart, insert: MOBILE_INDENT })
    expect(plan.selection).toEqual({ anchor: 7 + 2, head: 11 + 2 })

    const reversed = EditorSelection.range(11, 7)
    const reversedPlan = planIndent(state.doc, reversed)
    expect(reversedPlan.change.from).toBe(lineStart)
    expect(reversedPlan.selection).toEqual({ anchor: 11 + 2, head: 7 + 2 })
    const applied = state.update({ changes: plan.change, selection: plan.selection }).state
    expect(applied.doc.toString()).toBe('第一段。\n\u3000\u3000第二段文字。\n第三段。')
    expect(applied.sliceDoc(applied.selection.main.from, applied.selection.main.to)).toBe('段文字。')
  })

  it('多行选区只在首行行首插入一次', () => {
    const state = EditorState.create({
      doc: '第一行\n第二行\n第三行',
      selection: EditorSelection.range(5, 9),
    })
    // 选区从第二行中部跨到第三行：首行行首是第二行开头 4，只插一次
    const plan = planIndent(state.doc, state.selection.main)
    expect(plan.change).toEqual({ from: 4, to: 4, insert: '\u3000\u3000' })
    expect(plan.selection).toEqual({ anchor: 7, head: 11 })
    const applied = state.update({ changes: plan.change, selection: plan.selection }).state
    expect(applied.doc.toString()).toBe('第一行\n\u3000\u3000第二行\n第三行')
    expect(applied.sliceDoc(applied.selection.main.from, applied.selection.main.to)).toBe('二行\n第')
  })
})

describe('visualViewport / 可视区纯函数', () => {
  it('由 innerHeight 与 visualViewport 估算软键盘遮挡高度', () => {
    expect(imeInsetFromViewport(800, { height: 480, offsetTop: 0 })).toBe(320)
    expect(imeInsetFromViewport(800, { height: 480, offsetTop: 40 })).toBe(280)
    expect(imeInsetFromViewport(800, { height: 840, offsetTop: 0 })).toBe(0)
    expect(imeInsetFromViewport(800, null)).toBe(0)
    expect(imeInsetFromViewport(Number.NaN, { height: 480, offsetTop: 0 })).toBe(0)
    expect(imeInsetFromViewport(800, { height: Number.NaN, offsetTop: 0 })).toBe(0)
  })

  it('判断光标矩形是否完整落在可视区（含余量）', () => {
    const viewport = { top: 0, bottom: 500 }
    expect(isRectVisible({ top: 100, bottom: 140 }, viewport, 24)).toBe(true)
    expect(isRectVisible({ top: 10, bottom: 40 }, viewport, 24)).toBe(false)
    expect(isRectVisible({ top: 470, bottom: 510 }, viewport, 24)).toBe(false)
    expect(isRectVisible({ top: 30, bottom: 470 }, viewport, 16)).toBe(true)
  })
})
