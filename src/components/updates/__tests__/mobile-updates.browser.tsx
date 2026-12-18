import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../../../styles/mobile.css'
import type { UpdateState } from '../../../services/update-presentation'
import { useEditorStore } from '../../../stores/editor-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { UpdateNotifier } from '../UpdateNotifier'
import { LibraryUpdateCard, UpdateSettings } from '../../stage/StageUpdate'
import { actionToast } from '../../ui/ActionToast'
import { toast } from '../../ui/Toast'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useEditorStore, useWorkflowStore, useLocaleStore, useLayoutStore].map(store => snapshot(store as StoreApi<unknown>))

const RELEASE_NOTES = '· 修复章节恢复时的顺序问题\n· 改进移动端版本历史\n· 新增后续蓝图建议卡片\n· 优化更新提示\n· 更长的发布说明让折叠生效'
const AVAILABLE: UpdateState = {
  status: 'available',
  currentVersion: '1.5.6',
  availableVersion: '1.5.7-android.1',
  updateAction: 'download',
  releaseName: '书页更新',
  releaseDate: '2026-12-18T00:00:00.000Z',
  releaseNotes: RELEASE_NOTES,
  isReminderDeferred: false,
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let state: UpdateState
let emit: (next: UpdateState) => void
let deferFails: boolean
let downloadFailure: { code: string; key: string } | null
let infoSpy: ReturnType<typeof vi.spyOn>
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>

beforeEach(() => {
  state = { ...AVAILABLE }
  emit = () => {}
  deferFails = false
  downloadFailure = null
  const listeners = new Map<string, ((next: UpdateState) => void)[]>()
  emit = next => { for (const listener of listeners.get('update:state') ?? []) listener(next) }
  invoke = vi.fn(async (channel: string) => {
    if (channel === 'update:get-state') return state
    if (channel === 'update:download') {
      if (downloadFailure) {
        return { success: false, state, failure: { code: downloadFailure.code, note: { key: downloadFailure.key } }, retryable: true }
      }
      state = { ...state, status: 'downloaded', downloadProgress: undefined }
      return { success: true, state }
    }
    if (channel === 'update:quit-and-install' || channel === 'update:open-release') return { success: true, state }
    if (channel === 'update:defer-reminder') {
      if (deferFails) throw new Error("Error invoking remote method 'update:defer-reminder': Error: IPC_HANDLER_FAILED")
      state = { ...state, isReminderDeferred: true, reminderUntil: '2026-12-25T00:00:00.000Z' }
      return { success: true, state }
    }
    if (channel === 'update:check') return { success: true, checked: true, updateAvailable: true, state }
    return { success: true }
  })
  Object.assign(window, {
    aiNovelAPI: {
      invoke,
      on: vi.fn((channel: string, listener: (next: UpdateState) => void) => {
        listeners.set(channel, [...(listeners.get(channel) ?? []), listener])
        return () => { listeners.set(channel, (listeners.get(channel) ?? []).filter(item => item !== listener)) }
      }),
      once: vi.fn(),
      send: vi.fn(),
      setZoomLevel: vi.fn(),
      setZoomFactor: vi.fn(),
      getZoomLevel: vi.fn(() => 0),
    },
  })
  useLocaleStore.setState({ locale: 'zh-CN', initialized: true })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} } as never)
  useWorkflowStore.setState({ activeRuns: [] })
  useLayoutStore.setState({ settingsOpen: false, settingsSection: 'llm', sidebarView: 'project' })
  infoSpy = vi.spyOn(toast, 'info').mockImplementation(() => undefined)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

async function mountApp(node: ReactNode, mobile: boolean) {
  if (mobile) {
    await page.viewport(390, 844)
    await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([390, 844]))
  } else {
    await page.viewport(1280, 800)
    await vi.waitFor(() => expect(window.innerWidth).toBe(1280))
  }
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  if (mobile) host.setAttribute('data-mobile', 'true')
  host.style.cssText = mobile ? 'width:390px;height:844px;display:flex;flex-direction:column;overflow:hidden' : 'width:1280px;height:800px;display:flex;flex-direction:column;overflow:hidden'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
}

async function unmountApp() {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
}

