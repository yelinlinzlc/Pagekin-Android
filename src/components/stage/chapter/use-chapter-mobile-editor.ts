import { useCallback, useSyncExternalStore } from 'react'
import { useIsMobileContainer } from '../../mobile/useIsMobileViewport'

type ShellMobileState = 'none' | 'mobile' | 'desktop'

/**
 * 章节编辑面移动模式判定（D3-4b）：
 * - 章节页在 StageShell 内时以 `.stage-shell[data-mobile='true']` 为准（StageShell 已同时判断视口与容器 ≤820px），
 *   避免桌面窄窗口下正文栏本身窄于 820px 被误判成移动模式；
 * - 独立挂载（无 .stage-shell 祖先，如组件测试/嵌入式宿主）时退回 useIsMobileContainer(root) 按容器宽度 ≤820px 判定；
 * - 桌面 ≥821px 的 StageShell 不写 data-mobile，恒为桌面分支。
 */
export function useChapterMobileEditor(root: HTMLElement | null): boolean {
  const containerMobile = useIsMobileContainer(root)

  const subscribe = useCallback((onChange: () => void) => {
    if (!root) return () => {}
    const shell = root.closest<HTMLElement>('.stage-shell')
    if (!shell || typeof MutationObserver === 'undefined') return () => {}
    const observer = new MutationObserver(onChange)
    observer.observe(shell, { attributes: true, attributeFilter: ['data-mobile'] })
    return () => observer.disconnect()
  }, [root])

  const getSnapshot = useCallback((): ShellMobileState => {
    if (!root) return 'none'
    const shell = root.closest<HTMLElement>('.stage-shell')
    if (!shell) return 'none'
    return shell.dataset.mobile === 'true' ? 'mobile' : 'desktop'
  }, [root])

  const getServerSnapshot = useCallback((): ShellMobileState => 'none', [])

  const shellState = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  if (shellState === 'mobile') return true
  if (shellState === 'desktop') return false
  return containerMobile === true
}
