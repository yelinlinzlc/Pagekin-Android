/* eslint-disable react-refresh/only-export-components -- 测试文件里的本地辅助组件不需要 Fast Refresh */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../stage.css'
import '../../../../styles/mobile.css'
import type { ProjectData } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useThemeStore } from '../../../../stores/theme-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import { resetPromptLedger } from '../../../star-prompt/__tests__/ledger-fixture'
import StageShell from '../../StageShell'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useEditorStore, useLayoutStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore, useThemeStore, useWorkflowStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const LIGHTHOUSE = {
  id: 'lighthouse', sessionLease: 'lease-1', name: '灯塔', path: 'C:\\novels\\lighthouse',
  novelConfig: { writingLanguage: 'zh-CN' },
} as unknown as ProjectData

const STATUS_GRANTED = { sdkInt: 33, needsRuntimePermission: true, permissionGranted: true, notificationsEnabled: true }
const STATUS_NEEDS = { sdkInt: 33, needsRuntimePermission: true, permissionGranted: false, notificationsEnabled: false }

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>

function ipcReply(channel: string): unknown {
  if (channel === 'config:get') return {}
  if (channel === 'config:set') return { success: true }
  if (channel === 'update:get-state') return { status: 'disabled', currentVersion: '1.2.2', isReminderDeferred: false }
  if (channel === 'project:overview-current') return { state: 'unavailable' }
  if (channel === 'llm:list-models') return []
  if (channel === 'kb:get-vector-rebuild-status') return { embeddingConfigured: false, canRebuild: false, totalChunks: 0, vectorlessCount: 0, activeVectorDimension: 0 }
  return channel.endsWith('-list') || channel.endsWith('get-all') ? [] : undefined
}

function setPlatform(platform: object | undefined) {
  if (platform === undefined) Reflect.deleteProperty(window, '__pkPlatform')
  else Object.defineProperty(window, '__pkPlatform', { configurable: true, writable: true, value: platform })
}

function setCapacitor(capacitor: object | undefined) {
  if (capacitor === undefined) Reflect.deleteProperty(window, 'Capacitor')
  else Object.defineProperty(window, 'Capacitor', { configurable: true, writable: true, value: capacitor })
}

beforeEach(() => {
  resetPromptLedger()
  invoke = vi.fn(async (channel: string) => ipcReply(channel))
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => undefined } })
  useLocaleStore.setState({ locale: 'zh-CN' })
  useLLMStore.setState({ loaded: true, models: [], defaultModelId: null, defaultEmbeddingModelId: null, defaultRerankModelId: null })
  useEditorStore.setState({ tabs: [], activeTabId: null })
  useStageStore.setState({ sheet: null, focus: false, palette: null, work: null })
  useProjectStore.setState({ currentProject: LIGHTHOUSE, recentProjects: [], recentProjectsLoaded: true, opening: false })
  useThemeStore.setState({ theme: 'light', zoom: 1 })
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: true, settingsSection: 'appearance', addModelRequested: false, exportOpen: false })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setPlatform(undefined)
  setCapacitor(undefined)
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

