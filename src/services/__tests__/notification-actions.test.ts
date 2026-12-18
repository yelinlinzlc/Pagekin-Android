import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  workflow: {
    activeRuns: [] as Array<{ id: string; status: string }>,
    cancelWorkflow: vi.fn(),
  },
}))

vi.mock('../../stores/navigation/navigation-intents', () => ({ navigate: mocks.navigate }))
vi.mock('../../stores/workflow-store', () => ({
  useWorkflowStore: { getState: () => mocks.workflow },
  isTerminalRunStatus: (status: string) => status === 'completed' || status === 'failed' || status === 'cancelled',
}))

import {
  handleNotificationAction,
  initNotificationActions,
  notificationRouteToIntent,
} from '../notification-actions'

interface FakeWindowOptions {
  pending?: unknown
  inbox?: 'bridge' | 'global' | 'both'
  consume?: () => unknown
}

function createFakeWindow(options: FakeWindowOptions = {}) {
  const apiHandlers = new Map<string, (...args: unknown[]) => void>()
  const domHandlers = new Map<string, (event: Event) => void>()
  const unsubscribe = vi.fn((channel: string) => {
    apiHandlers.delete(channel)
  })
  const consumePending = vi.fn(() => {
    if (options.consume) return options.consume()
    return options.pending
  })
  const on = vi.fn((channel: string, callback: (...args: unknown[]) => void) => {
    apiHandlers.set(channel, callback)
    return () => unsubscribe(channel)
  })
  const win: Record<string, unknown> = {
    aiNovelAPI: { on },
    addEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
      domHandlers.set(type, listener)
    }),
    removeEventListener: vi.fn((type: string) => {
      domHandlers.delete(type)
    }),
  }
  if (options.pending !== undefined || options.consume) {
    const inbox = { consumePending }
    if (options.inbox === 'global') win.__pkNotifications = inbox
    else if (options.inbox === 'both') {
      win.__pkBridge = { notifications: inbox }
      win.__pkNotifications = inbox
    } else win.__pkBridge = { notifications: inbox }
  }
  vi.stubGlobal('window', win)
  return {
    win,
    on,
    unsubscribe,
    consumePending,
    emitApi(payload: unknown) {
      apiHandlers.get('notification:action')?.(payload)
    },
    emitDom(payload: unknown) {
      domHandlers.get('pagekin:notification-action')?.({ detail: payload } as unknown as Event)
    },
  }
}

let cleanup: (() => void) | undefined

