import type { SettingsSection } from '../stores/layout-store'
import type { NavigationIntent, RunPaneFacet, WorkStage } from '../stores/navigation/navigation-intents'
import { navigate } from '../stores/navigation/navigation-intents'
import { isTerminalRunStatus, useWorkflowStore } from '../stores/workflow-store'

/**
 * F-02 上游通知动作接线：
 * - 订阅 window.aiNovelAPI.on('notification:action') 与 DOM 事件 pagekin:notification-action（同 deliveryId 去重）；
 * - 启动时消费桥接收件箱（__pkBridge.notifications.consumePending / __pkNotifications.consumePending）；
 * - click/open：白名单校验 route 后调用上游 navigate；无效或无 route 保持当前界面不崩；
 * - stop：若 runId 仍在本机活跃/等待运行中，调用 useWorkflowStore.cancelWorkflow(runId)；
 * - dismiss / 其他动作忽略。
 * 桌面端没有这些事件源，模块为空操作（不改变桌面行为）。
 */

export type NotificationActionOutcome = 'navigated' | 'cancelled' | 'ignored' | 'duplicate' | 'invalid'

interface PkNotificationsInbox {
  consumePending?: () => unknown
}

interface NotificationBridgeWindow {
  aiNovelAPI?: {
    on?: (channel: string, callback: (...args: unknown[]) => void) => (() => void) | void
  }
  __pkBridge?: { notifications?: PkNotificationsInbox }
  __pkNotifications?: PkNotificationsInbox
  addEventListener?: (type: string, listener: (event: Event) => void) => void
  removeEventListener?: (type: string, listener: (event: Event) => void) => void
}

const RUN_FACETS: ReadonlySet<string> = new Set<RunPaneFacet>(['output', 'tasks', 'log', 'models'])
const STAGE_IDS: ReadonlySet<string> = new Set<WorkStage>(['setup', 'architecture', 'blueprint', 'manuscript'])
const RESOURCE_PAGES: ReadonlySet<string> = new Set(['plot', 'knowledge', 'history'])
const SETTINGS_SECTIONS: ReadonlySet<string> = new Set<SettingsSection>([
  'appearance', 'llm', 'embedding', 'stage-models', 'proxy', 'prompts', 'skills', 'backup', 'about', 'storage',
])

const DELIVERED_LIMIT = 120
const deliveredIds: string[] = []
const deliveredSet = new Set<string>()
let activeCleanup: (() => void) | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function bridgeWindow(): NotificationBridgeWindow | undefined {
  if (typeof window === 'undefined') return undefined
  return window as unknown as NotificationBridgeWindow
}

function deliveryKey(action: Record<string, unknown>): string {
  const explicit = nonEmptyString(action.deliveryId)
  if (explicit) return explicit
  const key = nonEmptyString(action.notificationKey)
  const hasId = typeof action.notificationId === 'number' || (typeof action.notificationId === 'string' && action.notificationId !== '')
  if (!key && !hasId) return ''
  const kind = nonEmptyString(action.action) ?? 'click'
  const id = hasId ? String(action.notificationId) : ''
  return `${key ?? ''}:${kind}:${id}`
}

function alreadyDelivered(key: string): boolean {
  if (!key) return false
  if (deliveredSet.has(key)) return true
  deliveredSet.add(key)
  deliveredIds.push(key)
  if (deliveredIds.length > DELIVERED_LIMIT) {
    const oldest = deliveredIds.shift()
    if (oldest) deliveredSet.delete(oldest)
  }
  return false
}

function clearDelivered(): void {
  deliveredIds.length = 0
  deliveredSet.clear()
}

/** 校验通知 route 白名单并映射为上游 NavigationIntent（view 仅提示，不传给 navigate）。 */
export function notificationRouteToIntent(route: unknown): NavigationIntent | null {
  if (!isRecord(route)) return null
  if (route.kind === 'chapter') {
    const chapterNumber = route.chapterNumber
    if (typeof chapterNumber !== 'number' || !Number.isSafeInteger(chapterNumber) || chapterNumber < 1) return null
    return {
      kind: 'chapter',
      chapterNumber,
      ...(route.postProcess === true ? { postProcess: true } : {}),
    }
  }
  if (route.kind === 'run') {
    if (typeof route.facet !== 'string' || !RUN_FACETS.has(route.facet)) return null
    const runId = nonEmptyString(route.runId)
    return {
      kind: 'run',
      facet: route.facet as RunPaneFacet,
      ...(runId ? { runId } : {}),
    }
  }
  if (route.kind === 'stage') {
    if (route.stage === undefined || route.stage === null) return { kind: 'stage' }
    if (typeof route.stage === 'string' && STAGE_IDS.has(route.stage)) return { kind: 'stage', stage: route.stage as WorkStage }
    return null
  }
  if (route.kind === 'resource') {
    if (typeof route.page !== 'string' || !RESOURCE_PAGES.has(route.page)) return null
    return { kind: 'resource', page: route.page as Extract<NavigationIntent, { kind: 'resource' }>['page'] }
  }
  if (route.kind === 'settings') {
    if (typeof route.section !== 'string' || !SETTINGS_SECTIONS.has(route.section)) return null
    return {
      kind: 'settings',
      section: route.section as SettingsSection,
      ...(route.addModel === true ? { addModel: true } : {}),
    }
  }
  return null
}

