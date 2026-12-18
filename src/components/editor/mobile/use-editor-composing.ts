import { useEffect, useState } from 'react'
import { CompositionTracker, attachCompositionListeners } from './composition-state'

/**
 * 监听编辑器 contentDOM（或任意 EventTarget）的 compositionstart/update/end，返回是否处于 IME 组合输入中。
 * 宿主可在组合期间推迟保存/重排/隐藏选区快捷条（08 §6.5）。
 */
export function useEditorComposing(target: EventTarget | null | undefined): boolean {
  const [composing, setComposing] = useState(false)

  useEffect(() => {
    if (!target) return
    const tracker = new CompositionTracker()
    const unsubscribe = tracker.subscribe(() => setComposing(tracker.composing))
    const detach = attachCompositionListeners(target, tracker)
    return () => {
      detach()
      unsubscribe()
    }
  }, [target])

  return composing
}
