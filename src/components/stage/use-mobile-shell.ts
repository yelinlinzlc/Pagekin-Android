import { useSyncExternalStore } from 'react'

/**
 * D3-4e 设定 / 架构 / 角色页的移动呈现判定。
 *
 * 与 StageShell 写出的 `data-mobile='true'`（仅 ≤820px 移动壳）保持一致：
 * 桌面 ≥821px 不写 data-mobile，组件恒走原桌面分支，DOM / 行为零变化。
 * 独立挂载（组件测试 / 嵌入式）时侦测文档中是否存在移动壳标记。
 */
function hasMobileShell(): boolean {
  if (typeof document === 'undefined') return false
  return document.querySelector('.stage-shell[data-mobile="true"], .paper-ink[data-mobile="true"]') !== null
}

const listeners = new Set<() => void>()
let observer: MutationObserver | null = null

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  if (!observer && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    observer = new MutationObserver(() => {
      for (const listener of [...listeners]) listener()
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-mobile'],
      subtree: true,
    })
  }
  return () => {
    listeners.delete(onChange)
    if (listeners.size === 0) {
      observer?.disconnect()
      observer = null
    }
  }
}

export function useMobileShell(): boolean {
  return useSyncExternalStore(subscribe, hasMobileShell, () => false)
}