beforeEach(() => {
  mocks.navigate.mockReset()
  mocks.workflow.activeRuns = []
  mocks.workflow.cancelWorkflow.mockReset()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  cleanup?.()
  cleanup = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('notification route 白名单映射', () => {
  it('只把受支持的 NavigationIntent 字段交给 navigate（view 仅提示）', () => {
    expect(notificationRouteToIntent({ kind: 'chapter', chapterNumber: 3, view: 'review' }))
      .toEqual({ kind: 'chapter', chapterNumber: 3 })
    expect(notificationRouteToIntent({ kind: 'chapter', chapterNumber: 4, postProcess: true, view: 'finalize-gap' }))
      .toEqual({ kind: 'chapter', chapterNumber: 4, postProcess: true })
    expect(notificationRouteToIntent({ kind: 'run', facet: 'tasks', runId: 'run-1' }))
      .toEqual({ kind: 'run', facet: 'tasks', runId: 'run-1' })
    expect(notificationRouteToIntent({ kind: 'run', facet: 'output' }))
      .toEqual({ kind: 'run', facet: 'output' })
    expect(notificationRouteToIntent({ kind: 'stage', stage: 'manuscript' }))
      .toEqual({ kind: 'stage', stage: 'manuscript' })
    expect(notificationRouteToIntent({ kind: 'stage' })).toEqual({ kind: 'stage' })
    expect(notificationRouteToIntent({ kind: 'resource', page: 'knowledge' }))
      .toEqual({ kind: 'resource', page: 'knowledge' })
    expect(notificationRouteToIntent({ kind: 'settings', section: 'storage', addModel: true }))
      .toEqual({ kind: 'settings', section: 'storage', addModel: true })
  })

  it('拒绝非法 route（未知 kind/非法值/非正整数章节）', () => {
    for (const route of [
      null,
      undefined,
      'chapter',
      {},
      { kind: 'unknown' },
      { kind: 'chapter', chapterNumber: 0 },
      { kind: 'chapter', chapterNumber: 2.5 },
      { kind: 'chapter', chapterNumber: '3' },
      { kind: 'run', facet: 'bad' },
      { kind: 'stage', stage: 'bad' },
      { kind: 'resource', page: 'bad' },
      { kind: 'settings', section: '' },
      { kind: 'settings', section: 'not-a-section' },
    ]) {
      expect(notificationRouteToIntent(route), JSON.stringify(route)).toBeNull()
    }
  })
})

describe('通知动作派发', () => {
  it('click / open 按 route 调 navigate；无 route 或非法 route 不崩也不导航', () => {
    expect(handleNotificationAction({
      action: 'click',
      deliveryId: 'dispatch-click-1',
      route: { kind: 'chapter', chapterNumber: 7, view: 'merge' },
    })).toBe('navigated')
    expect(mocks.navigate).toHaveBeenLastCalledWith({ kind: 'chapter', chapterNumber: 7 })

    expect(handleNotificationAction({
      action: 'open',
      deliveryId: 'dispatch-open-1',
      route: { kind: 'run', facet: 'tasks', runId: 'run-9' },
    })).toBe('navigated')
    expect(mocks.navigate).toHaveBeenLastCalledWith({ kind: 'run', facet: 'tasks', runId: 'run-9' })

    mocks.navigate.mockReset()
    expect(handleNotificationAction({ action: 'click', deliveryId: 'dispatch-no-route', title: 'x' })).toBe('invalid')
    expect(handleNotificationAction({
      action: 'click',
      deliveryId: 'dispatch-bad-route',
      route: { kind: 'settings', section: 'bogus' },
    })).toBe('invalid')
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('stop 只在 runId 仍在本机活跃/等待运行时取消；否则忽略且不抛错', () => {
    mocks.workflow.activeRuns = [
      { id: 'run-active', status: 'running' },
      { id: 'run-paused', status: 'paused' },
      { id: 'run-done', status: 'completed' },
    ]
    expect(handleNotificationAction({ action: 'stop', deliveryId: 'stop-1', runId: 'run-active' })).toBe('cancelled')
    expect(mocks.workflow.cancelWorkflow).toHaveBeenCalledWith('run-active')
    expect(handleNotificationAction({ action: 'stop', deliveryId: 'stop-2', runId: 'run-paused' })).toBe('cancelled')
    expect(mocks.workflow.cancelWorkflow).toHaveBeenCalledWith('run-paused')
    mocks.workflow.cancelWorkflow.mockReset()

    expect(handleNotificationAction({ action: 'stop', deliveryId: 'stop-3', runId: 'run-done' })).toBe('ignored')
    expect(handleNotificationAction({ action: 'stop', deliveryId: 'stop-4', runId: 'missing' })).toBe('ignored')
    expect(handleNotificationAction({ action: 'stop', deliveryId: 'stop-5' })).toBe('ignored')
    expect(mocks.workflow.cancelWorkflow).not.toHaveBeenCalled()
  })

  it('dismiss 与未知动作忽略', () => {
    expect(handleNotificationAction({ action: 'dismiss', deliveryId: 'dismiss-1' })).toBe('ignored')
    expect(handleNotificationAction({ action: 'unknown', deliveryId: 'unknown-1' })).toBe('ignored')
    expect(mocks.navigate).not.toHaveBeenCalled()
  })
})

describe('initNotificationActions 订阅、去重与冷启收件箱', () => {
  it('订阅 aiNovelAPI 事件 + DOM 兜底兜底；同 deliveryId 只执行一次；可幂等调用并清理', () => {
    const fake = createFakeWindow()
    cleanup = initNotificationActions()
    expect(fake.on).toHaveBeenCalledWith('notification:action', expect.any(Function))
    expect(fake.win.addEventListener).toHaveBeenCalledWith('pagekin:notification-action', expect.any(Function))

    const action = { action: 'click', deliveryId: 'event-1', route: { kind: 'chapter', chapterNumber: 5 } }
    fake.emitApi(action)
    expect(mocks.navigate).toHaveBeenCalledTimes(1)
    expect(mocks.navigate).toHaveBeenLastCalledWith({ kind: 'chapter', chapterNumber: 5 })

    fake.emitDom(action)
    expect(mocks.navigate).toHaveBeenCalledTimes(1)
    expect(handleNotificationAction(action)).toBe('duplicate')

    // 幂等：运行中再次初始化返回同一个清理函数，不重复订阅
    expect(initNotificationActions()).toBe(cleanup)
    expect(fake.on).toHaveBeenCalledTimes(1)

    cleanup()
    cleanup = undefined
    expect(fake.unsubscribe).toHaveBeenCalledWith('notification:action')
    expect(fake.win.removeEventListener).toHaveBeenCalledWith('pagekin:notification-action', expect.any(Function))
    fake.emitApi({ action: 'click', deliveryId: 'event-2', route: { kind: 'stage', stage: 'blueprint' } })
    fake.emitDom({ action: 'click', deliveryId: 'event-3', route: { kind: 'stage', stage: 'blueprint' } })
    expect(mocks.navigate).toHaveBeenCalledTimes(1)
  })

  it('停止动作通过事件送达时按 runId 取消，重复 DOM 事件不重复取消', () => {
    mocks.workflow.activeRuns = [{ id: 'run-stop', status: 'waiting' }]
    const fake = createFakeWindow()
    cleanup = initNotificationActions()
    const stop = { action: 'stop', deliveryId: 'event-stop-1', runId: 'run-stop' }
    fake.emitApi(stop)
    fake.emitDom(stop)
    expect(mocks.workflow.cancelWorkflow).toHaveBeenCalledTimes(1)
    expect(mocks.workflow.cancelWorkflow).toHaveBeenCalledWith('run-stop')
  })

  it('冷启消费 __pkBridge 收件箱（数组）：逐条处理并与后续实时事件去重', () => {
    const pending = [
      { action: 'click', deliveryId: 'cold-1', route: { kind: 'chapter', chapterNumber: 8, view: 'draft' } },
      { action: 'open', deliveryId: 'cold-2', route: { kind: 'run', facet: 'output', runId: 'run-cold' } },
    ]
    const fake = createFakeWindow({ pending })
    cleanup = initNotificationActions()
    expect(fake.consumePending).toHaveBeenCalledTimes(1)
    expect(mocks.navigate.mock.calls.map(call => call[0])).toEqual([
      { kind: 'chapter', chapterNumber: 8 },
      { kind: 'run', facet: 'output', runId: 'run-cold' },
    ])
    fake.emitApi(pending[0])
    fake.emitDom(pending[1])
    expect(mocks.navigate).toHaveBeenCalledTimes(2)
  })

  it('兼容 __pkNotifications 与 {actions} 形状及异步返回；同一收件箱对象只消费一次', async () => {
    const fake = createFakeWindow({
      pending: { actions: [{ action: 'click', deliveryId: 'cold-actions-1', route: { kind: 'settings', section: 'storage' } }] },
      inbox: 'both',
    })
    cleanup = initNotificationActions()
    expect(fake.consumePending).toHaveBeenCalledTimes(1)
    expect(mocks.navigate).toHaveBeenCalledWith({ kind: 'settings', section: 'storage' })
    cleanup()
    cleanup = undefined

    mocks.navigate.mockReset()
    const asyncFake = createFakeWindow({
      inbox: 'global',
      consume: () => Promise.resolve([{ action: 'open', deliveryId: 'cold-async-1', route: { kind: 'resource', page: 'plot' } }]),
    })
    cleanup = initNotificationActions()
    await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ kind: 'resource', page: 'plot' }))
    expect(asyncFake.consumePending).toHaveBeenCalledTimes(1)
  })

  it('没有 window / 没有 aiNovelAPI / 没有收件箱时安全空操作', () => {
    vi.unstubAllGlobals()
    const noWindow = initNotificationActions()
    expect(() => noWindow()).not.toThrow()

    const win = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('window', win)
    cleanup = initNotificationActions()
    expect(win.addEventListener).toHaveBeenCalledWith('pagekin:notification-action', expect.any(Function))
    expect(() => cleanup?.()).not.toThrow()
    cleanup = undefined
  })
})
