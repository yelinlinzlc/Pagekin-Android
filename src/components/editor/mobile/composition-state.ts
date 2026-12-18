/**
 * IME 组合输入状态机（D3-5 / 08 §6.5）。
 * 纯逻辑不依赖 DOM：CodeMirror 扩展、React hook、宿主回调均可复用，Node 可直接单测。
 */

export type CompositionEventKind = 'start' | 'update' | 'end'

export interface CompositionState {
  composing: boolean
  /** 嵌套/重复 start 计数，end 归零后才算组合结束 */
  depth: number
  /** 每次事件自增，便于宿主判断“组合期间是否发生过更新” */
  revision: number
}

export const INITIAL_COMPOSITION_STATE: CompositionState = Object.freeze({
  composing: false,
  depth: 0,
  revision: 0,
})

export function reduceComposition(state: CompositionState, kind: CompositionEventKind): CompositionState {
  if (kind === 'start') {
    return { composing: true, depth: state.depth + 1, revision: state.revision + 1 }
  }
  if (kind === 'update') {
    // 部分输入法只发 compositionupdate 不发 start：仍按组合中处理
    if (state.composing && state.depth > 0) return { ...state, revision: state.revision + 1 }
    return { composing: true, depth: 1, revision: state.revision + 1 }
  }
  const depth = Math.max(0, state.depth - 1)
  return { composing: depth > 0, depth, revision: state.revision + 1 }
}

/** 组合输入期间宿主应推迟保存/重排/触发 AI 选区条 */
export function shouldDeferSave(state: CompositionState): boolean {
  return state.composing
}

export class CompositionTracker {
  private state: CompositionState = INITIAL_COMPOSITION_STATE
  private readonly listeners = new Set<() => void>()

  get composing(): boolean {
    return this.state.composing
  }

  get stateSnapshot(): CompositionState {
    return this.state
  }

  dispatch(kind: CompositionEventKind): CompositionState {
    const previous = this.state
    const next = reduceComposition(previous, kind)
    this.state = next
    if (previous.composing !== next.composing) {
      for (const listener of this.listeners) listener()
    }
    return next
  }

  reset(): void {
    if (!this.state.composing) return
    this.state = { ...this.state, composing: false, depth: 0, revision: this.state.revision + 1 }
    for (const listener of this.listeners) listener()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}

export function createCompositionTracker(): CompositionTracker {
  return new CompositionTracker()
}

/** 把 composition 事件挂到任意 EventTarget（DOM 元素 / CodeMirror contentDOM / 测试用 EventTarget），返回清理函数。 */
export function attachCompositionListeners(target: EventTarget, tracker: CompositionTracker): () => void {
  const onStart = () => tracker.dispatch('start')
  const onUpdate = () => tracker.dispatch('update')
  const onEnd = () => tracker.dispatch('end')
  target.addEventListener('compositionstart', onStart)
  target.addEventListener('compositionupdate', onUpdate)
  target.addEventListener('compositionend', onEnd)
  return () => {
    target.removeEventListener('compositionstart', onStart)
    target.removeEventListener('compositionupdate', onUpdate)
    target.removeEventListener('compositionend', onEnd)
    tracker.reset()
  }
}
