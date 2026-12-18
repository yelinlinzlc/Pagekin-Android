import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../../../styles/mobile.css'
import RendererStartup from '../RendererStartup'
import { useLocaleStore } from '../../../stores/locale-store'
import { useAppearanceStore, type AppearanceBootstrapDependencies } from '../../../stores/appearance-bootstrap'
import { APPEARANCE_STORAGE_KEY } from '../../../shared/appearance-profile'
import { useLayoutStore } from '../../../stores/layout-store'
import { useWorkflowStore } from '../../../stores/workflow-store'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOTICE_KEY = 'ai-novel-writer-dismissed-migration-generation'
const originalLocale = useLocaleStore.getState()

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restoreLayout = snapshot(useLayoutStore)
const restoreWorkflow = snapshot(useWorkflowStore)

function dependencies(overrides: Partial<AppearanceBootstrapDependencies> = {}): AppearanceBootstrapDependencies {
  return {
    waitForMainReady: async () => ({ state: 'ready', globalGeneration: '启动世代' }),
    acknowledgeReadback: async () => true,
    ...overrides,
  }
}

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(async () => {
  localStorage.removeItem(APPEARANCE_STORAGE_KEY)
  localStorage.removeItem(NOTICE_KEY)
  useAppearanceStore.setState(useAppearanceStore.getInitialState(), true)
  useLocaleStore.setState(originalLocale)
  useLayoutStore.setState({ settingsOpen: false, settingsSection: 'llm', sidebarView: 'project' })
  useWorkflowStore.setState({ activeRuns: [] })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  delete window.aiNovelAPI
  localStorage.removeItem(APPEARANCE_STORAGE_KEY)
  localStorage.removeItem(NOTICE_KEY)
  useAppearanceStore.setState(useAppearanceStore.getInitialState(), true)
  useLocaleStore.setState(originalLocale)
  restoreLayout()
  restoreWorkflow()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

async function mountStartup(node: ReactNode, mobile: boolean) {
  if (mobile) {
    await page.viewport(390, 844)
    await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([390, 844]))
  } else {
    await page.viewport(1280, 800)
    await vi.waitFor(() => expect(window.innerWidth).toBe(1280))
  }
  host = document.createElement('div')
  host.style.cssText = mobile ? 'width:390px;height:844px' : 'width:1280px;height:800px'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
}

async function unmountStartup() {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
}

const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
  .find(candidate => candidate.textContent?.trim() === name)
const rectOf = (element: Element | null | undefined) => {
  expect(element).toBeTruthy()
  return (element as HTMLElement).getBoundingClientRect()
}
const stepOf = (label: string) => [...document.querySelectorAll<HTMLElement>('.pk-ms-step')]
  .find(step => step.querySelector('.pk-ms-step-label')?.textContent === label)

describe('A-01 启动 / 恢复页移动化（390×844）', () => {
  it('三步过程清单/慢启动出口/进入书房/未完成写作提示：宿主就绪前不可进入，就绪后按钮可用并进入书房', async () => {
    let releaseMain!: () => void
    const mainGate = new Promise<void>(resolve => { releaseMain = resolve })
    let releaseWorkspace!: () => void
    const workspaceGate = new Promise<void>(resolve => { releaseWorkspace = resolve })
    const invoke = vi.fn(async (channel: string) => channel === 'project:recent-list' ? [{ name: '雨夜列车', path: 'C:/novels/night-train' }] : { success: true })
    Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => {}, once: () => {}, send: () => {}, setZoomFactor: () => {}, setZoomLevel: () => {} } })
    useWorkflowStore.setState({ activeRuns: [{ id: 'run-1', status: 'running', projectPath: 'C:/novels/night-train', title: '写第 3 章' }] as never })
    const load = vi.fn(async () => { await workspaceGate; return { default: () => <p>合成书房</p> } })
    const dep = dependencies({ waitForMainReady: async () => { await mainGate; return { state: 'ready', globalGeneration: '启动世代' } } })
    await mountStartup(<RendererStartup dependencies={dep} loadWorkspace={load} slowStartMs={30} />, true)

    const main = host!.querySelector<HTMLElement>('main')!
    expect(main.classList.contains('paper-ink')).toBe(true)
    expect(main.classList.contains('pk-ms')).toBe(true)
    expect(main.getAttribute('data-mobile')).toBe('true')
    expect(host!.textContent).toContain('书童 Pagekin')
    expect(host!.textContent).toContain('准备写作环境')
    expect(host!.querySelector('h1')?.textContent).toBe('正在检查现有配置')
    expect(host!.querySelectorAll('.pk-ms-step')).toHaveLength(3)
    expect(host!.querySelector('.pk-ms-step[data-state="active"] .pk-ms-step-label')?.textContent).toBe('启动写作环境')
    expect(stepOf('检查上次作品')?.getAttribute('data-state')).toBe('pending')
    expect(stepOf('恢复上次页面')?.getAttribute('data-state')).toBe('pending')
    expect(main.textContent).toContain('正在校验作品数据，请不要关闭书童…')
    expect(main.textContent).toContain('有 1 个未完成的写作，可在运行中心查看')
    expect(main.textContent).toContain('作品与密钥只保存在这台设备上')
    expect(load).not.toHaveBeenCalled()
    expect(button('进入书房')).toBeUndefined()
    expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth + 1)

    // >10s（测试用 30ms）慢启动出口：宿主未就绪时按钮禁用并说明
    await vi.waitFor(() => expect(host!.textContent).toContain('仍在准备，可以进入书房等待'))
    const slowArea = host!.querySelector<HTMLElement>('.pk-ms-slow')!
    expect(slowArea.textContent).toContain('宿主就绪后才可进入书房。')
    const enter = button('进入书房')!
    expect(enter.disabled).toBe(true)
    expect(rectOf(enter).height).toBeGreaterThanOrEqual(47.5)

    // 宿主就绪并完成外观确认后：步骤 1 完成、步骤 2 显示真实最近作品并完成、步骤 3 进行中；进入书房可用
    await act(async () => { releaseMain(); await mainGate })
    await vi.waitFor(() => expect(stepOf('启动写作环境')?.getAttribute('data-state')).toBe('done'))
    await vi.waitFor(() => expect(stepOf('检查上次作品《雨夜列车》')?.getAttribute('data-state')).toBe('done'))
    expect(stepOf('恢复上次页面')?.getAttribute('data-state')).toBe('active')
    expect(invoke).toHaveBeenCalledWith('project:recent-list')
    expect(button('进入书房')!.disabled).toBe(false)
    expect(host!.textContent).not.toContain('宿主就绪后才可进入书房。')

    await act(async () => button('进入书房')!.click())
    expect(load).toHaveBeenCalledTimes(2)
    await act(async () => { releaseWorkspace(); await workspaceGate })
    await vi.waitFor(() => expect(host!.textContent).toContain('合成书房'))
    expect(host!.querySelector('.pk-ms')).toBeNull()
  })

  it('受阻错误态：原因一句话、重新检查/重置按钮 ≥44、详情折叠初始不含错误码且展开只见脱敏错误码；重试成功进入工作台', async () => {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, '{损坏的偏好')
    const load = vi.fn(async () => ({ default: () => <p>恢复后的书房</p> }))
    const dep = dependencies()
    await mountStartup(<RendererStartup dependencies={dep} loadWorkspace={load} />, true)
    await vi.waitFor(() => expect(host!.querySelector('main [role="alert"]')).not.toBeNull())
    const main = host!.querySelector<HTMLElement>('main')!
    expect(main.querySelector('h1')?.textContent).toBe('启动尚未完成')
    expect(main.querySelector('[role="alert"]')?.textContent).toContain('外观偏好尚未安全加载')
    expect(main.textContent).toContain('若全局配置存在冲突，请处理后重新启动应用。此页面不会用默认值覆盖现有配置。')
    expect(stepOf('启动写作环境')?.getAttribute('data-state')).toBe('done')
    expect(stepOf('恢复上次页面')?.getAttribute('data-state')).toBe('failed')
    expect(host!.textContent).not.toContain('错误码：')
    const retry = button('重新检查')!
    const reset = button('重置外观偏好为默认（不影响其它配置）')!
    const details = button('查看详情')!
    expect(rectOf(retry).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(reset).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(details).height).toBeGreaterThanOrEqual(43.5)
    expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth + 1)

    await act(async () => details.click())
    const region = host!.querySelector<HTMLElement>('.pk-ms-details-body')!
    expect(region).toBeTruthy()
    expect(region.getAttribute('role')).toBe('region')
    expect(region.textContent).toContain('错误码：')
    expect(region.textContent).toContain('这里只显示脱敏错误码，不含密钥或正文。')
    expect(region.querySelector('code')?.textContent?.length).toBeGreaterThan(0)
    await act(async () => button('收起详情')!.click())
    expect(host!.querySelector('.pk-ms-details-body')).toBeNull()

    localStorage.removeItem(APPEARANCE_STORAGE_KEY)
    await act(async () => retry.click())
    await vi.waitFor(() => expect(host!.textContent).toContain('恢复后的书房'))
    expect(load).toHaveBeenCalledOnce()
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).not.toBeNull()
  })

  it('主进程受阻（磁盘不足）：整页错误原因/步骤失败态/脱敏错误码折叠，初始不把错误码暴露给读屏', async () => {
    const load = vi.fn(async () => ({ default: () => <p>不应加载</p> }))
    const dep = dependencies({ waitForMainReady: async () => ({ state: 'blocked', code: 'GLOBAL_DISK_FULL' }) })
    await mountStartup(<RendererStartup dependencies={dep} loadWorkspace={load} />, true)
    await vi.waitFor(() => expect(host!.querySelector('main [role="alert"]')).not.toBeNull())
    expect(host!.querySelector('main [role="alert"]')?.textContent).toContain('磁盘空间不足')
    expect(host!.textContent).not.toContain('GLOBAL_DISK_FULL')
    expect(stepOf('启动写作环境')?.getAttribute('data-state')).toBe('failed')
    expect(stepOf('检查上次作品')?.getAttribute('data-state')).toBe('pending')
    expect(stepOf('恢复上次页面')?.getAttribute('data-state')).toBe('pending')
    expect(load).not.toHaveBeenCalled()
    await act(async () => button('查看详情')!.click())
    expect(host!.querySelector('.pk-ms-details-body code')?.textContent).toBe('GLOBAL_DISK_FULL')
  })

  it('版本门面板：更高版本作品用专门面板，不显示普通错误条；检查更新进 G-05 关于页，进入书房回书房', async () => {
    const gateDeps = () => dependencies({
      waitForMainReady: async () => ({ state: 'ready', globalGeneration: '启动世代', versionGate: { projectName: '未来之书' } }),
    })
    await mountStartup(<RendererStartup dependencies={gateDeps()} loadWorkspace={async () => ({ default: () => <p>合成工作区</p> })} />, true)
    await vi.waitFor(() => expect(host!.textContent).toContain('这部作品由更高版本的书童创建。请先升级应用，数据不会被改动。'))
    const gate = host!.querySelector<HTMLElement>('.pk-ms-gate-card')!
    expect(gate.getAttribute('role')).toBe('dialog')
    expect(gate.textContent).toContain('作品：《未来之书》')
    expect(gate.querySelector('[role="alert"]')).toBeNull()
    expect(host!.querySelector('.pk-ms-steps')).toBeNull()
    expect(host!.textContent).not.toContain('合成工作区')
    const checkUpdate = button('检查更新')!
    const enterLibrary = button('进入书房')!
    expect(rectOf(checkUpdate).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(enterLibrary).height).toBeGreaterThanOrEqual(47.5)
    await act(async () => checkUpdate.click())
    await vi.waitFor(() => expect(host!.textContent).toContain('合成工作区'))
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: true, settingsSection: 'about', sidebarView: 'home' })

    await unmountStartup()
    useAppearanceStore.setState(useAppearanceStore.getInitialState(), true)
    useLocaleStore.setState(originalLocale)
    localStorage.removeItem(APPEARANCE_STORAGE_KEY)
    useLayoutStore.setState({ settingsOpen: false, settingsSection: 'llm', sidebarView: 'project' })
    await mountStartup(<RendererStartup dependencies={gateDeps()} loadWorkspace={async () => ({ default: () => <p>合成工作区</p> })} />, true)
    await vi.waitFor(() => expect(host!.textContent).toContain('这部作品由更高版本的书童创建。'))
    await act(async () => button('进入书房')!.click())
    await vi.waitFor(() => expect(host!.textContent).toContain('合成工作区'))
    expect(useLayoutStore.getState()).toMatchObject({ settingsOpen: false, sidebarView: 'home' })
  })

  it('文件助手缺失移动页：原因/解决办法（打不开有提示）/先进书房；不显示桌面「关闭应用」', async () => {
    const invoke = vi.fn(async (channel: string) => channel === 'startup:open-file-helper-guide' ? false : { success: true })
    Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => {}, once: () => {}, send: () => {}, setZoomFactor: () => {}, setZoomLevel: () => {} } })
    const dep = dependencies({ waitForMainReady: async () => ({ state: 'ready', globalGeneration: '启动世代', missingFileHelper: 'win32' }) })
    await mountStartup(<RendererStartup dependencies={dep} loadWorkspace={async () => ({ default: () => <p>合成工作区</p> })} />, true)
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')).not.toBeNull())
    expect(host!.querySelector('[role="alert"]')?.textContent).toBe('文件助手可能被杀毒软件隔离了。请恢复并信任它，或重装书童。')
    expect(host!.textContent).toContain('作品还在，手写的照常保存。AI 写作、导入、导出暂时用不了。')
    expect(host!.textContent).toContain('书童少了一个文件')
    expect(button('关闭应用')).toBeUndefined()
    const fix = button('查看解决办法')!
    const enter = button('先进书房')!
    expect(rectOf(fix).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(enter).height).toBeGreaterThanOrEqual(47.5)
    await act(async () => fix.click())
    expect(invoke).toHaveBeenCalledWith('startup:open-file-helper-guide', 'zh-CN')
    await vi.waitFor(() => expect(host!.querySelector('[role="status"]')?.textContent).toContain('没能打开浏览器，请再试一次。'))
    await act(async () => enter.click())
    await vi.waitFor(() => expect(host!.textContent).toContain('合成工作区'))
  })

  it('1280px 桌面零回归：原启动页/受阻页/文件助手 DOM 与按钮保留，无移动节点与 data-mobile', async () => {
    let releaseMain!: () => void
    const mainGate = new Promise<void>(resolve => { releaseMain = resolve })
    const dep = dependencies({ waitForMainReady: async () => { await mainGate; return { state: 'ready', globalGeneration: '启动世代' } } })
    await mountStartup(<RendererStartup dependencies={dep} loadWorkspace={async () => ({ default: () => <p>桌面工作台</p> })} />, false)
    const pendingMain = host!.querySelector<HTMLElement>('main')!
    expect(pendingMain.className).toContain('flex h-screen')
    expect(pendingMain.hasAttribute('data-mobile')).toBe(false)
    expect(pendingMain.classList.contains('pk-ms')).toBe(false)
    expect(host!.querySelector('.pk-ms-steps')).toBeNull()
    expect(pendingMain.querySelector('h1')?.textContent).toBe('正在检查现有配置')
    await act(async () => { releaseMain(); await mainGate })
    await vi.waitFor(() => expect(host!.textContent).toContain('桌面工作台'))
    await unmountStartup()

    useAppearanceStore.setState(useAppearanceStore.getInitialState(), true)
    useLocaleStore.setState(originalLocale)
    localStorage.setItem(APPEARANCE_STORAGE_KEY, '{损坏的偏好')
    await mountStartup(<RendererStartup dependencies={dependencies()} loadWorkspace={async () => ({ default: () => <p>桌面工作台</p> })} />, false)
    await vi.waitFor(() => expect(host!.textContent).toContain('启动尚未完成'))
    const blockedMain = host!.querySelector<HTMLElement>('main')!
    expect(blockedMain.className).toContain('flex h-screen')
    expect(blockedMain.hasAttribute('data-mobile')).toBe(false)
    expect(blockedMain.classList.contains('pk-ms')).toBe(false)
    expect(host!.querySelector('.pk-ms-details-toggle')).toBeNull()
    expect(button('重新检查')).toBeTruthy()
    expect(button('重置外观偏好为默认（不影响其它配置）')).toBeTruthy()
    expect(button('关闭应用')).toBeTruthy()
    expect(button('查看详情')).toBeUndefined()
    await unmountStartup()

    useAppearanceStore.setState(useAppearanceStore.getInitialState(), true)
    localStorage.removeItem(APPEARANCE_STORAGE_KEY)
    const helperDep = dependencies({ waitForMainReady: async () => ({ state: 'ready', globalGeneration: '启动世代', missingFileHelper: 'darwin' }) })
    await mountStartup(<RendererStartup dependencies={helperDep} loadWorkspace={async () => ({ default: () => <p>桌面工作台</p> })} />, false)
    await vi.waitFor(() => expect(host!.querySelector('[role="alert"]')).not.toBeNull())
    const helperMain = host!.querySelector<HTMLElement>('main')!
    expect(helperMain.className).toContain('flex h-screen')
    expect(helperMain.hasAttribute('data-mobile')).toBe(false)
    expect(button('查看解决办法')).toBeTruthy()
    expect(button('先进书房')).toBeTruthy()
    expect(button('关闭应用')).toBeTruthy()
  })
})
