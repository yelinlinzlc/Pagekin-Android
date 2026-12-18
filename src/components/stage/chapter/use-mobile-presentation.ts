import { useSyncExternalStore } from 'react'

/**
 * 审稿报告 / 修稿差异 / 批注统一修改的移动呈现判定（D3-4d）。
 *
 * 与 D3-4b 的章节编辑面判定一致：以 StageShell 写出的 `data-mobile='true'` 为准，
 * 桌面 ≥821px 不写 data-mobile，恒为桌面分支。这里不按自身容器宽度判定——
 * 侧页/差异卡在桌面本身也可能窄于 820px，按自身宽度会误切移动布局。
 *
 * 父组件已经知道 mobile 时可直接传 `override`；独立挂载（测试/嵌入式）时退回
 * 侦测文档中是否存在 `.stage-shell[data-mobile='true']` 或 `.paper-ink[data-mobile='true']`。
 */
function hasMobileSurface(): boolean {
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

export function useMobilePresentation(override?: boolean): boolean {
  return useSyncExternalStore(
    subscribe,
    () => override ?? hasMobileSurface(),
    () => false,
  )
}
