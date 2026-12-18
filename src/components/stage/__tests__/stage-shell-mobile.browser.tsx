import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../stage.css'
import '../../../styles/mobile.css'
import type { TrashedChapter } from '../../../shared/chapter-deletion'
import type { ProjectData } from '../../../shared/ipc-channels'
import { useEditorStore } from '../../../stores/editor-store'
import { useLayoutStore } from '../../../stores/layout-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import StageShell from '../StageShell'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useEditorStore, useLayoutStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const UPDATE = { status: 'available', currentVersion: '1.2.2', availableVersion: '1.2.3', updateAction: 'download', isReminderDeferred: false }
const TRASHED: TrashedChapter = {
  deletionId: 'del-3', draftId: 30, chapterNumber: 3, chapterTitle: '雾钟', deletedAt: '2026-11-05T06:00:00.000Z',
  wordCount: 3120, versionCount: 2, cleanup: 'completed', restoreMode: 'into-gap',
}
const LIGHTHOUSE = {
  id: 'lighthouse', sessionLease: 'lighthouse-lease', name: '灯塔', path: 'C:\\novels\\lighthouse', novelConfig: {},
} as unknown as ProjectData

const RESOURCE_KEYS = ['characters', 'plot', 'knowledge', 'history', 'trash', 'export-backup', 'skills', 'stats']

let root: Root | undefined
let host: HTMLDivElement | undefined

function mountShell(width: number) {
  host = document.createElement('div')
  host.style.cssText = `width: ${width}px; height: 760px; display: flex;`
  document.body.append(host)
  root = createRoot(host)
  return act(async () => root!.render(<StageShell theme="light" />))
}

beforeEach(async () => {
  const invoke = vi.fn(async (channel: string) => {
    if (channel === 'update:get-state') return UPDATE
    if (channel === 'chapter:trash-list') return { success: true, entries: [TRASHED], damaged: [] }
    if (channel === 'project:overview-current') return { state: 'unavailable' }
    if (channel === 'writing-stats:read') return { today: '2026-12-10', recent: [] }
    if (channel === 'config:get') return {}
    return channel.endsWith('-list') || channel.endsWith('get-all') ? [] : undefined
  })
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => undefined } })
  useLocaleStore.setState({ locale: 'zh-CN' })
  useLLMStore.setState({ loaded: true, models: [], defaultModelId: null })
  useEditorStore.setState({ tabs: [], activeTabId: null })
  useStageStore.setState({ sheet: null, focus: false, palette: null, work: null })
  useProjectStore.setState({ currentProject: null, recentProjects: [], recentProjectsLoaded: true })
  useLayoutStore.setState({ sidebarView: 'home', settingsOpen: false })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  Reflect.deleteProperty(window, 'aiNovelAPI')
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