const button = (name: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>('button')]
  .find(candidate => candidate.textContent?.trim() === name || candidate.getAttribute('aria-label') === name)
const clickEl = async (element: Element | null | undefined) => {
  expect(element).toBeTruthy()
  await act(async () => { (element as HTMLElement).click() })
}
const click = (name: string, scope: ParentNode = document) => clickEl(button(name, scope))
const rectOf = (element: Element | null | undefined) => {
  expect(element).toBeTruthy()
  return (element as HTMLElement).getBoundingClientRect()
}
const sheet = () => document.querySelector<HTMLElement>('.pk-mupd-sheet')
const waitSheet = async () => {
  await expect.poll(() => sheet()).not.toBeNull()
  await expect.poll(() => getComputedStyle(sheet()!).transform).toBe('none')
  return sheet()!
}
const expectTouchTargets = (container: ParentNode) => {
  const controls = [...container.querySelectorAll<HTMLElement>('button, [role="button"], summary, input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]), select, textarea')]
    .filter(element => element.getClientRects().length > 0 && !element.hasAttribute('hidden'))
  for (const element of controls) {
    const rect = element.getBoundingClientRect()
    expect(rect.height, `${element.tagName} ${element.textContent?.slice(0, 24) ?? element.getAttribute('aria-label') ?? ''}`).toBeGreaterThanOrEqual(43.5)
  }
}
const expectNoOverflow = (container: HTMLElement) => {
  expect(container.scrollWidth, container.className).toBeLessThanOrEqual(container.clientWidth + 1)
}

