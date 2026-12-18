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

const USAGE = {
  success: true,
  totalBytes: 90_177_536, // 86.0 MB
  categories: {
    projectData: 65_011_712, // 62.0 MB
    attachments: 3_145_728, // 3.0 MB
    searchIndex: 8_388_608, // 8.0 MB
    fontsRuntime: 6_291_456, // 6.0 MB
    cacheTemp: 7_340_032, // 7.0 MB
  },
  computedAt: new Date(2026, 11, 18, 10, 30).toISOString(),
}
const USAGE_AFTER_CLEAR = {
  ...USAGE,
  totalBytes: 82_837_504, // 79.0 MB
  categories: { ...USAGE.categories, cacheTemp: 0 },
}
const USAGE_RECALCULATED = {
  ...USAGE,
  totalBytes: 89_128_960, // 85.0 MB
  categories: { ...USAGE.categories, cacheTemp: 2_097_152 }, // 2.0 MB
}
const VERSION = { success: true, schemaVersion: 8, supportedSchema: 8 }
const APP_INFO = {
  success: true, versionName: '1.5.7-android.1', versionCode: 20261218, channel: 'github',
  protocol: 1, schemaVersion: 8, node: 'v22.11.0',
}
const CLEAR_SUCCESS = { success: true, freedBytes: 7_340_032, cleared: ['webview-cache', 'export-temp'], skipped: ['active-import'] }

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function ipcReply(channel: string): unknown {
  if (channel === 'config:get') return {}
  if (channel === 'config:set') return { success: true }
  if (channel === 'update:get-state') return { status: 'disabled', currentVersion: '1.2.2', isReminderDeferred: false }
  if (channel === 'project:overview-current') return { state: 'unavailable' }
  if (channel === 'llm:list-models') return []
  if (channel === 'kb:get-vector-rebuild-status') return { embeddingConfigured: true, canRebuild: true, totalChunks: 0, vectorlessCount: 0, activeVectorDimension: 0 }
  if (channel === 'storage:get-usage') return USAGE
  if (channel === 'storage:clear-cache') return CLEAR_SUCCESS
  if (channel === 'storage:get-data-version') return VERSION
  if (channel === 'app:get-info') return APP_INFO
  return channel.endsWith('-list') || channel.endsWith('get-all') ? [] : undefined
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
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: true, settingsSection: 'llm', addModelRequested: false, exportOpen: false })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

