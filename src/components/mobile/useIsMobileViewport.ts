import { useLayoutEffect, useState, useSyncExternalStore } from 'react'

/** D3-1 手机断点：与《08_安卓UIUX设计规范》一致，视口 ≤820px 启用移动壳。 */
export const MOBILE_BREAKPOINT_PX = 820
export const MOBILE_VIEWPORT_QUERY = `(max-width: ${MOBILE_BREAKPOINT_PX}px)`

function matchMediaSafe(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  try {
    return window.matchMedia(query)
  } catch {
    return null
  }
}

/**
 * 纯读取当前视口是否命中移动断点。
 * SSR / Node 测试 / 没有 matchMedia 的环境一律返回 false（按桌面处理）。
 */
export function matchesMobileViewport(query: string = MOBILE_VIEWPORT_QUERY): boolean {
  return matchMediaSafe(query)?.matches ?? false
}

function subscribe(onStoreChange: () => void): () => void {
  const mql = matchMediaSafe(MOBILE_VIEWPORT_QUERY)
  if (!mql) return () => {}
  if (typeof mql.addEventListener === 'function') {
    mql.addEventListener('change', onStoreChange)
    return () => mql.removeEventListener('change', onStoreChange)
  }
  // 旧版 WebView 只有 addListener / removeListener
  if (typeof mql.addListener === 'function') {
    mql.addListener(onStoreChange)
    return () => mql.removeListener(onStoreChange)
  }
  return () => {}
}

const getSnapshot = () => matchesMobileViewport(MOBILE_VIEWPORT_QUERY)

/** 服务端 / hydration 首帧固定按桌面渲染，避免水合不一致。 */
const getServerSnapshot = () => false

export function useIsMobileViewport(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

/**
 * 容器宽度是否 ≤820px（08 §10.2.3：分屏/折叠屏/嵌入式宿主按容器宽度判断）。
 * 返回 null 表示尚未测量（元素还没挂载或宽度为 0）。
 * 真实设备上 StageShell 容器宽 = 视口宽；Vitest browser 默认视口 414×896 而桌面用例把宿主 div
 * 固定为 1280px 宽，StageShell 需同时参考容器宽才不会把桌面宿主误切进移动壳。
 */
export function useIsMobileContainer(element: HTMLElement | null): boolean | null {
  const [mobile, setMobile] = useState<boolean | null>(null)

  useLayoutEffect(() => {
    if (!element) return
    const measure = () => {
      const width = element.getBoundingClientRect().width
      const next = width > 0 ? width <= MOBILE_BREAKPOINT_PX : null
      setMobile(current => (current === next ? current : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])

  return mobile
}