async function mountShell(width: number, section: 'appearance' | 'llm' = 'appearance') {
  await page.viewport(width, width <= 420 ? 844 : 800)
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: true, settingsSection: section, addModelRequested: false, exportOpen: false })
  host = document.createElement('div')
  host.style.cssText = `width: ${width}px; height: ${width <= 420 ? 844 : 800}px; display: flex;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageShell theme="light" />))
  await vi.waitFor(() => expect(host!.querySelector('.stage-set-inner')).not.toBeNull())
}

const inner = () => host!.querySelector<HTMLElement>('.stage-set-inner')!
const notifyRow = () => host!.querySelector<HTMLElement>('.pk-notify-row')
const notifyState = () => host!.querySelector<HTMLElement>('.pk-notify-row .pk-notify-state')?.textContent
const buttonByText = (name: string, scope: ParentNode = host!) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === name)
const dialogByTitle = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(dialog => dialog.querySelector('h2')?.textContent === title)

function expectNoOverflow(el: HTMLElement | null, label: string) {
  expect(el, `${label} 存在`).not.toBeNull()
  expect(el!.scrollWidth, `${label} scrollWidth`).toBeLessThanOrEqual(el!.clientWidth + 1)
}

function expectFitsHorizontally(scope: HTMLElement, label: string) {
  const box = scope.getBoundingClientRect()
  const offenders: string[] = []
  for (const node of scope.querySelectorAll<HTMLElement>('*')) {
    const style = getComputedStyle(node)
    if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed') continue
    const rect = node.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) continue
    if (rect.right > box.right + 1 || rect.left < box.left - 1) {
      const cls = typeof node.className === 'string' ? node.className : ''
      offenders.push(`${node.tagName.toLowerCase()}.${cls.slice(0, 60)}「${(node.textContent ?? '').trim().slice(0, 16)}」[${rect.left.toFixed(1)}, ${rect.right.toFixed(1)}]`)
    }
  }
  expect(offenders, `${label} 内元素横向越界`).toEqual([])
}

function expectTouchControls(scope: HTMLElement, label: string) {
  const controls = [...scope.querySelectorAll<HTMLElement>('button, select, input:not([type="checkbox"]):not([type="radio"]), textarea')].filter(el => {
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none'
  })
  expect(controls.length, `${label} 有可操作控件`).toBeGreaterThan(0)
  const tooShort: string[] = []
  const clipped: string[] = []
  for (const control of controls) {
    const rect = control.getBoundingClientRect()
    const name = (control.getAttribute('aria-label') ?? control.textContent ?? '').trim().slice(0, 24)
    if (rect.height < 43.5) tooShort.push(`${control.tagName.toLowerCase()}「${name}」${rect.height.toFixed(1)}px`)
    if (control instanceof HTMLButtonElement && control.scrollWidth > control.clientWidth + 1) {
      clipped.push(`「${name}」${control.scrollWidth}>${control.clientWidth}`)
    }
  }
  expect(tooShort, `${label} 控件高度不足 44px`).toEqual([])
  expect(clipped, `${label} 按钮文字被截断`).toEqual([])
}

describe('G-08 系统通知权限状态行 + H-02 应用内说明（390px 移动壳）', () => {
  it('已授权：显示已开启状态与说明，不显示开启按钮、不重复后台通知开关，既有外观项保持', async () => {
    const getStatus = vi.fn(async () => STATUS_GRANTED)
    const ensure = vi.fn(async () => ({ granted: true }))
    setPlatform({ getNotificationStatus: getStatus, ensureNotificationPermission: ensure })
    await mountShell(390, 'appearance')
    await vi.waitFor(() => expect(notifyRow()).not.toBeNull())
    await vi.waitFor(() => expect(notifyState()).toBe('已开启'))
    expect(getStatus).toHaveBeenCalledTimes(1)
    expect(ensure).not.toHaveBeenCalled()
    const row = notifyRow()!
    expect(row.textContent).toContain('系统通知')
    expect(row.textContent).toContain('系统通知已开启')
    expect(buttonByText('开启通知')).toBeUndefined()
    expect(row.querySelector('.pi-switch')).toBeNull()
    // 既有外观页项不受影响：主题卡 2 张、开关仍为 2 个（定稿后下一章 / 在后台时通知我）
    expect(host!.querySelectorAll('.stage-set-theme')).toHaveLength(2)
    expect(host!.querySelectorAll('.stage-set-rows .pi-switch')).toHaveLength(2)
    expect(row.getBoundingClientRect().width).toBeGreaterThanOrEqual(inner().clientWidth - parseFloat(getComputedStyle(inner()).paddingLeft) - parseFloat(getComputedStyle(inner()).paddingRight) - 2)
    expectNoOverflow(host!.querySelector('.stage-settings'), '外观（已开启通知）')
    expectNoOverflow(host!.querySelector('.stage-set-body'), '外观（已开启通知）')
    expectNoOverflow(inner(), '外观（已开启通知）')
    expectFitsHorizontally(inner(), '外观（已开启通知）')
    expectTouchControls(inner(), '外观（已开启通知）')
  })

  it('系统总开关关闭（permissionGranted 但 notificationsEnabled=false）：按已拒绝展示去设置引导', async () => {
    const getStatus = vi.fn(async () => ({ ...STATUS_GRANTED, notificationsEnabled: false }))
    setPlatform({ getNotificationStatus: getStatus })
    await mountShell(390, 'appearance')
    await vi.waitFor(() => expect(notifyState()).toBe('已拒绝'))
    expect(notifyRow()!.textContent).toContain('系统通知权限未开启')
    expect(notifyRow()!.textContent).toContain('系统设置')
    expect(buttonByText('去开启')).toBeUndefined()
    expect(buttonByText('重新检查')).toBeTruthy()
  })

  it('未授权 → H-02 说明抽屉（暂不开启不请求）→ 允许通知（请求中禁用）→ granted 更新为已开启', async () => {
    let resolveEnsure!: (value: unknown) => void
    const getStatus = vi.fn(async () => STATUS_NEEDS)
    const ensure = vi.fn(() => new Promise<unknown>(resolve => { resolveEnsure = resolve }))
    setPlatform({ getNotificationStatus: getStatus, ensureNotificationPermission: ensure })
    await mountShell(390, 'appearance')
    await vi.waitFor(() => expect(notifyRow()).not.toBeNull())
    await vi.waitFor(() => expect(notifyState()).toBe('未授权'))
    expect(notifyRow()!.textContent).toContain('后台生成完成或失败时，书童可以发系统通知提醒你。')
    const turnOn = buttonByText('开启通知')!
    expect(turnOn).toBeTruthy()
    expect(turnOn.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)

    await act(async () => turnOn.click())
    const sheet = await vi.waitFor(() => {
      const found = dialogByTitle('在后台时通知你')
      expect(found).toBeTruthy()
      return found!
    })
    expect(sheet.classList.contains('pk-m-dialog-sheet')).toBe(true)
    expect(sheet.textContent).toContain('长任务转到后台或锁屏后，完成、失败或需要你确认时，书童会发系统通知。')
    expect(sheet.textContent).toContain('不开启也能照常写作和查看任务，只是不会收到系统提醒。')
    expect(sheet.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(843)
    expect(sheet.getBoundingClientRect().right).toBeLessThanOrEqual(390)
    for (const name of ['暂不开启', '允许通知']) {
      const button = buttonByText(name, sheet)!
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    }
    expectTouchControls(sheet, 'H-02 通知说明抽屉')

    await act(async () => buttonByText('暂不开启', sheet)!.click())
    await vi.waitFor(() => expect(dialogByTitle('在后台时通知你')).toBeUndefined())
    expect(ensure).not.toHaveBeenCalled()
    expect(notifyState()).toBe('未授权')

    await act(async () => buttonByText('开启通知')!.click())
    const second = await vi.waitFor(() => {
      const found = dialogByTitle('在后台时通知你')
      expect(found).toBeTruthy()
      return found!
    })
    await act(async () => buttonByText('允许通知', second)!.click())
    await vi.waitFor(() => expect(buttonByText('正在请求…', second)).toBeTruthy())
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(buttonByText('正在请求…', second)!.disabled).toBe(true)
    expect(buttonByText('暂不开启', second)!.disabled).toBe(true)
    await act(async () => { resolveEnsure({ granted: true, notificationsEnabled: true, sdkInt: 33, needsRuntimePermission: true }) })
    await vi.waitFor(() => expect(dialogByTitle('在后台时通知你')).toBeUndefined())
    await vi.waitFor(() => expect(notifyState()).toBe('已开启'))
    expect(notifyRow()!.textContent).toContain('系统通知已开启')
    expect(buttonByText('开启通知')).toBeUndefined()
    expectFitsHorizontally(inner(), '外观（授权后）')
    expectTouchControls(inner(), '外观（授权后）')
  })

  it('拒绝：关闭说明并显示已拒绝态与可读引导；去开启调用平台设置跳转；返回（focus）自动重检恢复已开启', async () => {
    const getStatus = vi.fn(async () => STATUS_NEEDS)
    const ensure = vi.fn(async () => ({ granted: false, notificationsEnabled: false, sdkInt: 33, needsRuntimePermission: true }))
    const openSettings = vi.fn(async () => ({ opened: true }))
    setPlatform({ getNotificationStatus: getStatus, ensureNotificationPermission: ensure, openNotificationSettings: openSettings })
    await mountShell(390, 'appearance')
    await vi.waitFor(() => expect(notifyState()).toBe('未授权'))
    await act(async () => buttonByText('开启通知')!.click())
    const sheet = await vi.waitFor(() => {
      const found = dialogByTitle('在后台时通知你')
      expect(found).toBeTruthy()
      return found!
    })
    await act(async () => buttonByText('允许通知', sheet)!.click())
    await vi.waitFor(() => expect(dialogByTitle('在后台时通知你')).toBeUndefined())
    await vi.waitFor(() => expect(notifyState()).toBe('已拒绝'))
    const row = notifyRow()!
    expect(row.textContent).toContain('系统通知未开启，后台任务完成或失败时不会弹出系统通知，但不影响写作。')
    expect(row.textContent).toContain('系统通知权限未开启')
    expect(row.textContent).toContain('后台生成完成或失败时无法提醒你')
    expect(row.textContent).toContain('系统设置')
    expect(row.textContent).toContain('重新开启')
    expect(buttonByText('允许通知')).toBeUndefined()
    expect(buttonByText('重新检查')).toBeTruthy()
    const openButton = buttonByText('去开启')!
    expect(openButton).toBeTruthy()
    expect(openButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    expectFitsHorizontally(inner(), '外观（已拒绝）')
    expectTouchControls(inner(), '外观（已拒绝）')

    await act(async () => openButton.click())
    expect(openSettings).toHaveBeenCalledTimes(1)

    // 去系统设置开启后回到应用（focus / visibilitychange）：自动重检并恢复
    getStatus.mockImplementation(async () => STATUS_GRANTED)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await vi.waitFor(() => expect(notifyState()).toBe('已开启'))
    expect(notifyRow()!.textContent).toContain('系统通知已开启')
    expect(notifyRow()!.textContent).not.toContain('系统通知权限未开启')
  })

  it('拒绝且平台无打开设置能力：只显示引导文案；请求异常显示可读错误 + 重试；打开设置异常给出错误', async () => {
    const getStatus = vi.fn(async () => STATUS_NEEDS)
    let rejectOnce = true
    const ensure = vi.fn(async () => {
      if (rejectOnce) {
        rejectOnce = false
        throw new Error('request failed')
      }
      return { granted: false, notificationsEnabled: false, sdkInt: 33, needsRuntimePermission: true }
    })
    setPlatform({ getNotificationStatus: getStatus, ensureNotificationPermission: ensure })
    await mountShell(390, 'appearance')
    await vi.waitFor(() => expect(notifyState()).toBe('未授权'))

    await act(async () => buttonByText('开启通知')!.click())
    let sheet = await vi.waitFor(() => {
      const found = dialogByTitle('在后台时通知你')
      expect(found).toBeTruthy()
      return found!
    })
    await act(async () => buttonByText('允许通知', sheet)!.click())
    await vi.waitFor(() => expect(dialogByTitle('在后台时通知你')).toBeUndefined())
    await vi.waitFor(() => expect(notifyRow()!.querySelector('[role="alert"]')?.textContent).toBe('请求通知权限失败，请稍后重试'))
    expect(notifyState()).toBe('未授权')
    const retry = buttonByText('重试', notifyRow()!)!
    expect(retry).toBeTruthy()
    expect(retry.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)

    await act(async () => retry.click())
    sheet = await vi.waitFor(() => {
      const found = dialogByTitle('在后台时通知你')
      expect(found).toBeTruthy()
      return found!
    })
    await act(async () => buttonByText('允许通知', sheet)!.click())
    await vi.waitFor(() => expect(notifyState()).toBe('已拒绝'))
    expect(notifyRow()!.textContent).toContain('后台生成完成或失败时无法提醒你')
    expect(buttonByText('去开启')).toBeUndefined()
    expect(buttonByText('重新检查')).toBeTruthy()

    // 平台提供打开设置但跳转失败
    const failingOpener = vi.fn(async () => { throw new Error('no settings activity') })
    setPlatform({ getNotificationStatus: getStatus, ensureNotificationPermission: ensure, openNotificationSettings: failingOpener })
    await act(async () => buttonByText('重新检查')!.click())
    await vi.waitFor(() => expect(notifyState()).toBe('已拒绝'))
    const openButton = buttonByText('去开启')!
    expect(openButton).toBeTruthy()
    await act(async () => openButton.click())
    await vi.waitFor(() => expect(notifyRow()!.textContent).toContain('无法打开系统设置，请手动开启'))
    expect(failingOpener).toHaveBeenCalledTimes(1)
    expectFitsHorizontally(inner(), '外观（权限错误）')
    expectTouchControls(inner(), '外观（权限错误）')
  })

  it('接口缺失不渲染通知行；Capacitor 插件回退可用；状态读取失败显示错误并重试', async () => {
    await mountShell(390, 'appearance')
    await vi.waitFor(() => expect(host!.querySelectorAll('.stage-set-theme')).toHaveLength(2))
    expect(notifyRow()).toBeNull()
    expect(host!.querySelector('.pk-notify-state')).toBeNull()
    await act(async () => root!.unmount())
    root = undefined
    host!.remove()
    host = undefined

    const pluginGetStatus = vi.fn(async () => STATUS_NEEDS)
    const pluginEnsure = vi.fn(async () => ({ granted: true, notificationsEnabled: true }))
    setPlatform(undefined)
    setCapacitor({ Plugins: { PagekinPlatform: { getNotificationStatus: pluginGetStatus, ensureNotificationPermission: pluginEnsure } } })
    await mountShell(390, 'appearance')
    await vi.waitFor(() => expect(notifyState()).toBe('未授权'))
    expect(pluginGetStatus).toHaveBeenCalled()
    await act(async () => buttonByText('开启通知')!.click())
    const sheet = await vi.waitFor(() => {
      const found = dialogByTitle('在后台时通知你')
      expect(found).toBeTruthy()
      return found!
    })
    await act(async () => buttonByText('允许通知', sheet)!.click())
    await vi.waitFor(() => expect(notifyState()).toBe('已开启'))
    expect(pluginEnsure).toHaveBeenCalledTimes(1)
    await act(async () => root!.unmount())
    root = undefined
    host!.remove()
    host = undefined

    setCapacitor(undefined)
    const getStatus = vi.fn()
      .mockRejectedValueOnce(new Error('status failed'))
      .mockImplementation(async () => STATUS_GRANTED)
    setPlatform({ getNotificationStatus: getStatus })
    await mountShell(390, 'appearance')
    await vi.waitFor(() => expect(notifyRow()!.querySelector('[role="alert"]')?.textContent).toBe('通知权限状态读取失败'))
    expect(notifyState()).toBe('未知')
    await act(async () => buttonByText('重试', notifyRow()!)!.click())
    await vi.waitFor(() => expect(notifyState()).toBe('已开启'))
    expect(notifyRow()!.querySelector('[role="alert"]')).toBeNull()
  })

  it('1280px 桌面：即使平台接口存在也不出现通知权限行（桌面零回归）', async () => {
    const getStatus = vi.fn(async () => STATUS_GRANTED)
    setPlatform({ getNotificationStatus: getStatus, ensureNotificationPermission: vi.fn(async () => ({ granted: true })) })
    await mountShell(1280, 'appearance')
    await vi.waitFor(() => expect(host!.querySelectorAll('.stage-set-theme')).toHaveLength(2))
    expect(host!.querySelector<HTMLElement>('.stage-shell')!.getAttribute('data-mobile')).toBeNull()
    expect(notifyRow()).toBeNull()
    expect(host!.querySelector('.pk-notify-state')).toBeNull()
    expect(host!.querySelectorAll('.stage-set-rows .pi-switch')).toHaveLength(2)
    expect(getStatus).not.toHaveBeenCalled()
  })
})