function handleStop(raw: Record<string, unknown>): NotificationActionOutcome {
  const runId = nonEmptyString(raw.runId)
  if (!runId) {
    console.warn('[notification-actions] stop ignored: missing runId')
    return 'ignored'
  }
  const store = useWorkflowStore.getState()
  const run = store.activeRuns.find(candidate => candidate.id === runId)
  if (!run || isTerminalRunStatus(run.status)) {
    console.warn('[notification-actions] stop ignored: no active run for runId', runId)
    return 'ignored'
  }
  if (typeof store.cancelWorkflow !== 'function') {
    console.warn('[notification-actions] stop ignored: cancelWorkflow unavailable')
    return 'ignored'
  }
  try {
    store.cancelWorkflow(runId)
    return 'cancelled'
  } catch (error) {
    console.warn('[notification-actions] cancelWorkflow failed', error)
    return 'ignored'
  }
}

/** 处理一条通知动作（原生点击/动作按钮或桥接收件箱条目）。同 deliveryId 只执行一次。 */
export function handleNotificationAction(raw: unknown): NotificationActionOutcome {
  if (!isRecord(raw)) return 'ignored'
  const action = nonEmptyString(raw.action) ?? 'click'
  if (alreadyDelivered(deliveryKey(raw))) return 'duplicate'

  if (action === 'click' || action === 'open') {
    const intent = notificationRouteToIntent(raw.route)
    if (!intent) {
      console.warn('[notification-actions] click ignored: missing or invalid route')
      return 'invalid'
    }
    try {
      navigate(intent)
      return 'navigated'
    } catch (error) {
      console.warn('[notification-actions] navigation failed', error)
      return 'invalid'
    }
  }
  if (action === 'stop') return handleStop(raw)
  if (action === 'dismiss') return 'ignored'
  console.warn('[notification-actions] unknown action ignored:', action)
  return 'ignored'
}

function pendingList(result: unknown): unknown[] {
  if (Array.isArray(result)) return result
  if (!isRecord(result)) return []
  if (Array.isArray(result.actions)) return result.actions
  if (Array.isArray(result.pending)) return result.pending
  return []
}

function drainInbox(win: NotificationBridgeWindow, onAction: (value: unknown) => void): void {
  const sources = [win.__pkBridge?.notifications, win.__pkNotifications]
  const visited = new Set<PkNotificationsInbox>()
  for (const source of sources) {
    if (!source || visited.has(source)) continue
    visited.add(source)
    const consume = source.consumePending
    if (typeof consume !== 'function') continue
    try {
      const result: unknown = consume.call(source)
      if (isRecord(result) && typeof result.then === 'function') {
        void Promise.resolve(result).then(
          value => { for (const item of pendingList(value)) onAction(item) },
          error => console.warn('[notification-actions] consumePending failed', error),
        )
      } else {
        for (const item of pendingList(result)) onAction(item)
      }
    } catch (error) {
      console.warn('[notification-actions] consumePending threw', error)
    }
  }
}

/**
 * 初始化通知动作监听（幂等）：订阅 aiNovelAPI 事件 + DOM 自定义事件兜底，并消费冷启/迟到收件箱。
 * 返回清理函数（取消订阅、移除监听、清空去重表）；重复调用返回同一个清理函数。
 */
export function initNotificationActions(): () => void {
  if (activeCleanup) return activeCleanup
  const win = bridgeWindow()
  if (!win) return () => undefined

  const onAction = (raw: unknown) => {
    try {
      handleNotificationAction(raw)
    } catch (error) {
      console.warn('[notification-actions] failed to handle notification action', error)
    }
  }

  let unsubscribe: (() => void) | undefined
  try {
    const api = win.aiNovelAPI
    if (api && typeof api.on === 'function') {
      const off = api.on('notification:action', (payload: unknown) => onAction(payload))
      if (typeof off === 'function') unsubscribe = off
    }
  } catch (error) {
    console.warn('[notification-actions] could not subscribe notification:action', error)
  }

  const domListener = (event: Event) => {
    onAction((event as CustomEvent<unknown>).detail)
  }
  let domAttached = false
  try {
    if (typeof win.addEventListener === 'function') {
      win.addEventListener('pagekin:notification-action', domListener)
      domAttached = true
    }
  } catch (error) {
    console.warn('[notification-actions] could not attach DOM notification listener', error)
  }

  drainInbox(win, onAction)

  const cleanup = () => {
    if (activeCleanup !== cleanup) return
    activeCleanup = null
    if (unsubscribe) {
      try {
        unsubscribe()
      } catch (error) {
        console.warn('[notification-actions] unsubscribe failed', error)
      }
    }
    if (domAttached && typeof win.removeEventListener === 'function') {
      try {
        win.removeEventListener('pagekin:notification-action', domListener)
      } catch (error) {
        console.warn('[notification-actions] remove DOM listener failed', error)
      }
    }
    clearDelivered()
  }
  activeCleanup = cleanup
  return cleanup
}