describe('StageShell 移动壳接入（≤820px）', () => {
  it('书房根页：隐藏桌面顶栏/流程脊，显示移动顶栏与 3 项底部导航；点设置/书房走现有 store 与 navigate', async () => {
    await page.viewport(390, 844)
    await mountShell(390)
    await vi.waitFor(() => expect(host!.querySelector('.pk-m-bottomnav')).not.toBeNull())

    expect(host!.querySelector('.stage-topbar')).toBeNull()
    expect(host!.querySelector('.stage-spine')).toBeNull()
    expect(host!.querySelector('.pk-m-rail')).toBeNull()
    expect(host!.querySelector('.pk-m-topbar')?.textContent).toContain('书童')
    const navItems = [...host!.querySelectorAll<HTMLButtonElement>('.pk-m-nav-item')]
    expect(navItems.map(item => item.dataset.tab)).toEqual(['library', 'run', 'settings'])
    expect(navItems[0].getAttribute('aria-current')).toBe('page')

    await act(async () => navItems[2].click())
    await vi.waitFor(() => expect(useLayoutStore.getState().settingsOpen).toBe(true))
    await vi.waitFor(() => expect(host!.querySelector('.pk-m-topbar-title')?.textContent).toBe('设置'))
    expect(host!.querySelector<HTMLButtonElement>('[data-tab="settings"]')?.getAttribute('aria-current')).toBe('page')
    expect(host!.querySelector('.pk-m-topbar button[aria-label="返回书房"]')).not.toBeNull()

    await act(async () => host!.querySelector<HTMLButtonElement>('[data-tab="library"]')!.click())
    await vi.waitFor(() => expect(useLayoutStore.getState().settingsOpen).toBe(false))
    await vi.waitFor(() => expect(useLayoutStore.getState().sidebarView).toBe('home'))
    expect(host!.querySelector('.pk-m-topbar-title')?.textContent).toContain('书童')
  })

  it('作品工作区：用横向阶段轨替代流程脊、隐藏底部导航，返回箭头回书房', async () => {
    await page.viewport(360, 800)
    useProjectStore.setState({
      currentProject: {
        id: 'lighthouse', sessionLease: 'lighthouse-lease', name: '灯塔', path: 'C:\\novels\\lighthouse', novelConfig: {},
      } as unknown as ProjectData,
    })
    useLayoutStore.setState({ sidebarView: 'project', settingsOpen: false })
    await mountShell(360)
    await vi.waitFor(() => expect(host!.querySelector('.pk-m-rail')).not.toBeNull())

    expect(host!.querySelector<HTMLElement>('.stage-shell')!.dataset.mobile).toBe('true')
    expect(host!.querySelector('.stage-spine')).toBeNull()
    expect(host!.querySelector('.stage-topbar')).toBeNull()
    expect(host!.querySelector('.pk-m-bottomnav')).toBeNull()
    expect(host!.querySelector('.pk-m-topbar-title')?.textContent).toBe('灯塔')
    const tabs = [...host!.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs).toHaveLength(4)
    expect(tabs.map(tab => tab.dataset.stage)).toEqual(['setup', 'architecture', 'blueprint', 'manuscript'])
    // 4 个阶段可点、永不锁定（没有 disabled）
    expect(tabs.every(tab => !tab.disabled)).toBe(true)
    // 顶栏仍带资料入口与更多菜单
    expect(host!.querySelector('.pk-m-topbar button[aria-label="作品资料"]')).not.toBeNull()
    expect(host!.querySelector('.pk-m-topbar button[aria-label="作品菜单"]')).not.toBeNull()

    await act(async () => host!.querySelector<HTMLButtonElement>('.pk-m-topbar button[aria-label="返回书房"]')!.click())
    await vi.waitFor(() => expect(useLayoutStore.getState().sidebarView).toBe('home'))
    await vi.waitFor(() => expect(host!.querySelector('.pk-m-bottomnav')).not.toBeNull())
    expect(host!.querySelector('.pk-m-rail')).toBeNull()
  })

  it('桌面宽度（>820px）：不写 data-mobile，保留 StageTopBar + StageSpine，不渲染任何 pk-m-* 移动组件与抽屉', async () => {
    await page.viewport(1280, 800)
    useProjectStore.setState({ currentProject: LIGHTHOUSE })
    useLayoutStore.setState({ sidebarView: 'project', settingsOpen: false })
    await mountShell(1280)
    await vi.waitFor(() => expect(host!.querySelector('.stage-topbar')).not.toBeNull())
    expect(host!.querySelector<HTMLElement>('.stage-shell')!.dataset.mobile).toBeUndefined()
    expect(host!.querySelector('.stage-spine')).not.toBeNull()
    expect(host!.querySelector('.stage-window-controls')).not.toBeNull()
    expect(host!.querySelector('.stage-search')).not.toBeNull()
    expect(host!.querySelector('.pk-m-topbar')).toBeNull()
    expect(host!.querySelector('.pk-m-rail')).toBeNull()
    expect(host!.querySelector('.pk-m-bottomnav')).toBeNull()
    expect(host!.querySelector('.pk-m-sheet-scrim')).toBeNull()
    expect(host!.querySelector('.pk-m-hub-grid')).toBeNull()
    expect(host!.querySelector('[role="dialog"]')).toBeNull()
    expect(host!.querySelector('.stage-spine .stage-stages')).not.toBeNull()
    expect([...host!.querySelectorAll<HTMLElement>('.stage-spine .stage-resources [data-resource]')].map(el => el.dataset.resource))
      .toEqual(['plot', 'knowledge', 'history'])
  })

  it('移动工作区顶栏「资料」打开作品资料抽屉：8 项、遮罩关闭、点项关闭抽屉并复用现有入口（导出/回收站/更多菜单）', async () => {
    await page.viewport(390, 844)
    useProjectStore.setState({ currentProject: LIGHTHOUSE })
    useLayoutStore.setState({ sidebarView: 'project', settingsOpen: false, exportOpen: false })
    await mountShell(390)
    await vi.waitFor(() => expect(host!.querySelector('.pk-m-rail')).not.toBeNull())

    const openSheet = async () => {
      await act(async () => host!.querySelector<HTMLButtonElement>('.pk-m-topbar button[aria-label="作品资料"]')!.click())
      await vi.waitFor(() => expect(host!.querySelector('.pk-m-sheet-scrim [role="dialog"]')).not.toBeNull())
      return host!.querySelector<HTMLElement>('.pk-m-sheet-scrim [role="dialog"]')!
    }

    const dialog = await openSheet()
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.querySelector('.pk-m-sheet-title')?.textContent).toBe('作品资料')
    expect(dialog.querySelector('.pk-m-sheet-sub')?.textContent).toContain('《灯塔》')
    const items = [...dialog.querySelectorAll<HTMLButtonElement>('.pk-m-hub-item')]
    expect(items.map(item => item.dataset.resource)).toEqual(RESOURCE_KEYS)
    expect(items[4].querySelector('.pk-m-hub-sub')?.textContent).toBe('1 项')
    expect(host!.querySelector('.pk-m-topbar')?.contains(dialog)).toBe(false)
    expect(document.documentElement.style.overflow).toBe('hidden')
    // 抽屉覆盖在移动壳内：宽度不超出 390 视口，入场动画结束后底部贴视口
    await vi.waitFor(() => expect(Math.round(dialog.getBoundingClientRect().bottom)).toBe(window.innerHeight))
    const rect = dialog.getBoundingClientRect()
    expect(rect.left).toBeGreaterThanOrEqual(0)
    expect(rect.right).toBeLessThanOrEqual(window.innerWidth + 0.5)
    expect(rect.width).toBeLessThanOrEqual(390.5)

    // 点遮罩关闭
    await act(async () => host!.querySelector<HTMLElement>('.pk-m-sheet-scrim')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-m-sheet-scrim')).toBeNull())
    expect(document.documentElement.style.overflow).toBe('')

    // 导出与备份 → 关闭抽屉 + 现有 openExport（App 的 ExportDialog 由 exportOpen 驱动）
    await openSheet()
    await act(async () => host!.querySelector<HTMLButtonElement>('[data-resource="export-backup"]')!.click())
    await vi.waitFor(() => expect(useLayoutStore.getState().exportOpen).toBe(true))
    expect(host!.querySelector('.pk-m-sheet-scrim')).toBeNull()
    await act(async () => useLayoutStore.setState({ exportOpen: false }))

    // 回收站 → 关闭抽屉 + 现有 TrashDialog（读到 1 项）
    await openSheet()
    await act(async () => host!.querySelector<HTMLButtonElement>('[data-resource="trash"]')!.click())
    await vi.waitFor(() => expect([...host!.querySelectorAll<HTMLElement>('[role="dialog"]')].some(el => el.querySelector('h2')?.textContent === '回收站（1）')).toBe(true))
    // D3-4k：移动回收站改为全屏 MobileSheet 资源页（资料抽屉关闭，只留下回收站自己的抽屉）
    const trashScrims = [...host!.querySelectorAll<HTMLElement>('.pk-m-sheet-scrim')]
    expect(trashScrims).toHaveLength(1)
    expect(trashScrims[0]!.querySelector('.pk-m-hub-grid')).toBeNull()
    expect(trashScrims[0]!.querySelector('.pk-mcf-trash-sheet')).not.toBeNull()
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    await vi.waitFor(() => expect([...host!.querySelectorAll<HTMLElement>('[role="dialog"]')].some(el => el.querySelector('h2')?.textContent === '回收站（1）')).toBe(false))

    // 顶栏「更多」改为 MobileSheet 底部作品菜单（H-06，非桌面锚定弹出菜单）
    await act(async () => host!.querySelector<HTMLButtonElement>('.pk-m-topbar button[aria-label="作品菜单"]')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-m-work-sheet')).not.toBeNull())
    expect(host!.querySelector('[role="menu"]')).toBeNull()
    expect(host!.querySelector('.pk-m-work-sheet')?.textContent).toContain('回到书房')
    expect(host!.querySelector('.pk-m-work-sheet')?.textContent).toContain('写作统计')
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    await vi.waitFor(() => expect(host!.querySelector('.pk-m-work-sheet')).toBeNull())
  })

  it('移动设置页：单列可用、下拉切换与返回可用、390px 下不横向溢出', async () => {
    await page.viewport(390, 844)
    useProjectStore.setState({ currentProject: null })
    useLayoutStore.setState({ sidebarView: 'home', settingsOpen: true, settingsSection: 'appearance' })
    await mountShell(390)
    await vi.waitFor(() => expect(host!.querySelector('.stage-settings')).not.toBeNull())
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-title')?.textContent).toBe('外观'))

    const settings = host!.querySelector<HTMLElement>('.stage-settings')!
    const nav = host!.querySelector<HTMLElement>('.stage-set-nav')!
    const pages = host!.querySelector<HTMLSelectElement>('.stage-set-pages')!
    const back = host!.querySelector<HTMLButtonElement>('.stage-set-back')!
    const body = host!.querySelector<HTMLElement>('.stage-set-body')!
    const title = host!.querySelector<HTMLElement>('.stage-set-title')!
    const noOverflow = (element: HTMLElement) => expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1)

    expect(getComputedStyle(settings).flexDirection).toBe('column')
    expect(getComputedStyle(nav).flexDirection === 'row' || getComputedStyle(nav).flexWrap.includes('wrap')).toBe(true)
    // 桌面分组侧栏链接隐藏，改为「返回 + 下拉切换」单行
    for (const group of host!.querySelectorAll<HTMLElement>('.stage-set-group')) expect(getComputedStyle(group).display).toBe('none')
    expect(getComputedStyle(pages).display).not.toBe('none')
    expect(pages.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(back.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(back.getBoundingClientRect().left).toBeGreaterThanOrEqual(0)
    expect(pages.getBoundingClientRect().right).toBeLessThanOrEqual(390)
    noOverflow(settings)
    noOverflow(body)
    expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(390)

    // 下拉切换页面（复用 StageSettings 现有 showSettingsPage）
    const switchTo = async (section: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(pages, section)
        pages.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }
    await switchTo('about')
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-title')?.textContent).toBe('关于与更新'))
    noOverflow(body)

    await switchTo('skills')
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-title')?.textContent).toBe('写作 Skills'))
    noOverflow(host!.querySelector<HTMLElement>('.stage-settings')!)
    noOverflow(host!.querySelector<HTMLElement>('.stage-set-body')!)

    // 返回按钮关闭设置回书房根页（底栏仍在）
    await act(async () => host!.querySelector<HTMLButtonElement>('.stage-set-back')!.click())
    await vi.waitFor(() => expect(useLayoutStore.getState().settingsOpen).toBe(false))
    await vi.waitFor(() => expect(host!.querySelector('.stage-settings')).toBeNull())
    expect(host!.querySelector('.pk-m-bottomnav')).not.toBeNull()
    expect(host!.querySelector<HTMLButtonElement>('[data-tab="library"]')?.getAttribute('aria-current')).toBe('page')
  })
})