async function mountShell(width: number, section: 'llm' | 'appearance' | 'storage') {
  await page.viewport(width, width <= 420 ? 844 : 800)
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: true, settingsSection: section, addModelRequested: false, exportOpen: false })
  host = document.createElement('div')
  host.style.cssText = `width: ${width}px; height: ${width <= 420 ? 844 : 800}px; display: flex;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageShell theme="light" />))
  await vi.waitFor(() => expect(host!.querySelector('.stage-set-inner')).not.toBeNull())
}

async function switchPage(section: string, title: string) {
  const pages = host!.querySelector<HTMLSelectElement>('.stage-set-pages')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(pages, section)
    pages.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await vi.waitFor(() => expect(host!.querySelector('.stage-set-title')?.textContent).toBe(title))
}

const inner = () => host!.querySelector<HTMLElement>('.stage-set-inner')!
const card = (label: string) => host!.querySelector<HTMLElement>(`.pk-storage-card[aria-label="${label}"]`)!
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

describe('G-12 数据与存储（390px 移动壳 + 1280px 桌面）', () => {
  it('390px 入口与全部分区：真实占用/分类/更新时间、数据版本、应用信息、位置说明、入口跳转与控件几何', async () => {
    await mountShell(390, 'llm')
    const option = [...host!.querySelectorAll<HTMLOptionElement>('.stage-set-pages option')].find(item => item.value === 'storage')
    expect(option?.textContent).toBe('数据与存储')
    await switchPage('storage', '数据与存储')

    await vi.waitFor(() => expect(card('存储').textContent).toContain('86.0 MB'))
    const storageCard = card('存储')
    expect(storageCard.textContent).toContain('作品和密钥只存在这台设备上。')
    expect(storageCard.textContent).toContain('更新于 12月18日 10:30')
    for (const [name, value] of [
      ['作品数据', '62.0 MB'], ['头像与附件', '3.0 MB'], ['检索索引', '8.0 MB'], ['字体与运行资源', '6.0 MB'], ['缓存与临时文件', '7.0 MB'],
    ]) {
      const row = [...storageCard.querySelectorAll<HTMLElement>('.pk-storage-cat')].find(item => item.querySelector('.pk-storage-cat-name')?.textContent === name)
      expect(row, `${name} 分类行`).toBeTruthy()
      expect(row!.querySelector('.pk-storage-cat-value')?.textContent).toBe(value)
    }
    expect(invoke).toHaveBeenCalledWith('storage:get-usage')

    await vi.waitFor(() => expect(card('旧版数据与数据库版本').textContent).toContain('当前数据版本 v8（支持到 v8）'))
    expect(card('旧版数据与数据库版本').textContent).toContain('不会降级或改写数据')
    expect(invoke).toHaveBeenCalledWith('storage:get-data-version')

    await vi.waitFor(() => expect(card('应用信息').textContent).toContain('1.5.7-android.1 (20261218)'))
    const info = card('应用信息')
    expect(info.textContent).toContain('GitHub 直装版')
    expect(info.textContent).toContain('v22.11.0')
    const protocolRow = [...info.querySelectorAll<HTMLElement>('.pk-storage-kv')].find(row => row.querySelector('.pk-storage-kv-label')?.textContent === '通信协议')
    expect(protocolRow?.querySelector('.pk-storage-kv-value')?.textContent).toBe('1')
    expect(invoke).toHaveBeenCalledWith('app:get-info')

    const safety = card('数据位置与安全')
    expect(safety.textContent).toContain('应用私有目录')
    expect(safety.textContent).toContain('卸载应用会一并清除')
    expect(safety.textContent).toContain('系统自动备份已关闭')
    expect(safety.textContent).toContain('加密保存')

    // 单列纸卡：每张卡占满内容宽、上下堆叠；无横向溢出；控件 ≥44px
    const contentWidth = inner().clientWidth - parseFloat(getComputedStyle(inner()).paddingLeft) - parseFloat(getComputedStyle(inner()).paddingRight)
    const cards = [...host!.querySelectorAll<HTMLElement>('.pk-storage-card')]
    expect(cards.length).toBe(5)
    for (let i = 0; i < cards.length; i += 1) {
      expect(cards[i].getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth - 2)
      if (i > 0) expect(cards[i].getBoundingClientRect().top).toBeGreaterThanOrEqual(cards[i - 1].getBoundingClientRect().bottom - 1)
    }
    expectNoOverflow(host!.querySelector<HTMLElement>('.stage-settings'), '数据与存储')
    expectNoOverflow(host!.querySelector<HTMLElement>('.stage-set-body'), '数据与存储')
    expectNoOverflow(inner(), '数据与存储')
    expectFitsHorizontally(inner(), '数据与存储')
    expectTouchControls(inner(), '数据与存储')
    expect(buttonByText('重新计算')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    expect(buttonByText('清理缓存')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)

    // 既有网络代理 / 备份 / 导出入口（跳转既有页面，不复制功能）
    await act(async () => buttonByText('打开网络代理')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-title')?.textContent).toBe('网络代理'))
    await switchPage('storage', '数据与存储')
    await vi.waitFor(() => expect(buttonByText('打开项目备份')).toBeTruthy())
    await act(async () => buttonByText('打开项目备份')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-title')?.textContent).toBe('项目备份'))
    await switchPage('storage', '数据与存储')
    await vi.waitFor(() => expect(buttonByText('打开导出')).toBeTruthy())
    await act(async () => buttonByText('打开导出')!.click())
    await vi.waitFor(() => expect(useLayoutStore.getState().settingsOpen).toBe(false))
    expect(useLayoutStore.getState().exportOpen).toBe(true)
  })

  it('重新计算：计算中保留上次值并禁用按钮，完成后刷新；失败保留旧值并可重试', async () => {
    await mountShell(390, 'storage')
    await vi.waitFor(() => expect(card('存储').textContent).toContain('86.0 MB'))

    const pending = deferred<unknown>()
    invoke.mockImplementation(async (channel: string) => channel === 'storage:get-usage' ? pending.promise : ipcReply(channel))
    await act(async () => buttonByText('重新计算')!.click())
    await vi.waitFor(() => expect(buttonByText('正在计算…')).toBeTruthy())
    expect(buttonByText('正在计算…')!.disabled).toBe(true)
    // 重算期间保留上次值，不闪成 0 或空白
    expect(card('存储').textContent).toContain('86.0 MB')
    expect(invoke.mock.calls.filter(([channel]) => channel === 'storage:get-usage')).toHaveLength(2)
    await act(async () => { pending.resolve(USAGE_RECALCULATED) })
    await vi.waitFor(() => expect(card('存储').textContent).toContain('85.0 MB'))
    const cacheRow = [...card('存储').querySelectorAll<HTMLElement>('.pk-storage-cat')].find(item => item.querySelector('.pk-storage-cat-name')?.textContent === '缓存与临时文件')
    expect(cacheRow?.querySelector('.pk-storage-cat-value')?.textContent).toBe('2.0 MB')
    await vi.waitFor(() => expect(buttonByText('重新计算')).toBeTruthy())

    // 重新计算失败：保留旧值 + 错误 + 重试；重试成功后恢复
    invoke.mockImplementation(async (channel: string) => channel === 'storage:get-usage' ? { success: false, failure: { code: 'STORAGE_USAGE_FAILED' } } : ipcReply(channel))
    await act(async () => buttonByText('重新计算')!.click())
    await vi.waitFor(() => expect(card('存储').querySelector('[role="alert"]')?.textContent).toBe('存储占用读取失败'))
    expect(card('存储').textContent).toContain('85.0 MB')
    expect(buttonByText('重试')).toBeTruthy()
    invoke.mockImplementation(async (channel: string) => channel === 'storage:get-usage' ? USAGE : ipcReply(channel))
    await act(async () => buttonByText('重试')!.click())
    await vi.waitFor(() => expect(card('存储').textContent).toContain('86.0 MB'))
    await vi.waitFor(() => expect(card('存储').querySelector('[role="alert"]')).toBeNull())
  })

  it('清理缓存：底部抽屉普通确认、取消不调用、清理中禁用、结果 freedBytes/cleared/skipped、成功后刷新占用且 0 缓存禁用', async () => {
    await mountShell(390, 'storage')
    await vi.waitFor(() => expect(card('存储').textContent).toContain('86.0 MB'))

    await act(async () => buttonByText('清理缓存')!.click())
    const dialog = await vi.waitFor(() => {
      const found = dialogByTitle('清理缓存与临时文件？')
      expect(found).toBeTruthy()
      return found!
    })
    expect(dialog.classList.contains('pk-m-dialog-sheet')).toBe(true)
    expect(dialog.textContent).toContain('将释放约 7.0 MB')
    expect(dialog.textContent).toContain('不会删除作品、草稿、定稿、版本历史、知识库或密钥')
    const rect = dialog.getBoundingClientRect()
    expect(rect.bottom).toBeGreaterThanOrEqual(843)
    for (const name of ['取消', '确认清理']) {
      const button = buttonByText(name, dialog)!
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    }
    expect(invoke.mock.calls.filter(([channel]) => channel === 'storage:clear-cache')).toHaveLength(0)
    await act(async () => buttonByText('取消', dialog)!.click())
    await vi.waitFor(() => expect(dialogByTitle('清理缓存与临时文件？')).toBeUndefined())

    const pending = deferred<unknown>()
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'storage:clear-cache') return pending.promise
      if (channel === 'storage:get-usage') return invoke.mock.calls.filter(([c]) => c === 'storage:clear-cache').length > 0 ? USAGE_AFTER_CLEAR : USAGE
      return ipcReply(channel)
    })
    await act(async () => buttonByText('清理缓存')!.click())
    const second = await vi.waitFor(() => {
      const found = dialogByTitle('清理缓存与临时文件？')
      expect(found).toBeTruthy()
      return found!
    })
    await act(async () => buttonByText('确认清理', second)!.click())
    await vi.waitFor(() => expect(buttonByText('清理中…', second)).toBeTruthy())
    expect(buttonByText('清理中…', second)!.disabled).toBe(true)
    expect(buttonByText('取消', second)!.disabled).toBe(true)
    await act(async () => { pending.resolve(CLEAR_SUCCESS) })
    await vi.waitFor(() => expect(dialogByTitle('清理缓存与临时文件？')).toBeUndefined())
    await vi.waitFor(() => expect(card('存储').querySelector('.pk-storage-status')?.textContent).toContain('已释放 7.0 MB · 已清理 2 项 · 跳过 1 项'))
    await vi.waitFor(() => expect(card('存储').textContent).toContain('79.0 MB'))
    await vi.waitFor(() => expect(buttonByText('清理缓存')!.disabled).toBe(true))
    expect(card('存储').textContent).toContain('没有可清理的缓存')
    const cacheRow = [...card('存储').querySelectorAll<HTMLElement>('.pk-storage-cat')].find(item => item.querySelector('.pk-storage-cat-name')?.textContent === '缓存与临时文件')
    expect(cacheRow?.querySelector('.pk-storage-cat-value')?.textContent).toBe('0 B')
  })

  it('使用临时文件的任务：TASK_USING_TEMP_FILES（返回与抛错）显示稍后再试并禁用清理、重新计算后可恢复；其他失败可重试', async () => {
    await mountShell(390, 'storage')
    await vi.waitFor(() => expect(card('存储').textContent).toContain('86.0 MB'))

    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'storage:clear-cache') return { success: false, failure: { code: 'TASK_USING_TEMP_FILES', message: 'active import' } }
      return ipcReply(channel)
    })
    await act(async () => buttonByText('清理缓存')!.click())
    let dialog = await vi.waitFor(() => {
      const found = dialogByTitle('清理缓存与临时文件？')
      expect(found).toBeTruthy()
      return found!
    })
    await act(async () => buttonByText('确认清理', dialog)!.click())
    await vi.waitFor(() => expect(dialogByTitle('清理缓存与临时文件？')).toBeUndefined())
    await vi.waitFor(() => expect(card('存储').querySelector('[role="alert"]')?.textContent).toBe('有任务正在使用临时文件，稍后再试'))
    expect(card('存储').textContent).toContain('有任务正在使用临时文件，完成后再清理')
    expect(buttonByText('清理缓存')!.disabled).toBe(true)

    // 重新计算成功后解除禁用
    await act(async () => buttonByText('重新计算')!.click())
    await vi.waitFor(() => expect(buttonByText('清理缓存')!.disabled).toBe(false))

    // 抛错且带 code 也按 TASK_USING 处理
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'storage:clear-cache') throw Object.assign(new Error('busy'), { code: 'TASK_USING_TEMP_FILES' })
      return ipcReply(channel)
    })
    await act(async () => buttonByText('清理缓存')!.click())
    dialog = await vi.waitFor(() => {
      const found = dialogByTitle('清理缓存与临时文件？')
      expect(found).toBeTruthy()
      return found!
    })
    await act(async () => buttonByText('确认清理', dialog)!.click())
    await vi.waitFor(() => expect(card('存储').querySelector('[role="alert"]')?.textContent).toBe('有任务正在使用临时文件，稍后再试'))
    expect(buttonByText('清理缓存')!.disabled).toBe(true)

    await act(async () => buttonByText('重新计算')!.click())
    await vi.waitFor(() => expect(buttonByText('清理缓存')!.disabled).toBe(false))

    // 其他失败：保留可重试
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'storage:clear-cache') return { success: false, failure: { code: 'CLEAR_CACHE_FAILED' } }
      return ipcReply(channel)
    })
    await act(async () => buttonByText('清理缓存')!.click())
    dialog = await vi.waitFor(() => {
      const found = dialogByTitle('清理缓存与临时文件？')
      expect(found).toBeTruthy()
      return found!
    })
    await act(async () => buttonByText('确认清理', dialog)!.click())
    await vi.waitFor(() => expect(card('存储').querySelector('[role="alert"]')?.textContent).toBe('清理缓存失败，请稍后重试'))
    expect(buttonByText('清理缓存')!.disabled).toBe(false)
  })

  it('读取失败不造假数字并可分别重试；无作品时导出只给引导；英文 390px 不溢出', async () => {
    invoke.mockImplementation(async (channel: string) => {
      if (channel === 'storage:get-usage') throw new Error('storage unavailable')
      if (channel === 'storage:get-data-version') return { success: false, failure: { code: 'VERSION_READ_FAILED' } }
      if (channel === 'app:get-info') throw new Error('app info unavailable')
      return ipcReply(channel)
    })
    useProjectStore.setState({ currentProject: null })
    await mountShell(390, 'storage')
    await vi.waitFor(() => expect(card('存储').querySelector('[role="alert"]')?.textContent).toBe('存储占用读取失败'))
    await vi.waitFor(() => expect(card('旧版数据与数据库版本').querySelector('[role="alert"]')?.textContent).toBe('数据版本读取失败'))
    await vi.waitFor(() => expect(card('应用信息').querySelector('[role="alert"]')?.textContent).toBe('应用信息读取失败'))
    expect(host!.querySelector('.pk-storage-total')).toBeNull()
    expect(inner().textContent).not.toContain('当前数据版本 v')
    expect(inner().textContent).not.toContain('已用')
    expect(inner().textContent).not.toContain('1.5.7-android.1')
    // 无打开作品：只给引导，不显示不可用的导出按钮
    expect(card('备份、导出与高级设置').textContent).toContain('先在书房打开一部作品，再回来导出。')
    expect(buttonByText('打开导出')).toBeUndefined()

    invoke.mockImplementation(async (channel: string) => ipcReply(channel))
    for (const label of ['存储', '旧版数据与数据库版本', '应用信息']) {
      const button = buttonByText('重试', card(label))!
      await act(async () => button.click())
    }
    await vi.waitFor(() => expect(card('存储').textContent).toContain('86.0 MB'))
    await vi.waitFor(() => expect(card('旧版数据与数据库版本').textContent).toContain('当前数据版本 v8（支持到 v8）'))
    await vi.waitFor(() => expect(card('应用信息').textContent).toContain('1.5.7-android.1 (20261218)'))
    expectFitsHorizontally(inner(), '读取失败后的数据与存储')
    expectTouchControls(inner(), '读取失败后的数据与存储')

    // play 渠道映射为应用商店
    invoke.mockImplementation(async (channel: string) => channel === 'app:get-info' ? { ...APP_INFO, channel: 'play' } : ipcReply(channel))
    useProjectStore.setState({ currentProject: LIGHTHOUSE })
    await act(async () => root!.unmount())
    root = undefined
    host!.remove()
    host = undefined
    await mountShell(390, 'storage')
    await vi.waitFor(() => expect(card('应用信息').textContent).toContain('应用商店（Google Play）'))
    expect(buttonByText('打开导出')).toBeTruthy()

    // 英文界面 390px：不溢出、按钮不截断、控件 ≥44
    invoke.mockImplementation(async (channel: string) => ipcReply(channel))
    useLocaleStore.setState({ locale: 'en-US' })
    await act(async () => root!.unmount())
    root = undefined
    host!.remove()
    host = undefined
    await mountShell(390, 'storage')
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-title')?.textContent).toBe('Data & storage'))
    // 窄设置栏（390）：独立「数据」侧栏入口隐藏，只走顶部返回 + 下拉选择
    expect(getComputedStyle(host!.querySelector<HTMLElement>('.stage-set-extra')!).display).toBe('none')
    await vi.waitFor(() => expect(card('Storage').textContent).toContain('86.0 MB'))
    expect(card('Data version').textContent).toContain('Current data version v8 (supports up to v8)')
    expect(card('App info').textContent).toContain('GitHub direct download')
    expectNoOverflow(host!.querySelector('.stage-settings'), 'Data & storage')
    expectNoOverflow(host!.querySelector('.stage-set-body'), 'Data & storage')
    expectNoOverflow(inner(), 'Data & storage')
    expectFitsHorizontally(inner(), 'Data & storage')
    expectTouchControls(inner(), 'Data & storage')
  })

  it('1280px 桌面：侧栏新增独立「数据与存储」入口、既有三组与下拉不变、页面可用、确认框为桌面 InkDialog', async () => {
    await mountShell(1280, 'llm')
    const groups = [...host!.querySelectorAll<HTMLElement>('.stage-set-nav [role="group"]')].map(group => ({
      group: group.getAttribute('aria-label'),
      pages: [...group.querySelectorAll('.stage-set-link-name')].map(name => name.textContent),
    }))
    expect(groups).toEqual([
      { group: '常用', pages: ['AI 模型', '检索模型', '外观'] },
      { group: '高级', pages: ['分工模型', '网络代理', '提示词模板', '写作 Skills'] },
      { group: '其他', pages: ['项目备份', '关于与更新'] },
    ])
    const extra = host!.querySelector<HTMLElement>('.stage-set-extra')!
    expect(getComputedStyle(extra).display).toBe('flex')
    const storageLink = [...extra.querySelectorAll<HTMLButtonElement>('.stage-set-link')].find(link => link.textContent?.trim() === '数据与存储')!
    expect(storageLink).toBeTruthy()
    expect(host!.querySelector('.stage-shell')!.getAttribute('data-mobile')).toBeNull()
    expect(getComputedStyle(host!.querySelector<HTMLElement>('.stage-set-pages')!).display).toBe('none')
    const optgroups = [...host!.querySelectorAll<HTMLSelectElement>('.stage-set-pages optgroup')]
    expect(optgroups).toHaveLength(3)
    expect([...host!.querySelectorAll<HTMLSelectElement>('.stage-set-pages option')].map(option => option.value)).toContain('storage')

    await act(async () => storageLink.click())
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-title')?.textContent).toBe('数据与存储'))
    await vi.waitFor(() => expect(card('存储').textContent).toContain('86.0 MB'))
    await vi.waitFor(() => expect(card('旧版数据与数据库版本').textContent).toContain('当前数据版本 v8（支持到 v8）'))
    await vi.waitFor(() => expect(card('应用信息').textContent).toContain('1.5.7-android.1 (20261218)'))
    expect(host!.querySelector('.pk-m-topbar')).toBeNull()
    expect(host!.querySelector('.pk-m-dialog-sheet')).toBeNull()
    expect(host!.querySelector<HTMLElement>('.stage-set-inner')!.scrollWidth).toBeLessThanOrEqual(host!.querySelector<HTMLElement>('.stage-set-inner')!.clientWidth + 1)

    await act(async () => buttonByText('清理缓存')!.click())
    const dialog = await vi.waitFor(() => {
      const found = dialogByTitle('清理缓存与临时文件？')
      expect(found).toBeTruthy()
      return found!
    })
    expect(dialog.classList.contains('pi-dialog')).toBe(true)
    expect(dialog.classList.contains('pk-m-dialog-sheet')).toBe(false)
    await act(async () => buttonByText('取消', dialog)!.click())
    await vi.waitFor(() => expect(dialogByTitle('清理缓存与临时文件？')).toBeUndefined())
    expect(invoke.mock.calls.filter(([channel]) => channel === 'storage:clear-cache')).toHaveLength(0)
  })
})