describe('H-03 更新提示 BottomSheet（390×844）', () => {
  it('发现新版本 BottomSheet：版本号/发布日期/说明折叠展开/稍后提醒 7 与 30 天/下载并安装→立即安装', async () => {
    const info = infoSpy
    await mountApp(<UpdateNotifier />, true)
    const panel = await waitSheet()
    expect(panel.getAttribute('role')).toBe('dialog')
    expect(panel.getAttribute('aria-modal')).toBe('true')
    const panelRect = rectOf(panel)
    expect(panelRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(panelRect.right).toBeLessThanOrEqual(390.5)
    expect(Math.abs(panelRect.bottom - 844)).toBeLessThanOrEqual(1.5)
    expect(panel.querySelector('.pk-m-sheet-title')?.textContent).toBe('发现新版本 v1.5.7-android.1')
    expect(panel.querySelector('.pk-m-sheet-sub')?.textContent).toBe('书页更新 · 12月18日 发布')
    expect(panel.textContent).toContain('更新内容')
    const notes = panel.querySelector<HTMLElement>('.pk-mupd-notes-text')!
    expect(notes.textContent).toContain('修复章节恢复时的顺序问题')
    expect(notes.hasAttribute('data-expanded')).toBe(false)
    const toggle = panel.querySelector<HTMLButtonElement>('.pk-mupd-notes-toggle')!
    expect(toggle.textContent).toBe('展开全部')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await clickEl(toggle)
    expect(notes.hasAttribute('data-expanded')).toBe(true)
    expect(button('收起', panel)).toBeTruthy()
    await click('收起', panel)
    expect(notes.hasAttribute('data-expanded')).toBe(false)
    expectTouchTargets(panel)
    expectNoOverflow(panel)

    // 稍后提醒展开 7/30 选项，不嵌套弹窗；选 7 天后提醒写入 IPC、关闭并轻提示
    await click('稍后提醒', panel)
    const deferGroup = panel.querySelector<HTMLElement>('.pk-mupd-defer-menu')!
    expect(deferGroup.getAttribute('role')).toBe('group')
    expect(button('7 天后提醒', deferGroup)).toBeTruthy()
    expect(button('30 天后提醒', deferGroup)).toBeTruthy()
    await click('7 天后提醒', panel)
    await expect.poll(() => sheet()).toBeNull()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'update:defer-reminder')).toEqual([['update:defer-reminder', 7]])
    expect(info).toHaveBeenCalledWith('将在 7 天后提醒你')

    // 延后解除后同一版本可再次提示；选 30 天后提醒
    await act(async () => { state = { ...state, isReminderDeferred: false }; emit(state) })
    const again = await waitSheet()
    await click('稍后提醒', again)
    await click('30 天后提醒', again)
    await expect.poll(() => sheet()).toBeNull()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'update:defer-reminder')).toEqual([['update:defer-reminder', 7], ['update:defer-reminder', 30]])
    expect(info).toHaveBeenCalledWith('将在 30 天后提醒你')

    // 延后解除后：下载并安装 → update:download → 已下载待安装变「立即安装」→ update:quit-and-install
    await act(async () => { state = { ...state, isReminderDeferred: false }; emit(state) })
    const third = await waitSheet()
    expect(button('下载并安装', third)).toBeTruthy()
    expect(rectOf(button('下载并安装', third)).height).toBeGreaterThanOrEqual(47.5)
    await click('下载并安装', third)
    await expect.poll(() => button('立即安装', sheet()!)).toBeTruthy()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'update:download')).toHaveLength(1)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'update:quit-and-install')).toHaveLength(0)
    expect(sheet()!.textContent).toContain('已下载完成')
    await click('立即安装', sheet()!)
    await expect.poll(() => invoke.mock.calls.filter(([channel]) => channel === 'update:quit-and-install')).toHaveLength(1)
  })

  it('前置保护：有活跃任务时不主动弹；已打开后点下载被拦截并显示 N 个任务；未保存修改拦截（返回保存不写 IPC，放弃后才继续）', async () => {
    useWorkflowStore.setState({ activeRuns: [{ id: 'r1', status: 'running' }, { id: 'r2', status: 'waiting' }] as never })
    await mountApp(<UpdateNotifier />, true)
    await expect.poll(() => invoke.mock.calls.filter(([channel]) => channel === 'update:get-state')).toHaveLength(1)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    expect(sheet()).toBeNull()

    // 任务结束后才开始主动提示
    await act(async () => useWorkflowStore.setState({ activeRuns: [] }))
    const panel = await waitSheet()
    // 打开后开始一个任务：点下载被拦截，不调 update:download
    await act(async () => useWorkflowStore.setState({ activeRuns: [{ id: 'r3', status: 'running' }] as never }))
    await click('下载并安装', panel)
    const workflowBlock = panel.querySelector<HTMLElement>('.pk-mupd-block')!
    expect(workflowBlock.querySelector('[role="alert"]')?.textContent).toBe('创作任务尚未结束，暂不能更新')
    expect(workflowBlock.textContent).toContain('创作任务尚未结束，暂不能更新')
    expect(workflowBlock.textContent).toContain('还有 1 个创作任务没结束，结果可能还没写完整。请先完成或取消它们，再更新。')
    expect(invoke.mock.calls.filter(([channel]) => channel === 'update:download')).toHaveLength(0)
    const backToTasks = button('知道了，返回处理任务', panel)!
    expect(rectOf(backToTasks).height).toBeGreaterThanOrEqual(47.5)
    await clickEl(backToTasks)
    await expect.poll(() => sheet()).toBeNull()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'update:download')).toHaveLength(0)

    // 新版本提示 + 有未保存修改：拦截并提示「返回保存」
    await act(async () => {
      useWorkflowStore.setState({ activeRuns: [] })
      useEditorStore.setState({ tabs: [{ id: 'tab-1', name: '设定', type: 'config', projectKey: 'p', dirty: true }] } as never)
      state = { ...state, availableVersion: '1.5.8-android.1' }
      emit(state)
    })
    const dirtyPanel = await waitSheet()
    await click('下载并安装', dirtyPanel)
    const unsavedBlock = dirtyPanel.querySelector<HTMLElement>('.pk-mupd-block')!
    expect(unsavedBlock.textContent).toContain('请先处理未保存的修改')
    expect(unsavedBlock.textContent).toContain('当前有 1 项未保存的修改。')
    expect(unsavedBlock.textContent).toContain('放弃的修改无法恢复。想保留就选「返回保存」。')
    expect(button('返回保存', dirtyPanel)).toBeTruthy()
    expect(button('放弃修改并继续下载', dirtyPanel)).toBeTruthy()
    expectTouchTargets(dirtyPanel)
    await click('返回保存', dirtyPanel)
    await expect.poll(() => sheet()).toBeNull()
    expect(useEditorStore.getState().tabs.some(tab => tab.dirty)).toBe(true)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'update:download')).toHaveLength(0)

    // 再次提示并选择放弃：清掉未保存修改后才调 update:download
    await act(async () => {
      state = { ...state, availableVersion: '1.5.9-android.1' }
      emit(state)
    })
    const discardPanel = await waitSheet()
    await click('下载并安装', discardPanel)
    await click('放弃修改并继续下载', discardPanel)
    await expect.poll(() => invoke.mock.calls.filter(([channel]) => channel === 'update:download')).toHaveLength(1)
    expect(useEditorStore.getState().tabs.some(tab => tab.dirty)).toBe(false)
  })

  it('失败与空说明：下载失败在浮层内显示人话原因 + 重试；稍后提醒失败保留并给固定说明；空说明回退发布页文案；查看更新内容去 G-05', async () => {
    state = { ...AVAILABLE, releaseNotes: undefined, availableVersion: '1.5.10-android.1' }
    downloadFailure = { code: 'DOWNLOAD_FAILED', key: 'error.updateNetwork' }
    await mountApp(<UpdateNotifier />, true)
    let panel = await waitSheet()
    expect(panel.querySelector('.pk-mupd-notes-empty')?.textContent).toBe('查看发布页了解更新内容')
    expect(panel.querySelector('.pk-mupd-notes-text')).toBeNull()
    await click('下载并安装', panel)
    await expect.poll(() => panel.querySelector('.pk-mupd-error')).not.toBeNull()
    const error = panel.querySelector<HTMLElement>('.pk-mupd-error')!
    expect(error.getAttribute('role')).toBe('alert')
    expect(error.textContent).toContain('无法连接更新服务。请检查网络连接后重试。')
    const retry = button('重试下载', error)!
    expect(rectOf(retry).height).toBeGreaterThanOrEqual(43.5)
    await clickEl(retry)
    await expect.poll(() => invoke.mock.calls.filter(([channel]) => channel === 'update:download')).toHaveLength(2)
    expect(sheet()).not.toBeNull()

    // 稍后提醒失败：不关闭，给固定说明（无重试）
    deferFails = true
    await click('稍后提醒', panel)
    await click('7 天后提醒', panel)
    await expect.poll(() => panel.querySelector('.pk-mupd-error')?.textContent).toContain('当前没有可延后的更新提醒。')
    expect(sheet()).not.toBeNull()
    expect(panel.querySelector('.pk-mupd-error button')).toBeNull()

    // 查看更新内容 → 关闭并进入 G-05 关于与更新
    await click('查看更新内容', panel)
    await expect.poll(() => sheet()).toBeNull()
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: 'about' })

    // 关闭后同版本不再主动弹；更高版本再弹
    await unmountApp()
    useLayoutStore.setState({ settingsOpen: false, settingsSection: 'llm' })
    deferFails = false
    downloadFailure = null
    state = { ...AVAILABLE, availableVersion: '1.5.11-android.1' }
    await mountApp(<UpdateNotifier />, true)
    panel = await waitSheet()
    expect(panel.querySelector('.pk-m-sheet-title')?.textContent).toBe('发现新版本 v1.5.11-android.1')
    await clickEl(panel.querySelector('.pk-m-sheet-close'))
    await expect.poll(() => sheet()).toBeNull()
    await act(async () => { emit(state) })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)) })
    expect(sheet()).toBeNull()
    await act(async () => {
      state = { ...AVAILABLE, availableVersion: '1.6.0-android.1' }
      emit(state)
    })
    const next = await waitSheet()
    expect(next.querySelector('.pk-m-sheet-title')?.textContent).toBe('发现新版本 v1.6.0-android.1')
  })

  it('下载中进度与已下载安装引导：进度条/说明/无下载按钮；全部控件 ≥44 且不溢出', async () => {
    state = {
      ...AVAILABLE,
      status: 'downloading',
      availableVersion: '2.0.0-android.1',
      releaseNotes: '很长的说明内容。'.repeat(24),
      downloadProgress: { percent: 42, transferred: 42, total: 100, bytesPerSecond: 10 },
    }
    await mountApp(<UpdateNotifier />, true)
    const panel = await waitSheet()
    const progress = panel.querySelector<HTMLElement>('[role="progressbar"]')!
    expect(progress.getAttribute('aria-valuenow')).toBe('42')
    expect(progress.textContent).toContain('42%')
    expect(panel.textContent).toContain('v2.0.0-android.1 正在后台下载，您可以继续创作。')
    expect(button('下载并安装', panel)).toBeUndefined()
    expect(button('立即安装', panel)).toBeUndefined()
    expect(button('稍后提醒', panel)).toBeTruthy()
    expectTouchTargets(panel)
    expectNoOverflow(panel)
    expect(panel.scrollWidth).toBeLessThanOrEqual(390)

    await act(async () => {
      state = { ...state, status: 'downloaded', downloadProgress: undefined }
      emit(state)
    })
    await expect.poll(() => button('立即安装', panel)).toBeTruthy()
    expect(panel.textContent).toContain('已下载完成')
    await click('立即安装', panel)
    await expect.poll(() => invoke.mock.calls.filter(([channel]) => channel === 'update:quit-and-install')).toHaveLength(1)
  })

  it('390px G-05 设置/书房更新卡：禁用时给商店（Google Play）托管引导，不出现 Windows/macOS 文案；卡片按钮 ≥44 不溢出', async () => {
    state = { status: 'disabled', currentVersion: '1.5.6', isReminderDeferred: false }
    await mountApp(<UpdateSettings />, true)
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-row-desc')?.textContent).toContain('Google Play'))
    const desc = host!.querySelector('.stage-set-row-desc')!.textContent!
    expect(desc).toContain('应用商店')
    expect(desc).toContain('直装版')
    expect(desc).not.toContain('Windows')
    expect(desc).not.toContain('macOS')
    expect(button('检查更新')!.disabled).toBe(true)
    expectNoOverflow(host!)

    await unmountApp()
    state = { ...AVAILABLE, availableVersion: '5.1.0-android.1' }
    await mountApp(<LibraryUpdateCard />, true)
    await vi.waitFor(() => expect(host!.querySelector('.stage-update')).not.toBeNull())
    const card = host!.querySelector<HTMLElement>('.stage-update')!
    expect(button('下载更新', card)).toBeTruthy()
    expect(button('7 天后提醒', card)).toBeTruthy()
    expect(button('30 天后提醒', card)).toBeTruthy()
    for (const node of card.querySelectorAll<HTMLButtonElement>('button')) {
      expect(rectOf(node).height).toBeGreaterThanOrEqual(43.5)
    }
    expectNoOverflow(host!)
    await click('7 天后提醒', card)
    await expect.poll(() => invoke.mock.calls.filter(([channel]) => channel === 'update:defer-reminder')).toEqual([['update:defer-reminder', 7]])
    expect(host!.querySelector('.stage-update')).toBeNull()
  })

  it('1280px 桌面零回归：UpdateNotifier 仍走 actionToast、无移动 BottomSheet；UpdateSettings 保持原说明', async () => {
    const show = vi.spyOn(actionToast, 'show').mockReturnValue(vi.fn())
    state = { ...AVAILABLE, availableVersion: '9.2.0' }
    await mountApp(<UpdateNotifier />, false)
    await vi.waitFor(() => expect(show).toHaveBeenCalledOnce())
    expect(show).toHaveBeenCalledWith(expect.objectContaining({
      message: '发现新版本 v9.2.0',
      actions: [expect.objectContaining({ label: '查看更新' })],
    }))
    expect(host!.hasAttribute('data-mobile')).toBe(false)
    expect(document.querySelector('.pk-mupd-host')).toBeNull()
    expect(document.querySelector('.pk-m-sheet')).toBeNull()

    await unmountApp()
    state = { status: 'disabled', currentVersion: '1.5.6', isReminderDeferred: false }
    await mountApp(<UpdateSettings />, false)
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-row-desc')?.textContent).toBe('更新检查只在已安装的 Windows 或 macOS 应用中可用。'))
    expect(host!.querySelector('.pk-mupd-host')).toBeNull()
  })
})
