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
import type { ConnectionTestResult, ModelDiscoveryResult, ModelProfile, ProjectData } from '../../../../shared/ipc-channels'
import type { UsageReport } from '../../../../shared/usage-report'
import type { UsageStatsView } from '../../../../shared/usage-stats'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useThemeStore } from '../../../../stores/theme-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import { catalogNote } from '../../../../i18n/app-errors'
import { resetPromptLedger } from '../../../star-prompt/__tests__/ledger-fixture'
import { useUsageStats } from '../../../usage-stats/usage-stats-store'
import { confirm as confirmAction } from '../../../ui/Confirm'
import StageShell from '../../StageShell'
import { SETTINGS_PAGES } from '../settings-pages'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useEditorStore, useLayoutStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore, useThemeStore, useWorkflowStore]
  .map(store => snapshot(store as StoreApi<unknown>))
const originalUsageStats = useUsageStats.getState()

const FLASH = { id: 'flash', name: 'DeepSeek V4 Flash', provider: 'deepseek', protocol: 'openai', modelName: 'deepseek-v4-flash',
  apiKey: 'k', baseUrl: 'https://api.deepseek.com', temperature: 0.7, maxTokens: 4096, purposes: ['generation'] } as ModelProfile
const LONG = { ...FLASH, id: 'long', name: '超长名称的模型配置：OpenAI Compatible Gateway 备用线路（用于测试移动端长文本换行）',
  provider: 'openai', modelName: 'gpt-4o-mini-very-long-model-identifier-with-suffix-2026-12',
  apiKey: 'sk-long', baseUrl: 'https://gateway.example.com/openai-compatible/v1/very/long/path/segment' } as ModelProfile
const BGE = { ...FLASH, id: 'bge', name: 'BGE M3', provider: 'siliconflow', modelName: 'BAAI/bge-m3',
  baseUrl: 'https://api.siliconflow.cn/v1', purposes: ['embedding'] } as ModelProfile
const RERANK = { ...FLASH, id: 'rerank', name: '重排模型 bge-reranker-v2-m3', provider: 'siliconflow', modelName: 'BAAI/bge-reranker-v2-m3',
  baseUrl: 'https://api.siliconflow.cn/v1', purposes: ['rerank'] } as ModelProfile

const LOCAL_SKILL_INSPECTION = {
  candidateId: 'candidate-1',
  sourceKind: 'folder',
  sourceName: 'scene-voice',
  contentSha256: 'a'.repeat(64),
  metadata: { name: 'scene-voice', description: 'Keep a steady narrative voice with a deliberately long English description to verify wrapping in the mobile preview card', language: 'en-US' },
  compatible: true,
  reasons: [] as string[],
  suggestedStage: 'drafting',
  utf8Bytes: 2048,
  bundledFiles: ['references/voice.md'],
  unbundledReferences: [] as string[],
  skippedFiles: ['scripts/lint.py'],
}

const LIGHTHOUSE = {
  id: 'lighthouse', sessionLease: 'lighthouse-lease', name: '灯塔', path: 'C:\\novels\\lighthouse',
  novelConfig: { writingLanguage: 'zh-CN' },
} as unknown as ProjectData

const weekly = { formatVersion: 1, kind: 'weekly', id: '11111111-2222-4333-8444-555555555555', fields: {
  week: '2026-W51', appVersion: '1.5.6', platform: 'windows', statsAge: 'week_1', daysOpened: '2-3', longestWorkChapters: '10-49', modelEndpoint: 'cloud',
  usedSingleChapter: true, usedBatchWriting: false, usedSelectionAi: false, usedAnnotationRewrite: false, usedReview: true, usedRevision: false,
  usedKnowledgeSearch: false, usedKnowledgeImport: false, usedPlotTree: false, usedExport: false, usedReopenFinalized: false, usedCloudBackup: false,
  hasArchitecture: true, hasBlueprint: true, hasImitation: false, hasImportedManuscript: false, hasStageModels: false, hasCustomPrompts: false, hasWritingSkills: false,
} } satisfies UsageReport
const USAGE_ON: UsageStatsView = { state: 'on', upcoming: [weekly], sentNewcomerReports: [], lastSentAt: '2026-12-12T09:00:00.000Z' }
const UPDATE = { status: 'available', currentVersion: '1.2.2', availableVersion: '1.2.3', updateAction: 'download', isReminderDeferred: false }
const KEY_REJECTED: ConnectionTestResult = {
  success: false,
  failure: { code: 'LLM_CONNECTION_TEST_FAILED', note: catalogNote('error.connectionTestKeyRejected', { status: 401 }) },
  request: {
    url: 'https://gateway.example.com/openai-compatible/v1/very/long/path/segment/chat/completions',
    status: 401,
    body: '{"error":{"message":"Incorrect API key provided: sk-***","type":"invalid_request_error"}}',
  },
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let testConnection: ReturnType<typeof vi.fn<(model: ModelProfile) => Promise<ConnectionTestResult>>>
let discoverModels: ReturnType<typeof vi.fn<() => Promise<ModelDiscoveryResult>>>
let saveModel: ReturnType<typeof vi.fn<(model: ModelProfile) => Promise<boolean>>>

function ipcReply(channel: string): unknown {
  if (channel === 'config:get') return {}
  if (channel === 'config:set') return { success: true }
  if (channel === 'update:get-state') return UPDATE
  if (channel === 'writing-stats:read') return { today: '2026-12-10', recent: [] }
  if (channel === 'usage-stats:read') return USAGE_ON
  if (channel === 'usage-stats:choose') return { success: true }
  if (channel === 'prompt:load-global') return { templates: [], diagnostics: [] }
  if (channel === 'fs:check-exists') return false
  if (channel === 'fs:list-dir') return []
  if (channel === 'skills:list-user') return []
  if (channel === 'project:overview-current') return { state: 'unavailable' }
  if (channel === 'cloud-backup:view') return { success: true, binding: null, account: null }
  if (channel === 'db:draft-list-all') return []
  if (channel === 'llm:list-models') return useLLMStore.getState().models
  if (channel === 'kb:get-vector-rebuild-status') return { embeddingConfigured: true, canRebuild: true, totalChunks: 86, vectorlessCount: 16, activeVectorDimension: 1024 }
  return channel.endsWith('-list') || channel.endsWith('get-all') ? [] : undefined
}

beforeEach(() => {
  resetPromptLedger()
  useUsageStats.setState(originalUsageStats, true)
  invoke = vi.fn(async (channel: string) => ipcReply(channel))
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => undefined } })
  testConnection = vi.fn(async () => KEY_REJECTED)
  discoverModels = vi.fn(async () => ({ success: true, models: [
    { id: 'gpt-4o-mini', value: 'gpt-4o-mini-very-long-model-identifier-with-suffix-2026-12', name: 'GPT-4o mini（带一段很长的显示名称用于验证候选列表换行）' },
  ] }))
  saveModel = vi.fn(async () => true)
  useLocaleStore.setState({ locale: 'zh-CN' })
  useLLMStore.setState({
    loaded: true, models: [FLASH, LONG, BGE, RERANK], defaultModelId: 'flash', defaultEmbeddingModelId: 'bge', defaultRerankModelId: 'rerank',
    stageModelIds: { review: 'long' },
    loadModels: async () => undefined,
    saveModel,
    deleteModel: async () => true,
    setDefaultModel: async () => true,
    setDefaultEmbeddingModel: async () => true,
    setDefaultRerankModel: async () => true,
    setStageModel: async () => true,
    testConnection: model => testConnection(model),
    discoverModels: () => discoverModels(),
    discoverLocalContextWindow: async () => null,
  })
  useEditorStore.setState({ tabs: [], activeTabId: null })
  useStageStore.setState({ sheet: null, focus: false, palette: null, work: null })
  useProjectStore.setState({ currentProject: LIGHTHOUSE, recentProjects: [], recentProjectsLoaded: true, opening: false })
  useThemeStore.setState({ theme: 'light', zoom: 1 })
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useUsageStats.setState(originalUsageStats, true)
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

async function mountShell(width: number, section: (typeof SETTINGS_PAGES)[number]['id'] = 'llm') {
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
const buttonByText = (name: string, scope: ParentNode = host!) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === name)
const buttonByLabel = (name: string, scope: ParentNode = host!) =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === name)

/** 元素内容盒宽度（去掉 padding） */
function contentBoxWidth(el: HTMLElement) {
  const style = getComputedStyle(el)
  return el.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0')
}

const isVisible = (el: HTMLElement) => {
  const rect = el.getBoundingClientRect()
  const style = getComputedStyle(el)
  return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
}

function expectNoOverflow(el: HTMLElement | null, label: string) {
  expect(el, `${label} 存在`).not.toBeNull()
  expect(el!.scrollWidth, `${label} scrollWidth`).toBeLessThanOrEqual(el!.clientWidth + 1)
}

/** 检查容器内所有可见元素都不越过容器左右边界（抓被 overflow-x:hidden 裁掉的越界子元素） */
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
  expect(offenders, `${label} 内元素横向越界（容器 [${box.left.toFixed(1)}, ${box.right.toFixed(1)}]）`).toEqual([])
}

/** 检查移动端可点控件高度 ≥44 且文字按钮不横向截断 */
function expectTouchControls(scope: HTMLElement, label: string) {
  const controls = [...scope.querySelectorAll<HTMLElement>('button, select, input:not([type="checkbox"]):not([type="radio"]), textarea')].filter(isVisible)
  expect(controls.length, `${label} 有可操作控件`).toBeGreaterThan(0)
  const tooShort: string[] = []
  const clipped: string[] = []
  for (const control of controls) {
    const rect = control.getBoundingClientRect()
    const name = (control.getAttribute('aria-label') ?? control.textContent ?? control.getAttribute('placeholder') ?? control.tagName).trim().slice(0, 24)
    if (rect.height < 43.5) tooShort.push(`${control.tagName.toLowerCase()}「${name}」${rect.height.toFixed(1)}px`)
    if (control instanceof HTMLButtonElement && control.scrollWidth > control.clientWidth + 1) {
      clipped.push(`「${name}」${control.scrollWidth}>${control.clientWidth}`)
    }
  }
  expect(tooShort, `${label} 控件高度不足 44px`).toEqual([])
  expect(clipped, `${label} 按钮文字被截断`).toEqual([])
  const switches = [...scope.querySelectorAll<HTMLElement>('.pi-check')].filter(check => check.querySelector('.pi-switch') && isVisible(check))
  for (const sw of switches) {
    const rect = sw.getBoundingClientRect()
    expect(rect.height, `${label} 开关命中高度`).toBeGreaterThanOrEqual(43.5)
    expect(rect.width, `${label} 开关命中宽度`).toBeGreaterThanOrEqual(43.5)
  }
}

describe('设置模块移动适配（390px）', () => {
  it('全部 9 个设置子页：单列、不横向溢出、标题与主操作可见、控件 ≥44px 且不截断文字', async () => {
    await mountShell(390, 'llm')
    const checks: Record<string, () => Promise<void> | void> = {
      llm: async () => {
        await vi.waitFor(() => expect(host!.querySelectorAll('.stage-set-model')).toHaveLength(2))
      },
      embedding: async () => {
        await vi.waitFor(() => expect(host!.querySelector('.stage-set-rerank')).not.toBeNull())
        await vi.waitFor(() => expect(host!.querySelector('[aria-label="重排模型"]')).not.toBeNull())
      },
      appearance: () => {
        expect(host!.querySelectorAll('.stage-set-theme')).toHaveLength(2)
      },
      'stage-models': () => {
        expect(host!.querySelectorAll('[data-stage]')).toHaveLength(5)
      },
      proxy: () => {
        expect(host!.querySelector('[role="switch"]')).not.toBeNull()
      },
      prompts: async () => {
        await vi.waitFor(() => expect(host!.querySelectorAll('.pk-prompt-item').length).toBeGreaterThan(3))
      },
      skills: () => {
        expect(host!.querySelectorAll('#writing-skill-bindings-title, #writing-skill-library-title').length).toBe(2)
      },
      backup: () => {
        expect(host!.querySelector('[data-testid="project-backup-panel"]')).not.toBeNull()
      },
      about: async () => {
        await vi.waitFor(() => expect(host!.querySelector('.stage-update')).not.toBeNull())
        await vi.waitFor(() => expect(host!.querySelector('.stage-set-inner')?.textContent).toContain('参与软件改进计划'))
      },
    }

    for (const spec of SETTINGS_PAGES) {
      await switchPage(spec.id, spec.name[0])
      await checks[spec.id]?.()
      const label = `${spec.id}（${spec.name[0]}）`
      const settings = host!.querySelector<HTMLElement>('.stage-settings')!
      const body = host!.querySelector<HTMLElement>('.stage-set-body')!
      const scope = inner()
      expectNoOverflow(settings, label)
      expectNoOverflow(body, label)
      expectNoOverflow(scope, label)
      expectFitsHorizontally(scope, label)
      expectTouchControls(scope, label)
      const title = host!.querySelector<HTMLElement>('.stage-set-title')!
      expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(390)
      expect(host!.querySelector<HTMLElement>('.pk-m-topbar-title')?.textContent).toBe('设置')
    }
  })

  it('移动设置页选择器：自绘底部抽屉分组列表、选中态与切页关闭、Esc 关闭', async () => {
    await mountShell(390, 'llm')
    const trigger = host!.querySelector<HTMLButtonElement>('.stage-set-pages-trigger')!
    expect(trigger).not.toBeNull()
    expect(trigger.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(getComputedStyle(host!.querySelector<HTMLElement>('.stage-set-pages')!).pointerEvents).toBe('none')

    await act(async () => trigger.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-set-pages-sheet')).not.toBeNull())
    const sheet = host!.querySelector<HTMLElement>('.pk-set-pages-sheet')!
    expect(sheet.textContent).toContain('切换设置页')
    const groups = [...sheet.querySelectorAll<HTMLElement>('.pk-set-pages-group')]
    expect(groups.map(group => group.getAttribute('aria-label'))).toEqual(['常用', '高级', '其他', '数据'])
    const items = [...sheet.querySelectorAll<HTMLButtonElement>('.pk-set-pages-item')]
    expect(items.map(item => item.querySelector('.pk-set-pages-item-name')?.textContent)).toEqual([
      'AI 模型', '检索模型', '外观', '分工模型', '网络代理', '提示词模板', '写作 Skills', '项目备份', '关于与更新', '数据与存储',
    ])
    const current = sheet.querySelector<HTMLElement>('.pk-set-pages-item[data-current]')!
    expect(current.textContent).toContain('AI 模型')
    expect(current.getAttribute('aria-current')).toBe('page')
    expect(current.querySelector('.pk-set-pages-item-check')).not.toBeNull()
    for (const item of items) expect(item.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(sheet.getBoundingClientRect().right).toBeLessThanOrEqual(390 + 1)

    const appearance = items.find(item => item.textContent?.includes('外观'))!
    await act(async () => appearance.click())
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-title')?.textContent).toBe('外观'))
    await vi.waitFor(() => expect(host!.querySelector('.pk-set-pages-sheet')).toBeNull())
    expect(trigger.textContent).toContain('外观')

    await act(async () => trigger.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-set-pages-sheet')).not.toBeNull())
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    await vi.waitFor(() => expect(host!.querySelector('.pk-set-pages-sheet')).toBeNull())
    expect(host!.querySelector('.stage-set-title')?.textContent).toBe('外观')
  })

  it('AI 模型列表与新建表单：模型卡上下布局、操作按钮 ≥44px、表单字段纵向堆叠', async () => {
    await mountShell(390, 'llm')
    await vi.waitFor(() => expect(host!.querySelectorAll('.stage-set-model')).toHaveLength(2))
    const cards = [...host!.querySelectorAll<HTMLElement>('.stage-set-model')]
    const contentWidth = contentBoxWidth(inner())
    expect(contentWidth).toBeGreaterThanOrEqual(340)
    for (const card of cards) {
      expect(card.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth - 2)
      const meta = card.querySelector<HTMLElement>('.stage-set-model-meta')!
      const actions = card.querySelector<HTMLElement>('.stage-set-model-actions')!
      expect(getComputedStyle(actions).display).toBe('flex')
      expect(actions.getBoundingClientRect().top).toBeGreaterThanOrEqual(meta.getBoundingClientRect().bottom - 1)
      expect(actions.getBoundingClientRect().right).toBeLessThanOrEqual(390)
      // 长模型名/服务商/模型名换行展示，不撑破卡片
      expect(meta.getBoundingClientRect().right).toBeLessThanOrEqual(card.getBoundingClientRect().right)
    }
    const add = buttonByText('添加模型')!
    expect(add.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(add.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth - 2)

    await act(async () => add.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-model-form')).not.toBeNull())
    const form = host!.querySelector<HTMLElement>('.pk-model-form')!
    const formContent = contentBoxWidth(form)
    expectFitsHorizontally(inner(), '新建模型表单')
    expectTouchControls(inner(), '新建模型表单')
    // 服务商 / 调用协议不再并排挤压：纵向堆叠且各占满可用宽度
    const selects = [...form.querySelectorAll<HTMLSelectElement>('select')]
    expect(selects.length).toBeGreaterThanOrEqual(2)
    const [provider, protocol] = selects
    expect(protocol.getBoundingClientRect().top).toBeGreaterThanOrEqual(provider.getBoundingClientRect().bottom - 1)
    for (const select of [provider, protocol]) {
      expect(select.getBoundingClientRect().width).toBeGreaterThanOrEqual(formContent - 2)
    }
    // 底部按钮：保存配置整行、测试连接与取消都可点
    const save = buttonByText('保存配置')!
    const test = buttonByText('测试连接')!
    const cancel = buttonByText('取消')!
    expect(save.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(save.getBoundingClientRect().width).toBeGreaterThanOrEqual(formContent - 2)
    expect(test.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(cancel.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(save.getBoundingClientRect().right).toBeLessThanOrEqual(390)
    expect(test.getBoundingClientRect().right).toBeLessThanOrEqual(390)
    expect(cancel.getBoundingClientRect().right).toBeLessThanOrEqual(390)

    // 选择「编辑」已有模型：高级设置里的并排字段也改为单列
    await act(async () => cancel.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-model-form')).toBeNull())
    await act(async () => buttonByLabel('编辑「DeepSeek V4 Flash」')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-model-form h3')?.textContent).toBe('编辑：DeepSeek V4 Flash'))
    const advancedToggle = host!.querySelector<HTMLButtonElement>('[data-model-advanced-settings] > button')!
    expect(advancedToggle.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    await act(async () => advancedToggle.click())
    const temperature = host!.querySelector<HTMLInputElement>('input[aria-label="温度"]')!
    const maxTokens = host!.querySelector<HTMLInputElement>('input[aria-label="最大输出 Tokens"]')!
    expect(maxTokens.getBoundingClientRect().top).toBeGreaterThanOrEqual(temperature.getBoundingClientRect().bottom - 1)
    const advancedGrid = temperature.parentElement!.parentElement!
    expect(temperature.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentBoxWidth(advancedGrid) - 2)
    expect(maxTokens.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentBoxWidth(advancedGrid) - 2)
    expectFitsHorizontally(inner(), '编辑模型表单（高级设置展开）')
    expectTouchControls(inner(), '编辑模型表单（高级设置展开）')
  })

  it('模型编辑表单：测试连接失败结果卡不溢出、按钮可点；改通后可保存返回列表', async () => {
    await mountShell(390, 'llm')
    await vi.waitFor(() => expect(host!.querySelectorAll('.stage-set-model')).toHaveLength(2))
    await act(async () => buttonByLabel('编辑「DeepSeek V4 Flash」')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-model-form')).not.toBeNull())

    // 模型名「获取模型列表」→ 候选列表不溢出、选项 ≥44px、可选中回填
    const refresh = buttonByLabel('获取模型列表')!
    expect(refresh.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(refresh.getBoundingClientRect().width).toBeGreaterThanOrEqual(44)
    await act(async () => refresh.click())
    await vi.waitFor(() => expect(host!.querySelector('ul[role="listbox"] li[role="option"]')).not.toBeNull())
    const option = host!.querySelector<HTMLElement>('ul[role="listbox"] li[role="option"]')!
    expect(option.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    expectFitsHorizontally(inner(), '模型候选列表')
    await act(async () => option.click())
    expect(host!.querySelector<HTMLInputElement>('input[role="combobox"]')!.value).toBe('gpt-4o-mini-very-long-model-identifier-with-suffix-2026-12')

    // 测试连接失败 → 结果卡 + 详情可展开且不溢出
    await act(async () => buttonByText('测试连接')!.click())
    await vi.waitFor(() => expect(host!.querySelector('[data-connection-test="failed"]')).not.toBeNull())
    const result = host!.querySelector<HTMLElement>('[data-connection-test="failed"]')!
    expect(result.textContent).toContain('API Key 不可用')
    expect(result.getBoundingClientRect().right).toBeLessThanOrEqual(390)
    expectFitsHorizontally(inner(), '测试连接失败结果卡')
    expectTouchControls(inner(), '测试连接失败结果卡')
    const summary = result.querySelector<HTMLElement>('summary')!
    expect(summary.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    await act(async () => summary.click())
    const values = [...result.querySelectorAll<HTMLElement>('dd')]
    expect(values.length).toBe(2)
    for (const value of values) expect(value.getBoundingClientRect().right).toBeLessThanOrEqual(result.getBoundingClientRect().right + 1)
    expectFitsHorizontally(inner(), '测试连接详情展开')

    // 失败时保存会先测试并停在 blocked：出现「改一下再试」/「仍然保存」
    await act(async () => buttonByText('保存配置')!.click())
    await vi.waitFor(() => expect(buttonByText('仍然保存')).toBeTruthy())
    expect(buttonByText('改一下再试')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    expect(buttonByText('仍然保存')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    expectFitsHorizontally(inner(), '保存失败后的操作按钮')
    // 测试连接成功后可保存并回到列表
    testConnection.mockImplementation(async () => ({ success: true }))
    await act(async () => buttonByText('测试连接')!.click())
    await vi.waitFor(() => expect(host!.querySelector('[data-connection-test="failed"]')).toBeNull())
    await act(async () => buttonByText('测试连接')!.click())
    await vi.waitFor(() => expect(host!.querySelector('[data-connection-test="passed"]')).not.toBeNull())
    await act(async () => buttonByText('保存配置')!.click())
    await vi.waitFor(() => expect(saveModel).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(host!.querySelector('.pk-model-form')).toBeNull())
    await vi.waitFor(() => expect(host!.textContent).toContain('已连通'))
    expectNoOverflow(host!.querySelector('.stage-set-body'), '保存后列表')
    expectFitsHorizontally(inner(), '保存后列表')
  })

  it('模型删除确认：更多菜单与确认框在 390px 内不溢出、菜单项与确认按钮 ≥44px', async () => {
    await mountShell(390, 'llm')
    await vi.waitFor(() => expect(host!.querySelectorAll('.stage-set-model')).toHaveLength(2))
    const longName = LONG.name
    await act(async () => buttonByLabel(`「${longName}」更多操作`)!.click())
    const menu = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('[role="menu"]')
      expect(found).not.toBeNull()
      return found!
    })
    const menuRect = menu.getBoundingClientRect()
    expect(menuRect.left).toBeGreaterThanOrEqual(0)
    expect(menuRect.right).toBeLessThanOrEqual(391)
    const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    expect(items.map(item => item.textContent)).toEqual(['设为默认', '删除模型…'])
    for (const item of items) expect(item.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    await act(async () => items.find(item => item.textContent?.includes('删除模型'))!.click())
    const dialog = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(node => node.querySelector('h2')?.textContent?.startsWith(`删除「${longName.slice(0, 6)}`))
      expect(found).toBeTruthy()
      return found!
    })
    const dialogRect = dialog.getBoundingClientRect()
    expect(dialogRect.left).toBeGreaterThanOrEqual(0)
    expect(dialogRect.right).toBeLessThanOrEqual(391)
    expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth + 1)
    const footButtons = [...dialog.querySelectorAll<HTMLButtonElement>('.pi-dialog-foot button')]
    expect(footButtons.length).toBe(2)
    for (const button of footButtons) {
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
      expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth + 1)
    }
    await act(async () => footButtons.find(button => button.textContent === '取消')!.click())
    await vi.waitFor(() => expect([...document.querySelectorAll('[role="dialog"]')].some(node => node.textContent?.includes(`删除「${longName.slice(0, 6)}`))).toBe(false))

    // InkPrompt 确认框（全局纸墨浮层，不在 StageShell 根内）在窄屏同样不溢出、按钮 ≥44px
    let confirmed: Promise<boolean> | undefined
    await act(async () => { confirmed = confirmAction('确认框正文：用于验证窄屏弹层按钮尺寸。', { title: '确认操作' }) })
    const prompt = await vi.waitFor(() => {
      const found = document.querySelector<HTMLElement>('.pi-dialog--prompt')
      expect(found).not.toBeNull()
      return found!
    })
    const promptRect = prompt.getBoundingClientRect()
    expect(promptRect.left).toBeGreaterThanOrEqual(0)
    expect(promptRect.right).toBeLessThanOrEqual(391)
    expect(prompt.scrollWidth).toBeLessThanOrEqual(prompt.clientWidth + 1)
    const promptButtons = [...prompt.querySelectorAll<HTMLButtonElement>('.pi-dialog-foot button')]
    expect(promptButtons.length).toBe(2)
    for (const button of promptButtons) expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    await act(async () => promptButtons.find(button => button.textContent === '取消')!.click())
    await vi.waitFor(() => expect(document.querySelector('.pi-dialog--prompt')).toBeNull())
    await expect(Promise.race([confirmed, new Promise(resolve => setTimeout(() => resolve('pending'), 1000))])).resolves.toBe(false)
  })

  it('外观、分工模型、网络代理、提示词、Skills、备份与关于：逐页关键交互可点且保持单列', async () => {
    await mountShell(390, 'appearance')
    const contentWidth = () => contentBoxWidth(inner())

    // 外观：主题两张等宽卡片、语言/字体下拉全宽、开关在右侧且命中区 ≥44、缩放按钮可点
    const themes = [...host!.querySelectorAll<HTMLButtonElement>('.stage-set-theme')]
    expect(themes).toHaveLength(2)
    const themeRects = themes.map(theme => theme.getBoundingClientRect())
    expect(themeRects[0].width).toBeGreaterThanOrEqual((contentWidth() - 10) / 2 - 2)
    expect(themeRects[1].top).toBeCloseTo(themeRects[0].top, 0)
    for (const theme of themes) expect(theme.getBoundingClientRect().height).toBeGreaterThanOrEqual(60)
    const language = inner().querySelector<HTMLSelectElement>('select')!
    expect(language.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth() - 2)
    expect(language.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    const switches = [...host!.querySelectorAll<HTMLElement>('.stage-set-rows .stage-set-row')].filter(row => row.querySelector('.pi-switch'))
    expect(switches.length).toBeGreaterThanOrEqual(2)
    for (const row of switches) {
      const sw = row.querySelector<HTMLElement>('.pi-check')!
      expect(sw.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
      expect(sw.getBoundingClientRect().right).toBeLessThanOrEqual(row.getBoundingClientRect().right + 1)
    }
    // 主题单选卡选中态（浅色默认选中、深色未选中），卡片可点（role=radio）
    expect(themes[0].getAttribute('aria-checked')).toBe('true')
    expect(themes[1].getAttribute('aria-checked')).toBe('false')
    expect(themes.every(theme => theme.getAttribute('role') === 'radio' && !theme.disabled)).toBe(true)
    for (const button of [...host!.querySelectorAll<HTMLButtonElement>('.stage-set-zoom button')]) {
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    }
    expectFitsHorizontally(inner(), '外观')
    expectTouchControls(inner(), '外观')

    // 分工模型：每行下拉占满宽度并纵向堆叠
    await switchPage('stage-models', '分工模型')
    const stageSelects = [...host!.querySelectorAll<HTMLSelectElement>('[data-stage] select')]
    expect(stageSelects).toHaveLength(5)
    for (const select of stageSelects) {
      expect(select.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth() - 2)
      expect(select.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    }
    expectFitsHorizontally(inner(), '分工模型')

    // 网络代理：打开开关后三个字段单列全宽，保存按钮整行可点并给出已保存
    await switchPage('proxy', '网络代理')
    await act(async () => host!.querySelector<HTMLElement>('.stage-set-row .pi-check')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-form')).not.toBeNull())
    const proxyFields = [...host!.querySelectorAll<HTMLElement>('.stage-set-form .stage-set-field')]
    expect(proxyFields).toHaveLength(3)
    for (let i = 1; i < proxyFields.length; i += 1) {
      expect(proxyFields[i].getBoundingClientRect().top).toBeGreaterThanOrEqual(proxyFields[i - 1].getBoundingClientRect().bottom - 1)
    }
    for (const field of proxyFields) {
      expect(field.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth() - 2)
      const control = field.querySelector<HTMLElement>('input, select')!
      expect(control.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    }
    expectFitsHorizontally(inner(), '网络代理')
    expectTouchControls(inner(), '网络代理')
    const saveProxy = buttonByText('保存代理设置')!
    expect(saveProxy.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth() - 2)
    expect(saveProxy.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    await act(async () => saveProxy.click())
    await vi.waitFor(() => expect(host!.textContent).toContain('已保存'))
    expect(invoke).toHaveBeenCalledWith('config:set', expect.objectContaining({ proxy: expect.objectContaining({ enabled: true }) }))

    // 提示词：语言选择单列；展开模板后文本域与保存/恢复按钮全宽可点、变量 chip ≥44
    await switchPage('prompts', '提示词模板')
    await vi.waitFor(() => expect(host!.querySelectorAll('.pk-prompt-item').length).toBeGreaterThan(3))
    const langBox = host!.querySelector<HTMLElement>('.pk-prompt-lang')!
    const lang = langBox.querySelector<HTMLSelectElement>('select')!
    expect(lang.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentBoxWidth(langBox) - 2)
    await act(async () => host!.querySelector<HTMLButtonElement>('.pk-prompt-item-head')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-prompt-item-body')).not.toBeNull())
    const textareas = [...host!.querySelectorAll<HTMLTextAreaElement>('.pk-prompt-item-body textarea')]
    expect(textareas).toHaveLength(2)
    for (const textarea of textareas) {
      expect(textarea.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth() - 30)
      expect(textarea.getBoundingClientRect().height).toBeGreaterThanOrEqual(80)
    }
    const promptActions = [...host!.querySelectorAll<HTMLButtonElement>('.pk-prompt-actions button')]
    expect(promptActions.map(button => button.textContent?.trim())).toEqual(['保存到全局', '保存到项目', '恢复默认'])
    for (const button of promptActions) {
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
      expect(button.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth() - 30)
    }
    const chips = [...host!.querySelectorAll<HTMLButtonElement>('.pk-prompt-vars button')]
    expect(chips.length).toBeGreaterThan(0)
    for (const chip of chips) expect(chip.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    expectFitsHorizontally(inner(), '提示词（展开模板）')
    expectTouchControls(inner(), '提示词（展开模板）')

    // 写作 Skills：本机导入两按钮并排各占一半、GitHub 输入与检查按钮全宽、阶段绑定四行单列
    await switchPage('skills', '写作 Skills')
    await vi.waitFor(() => expect(host!.querySelector('.pk-skill-local')).not.toBeNull())
    const localButtons = [...host!.querySelectorAll<HTMLButtonElement>('.pk-skill-local-actions button')]
    expect(localButtons.map(button => button.textContent?.trim())).toEqual(['选择文件夹', '选择文件'])
    for (const button of localButtons) {
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
      expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(390)
    }
    const githubInput = host!.querySelector<HTMLInputElement>('input[aria-label="GitHub Skill 地址"]')!
    const inspect = buttonByText('只读检查')!
    const githubContent = contentBoxWidth(host!.querySelector<HTMLElement>('.pk-skill-github')!)
    expect(githubInput.getBoundingClientRect().width).toBeGreaterThanOrEqual(githubContent - 2)
    expect(inspect.getBoundingClientRect().width).toBeGreaterThanOrEqual(githubContent - 2)
    expect(inspect.getBoundingClientRect().top).toBeGreaterThanOrEqual(githubInput.getBoundingClientRect().bottom - 1)
    const bindingSelects = [...host!.querySelectorAll<HTMLSelectElement>('.pk-skill-bindings select')]
    expect(bindingSelects).toHaveLength(4)
    for (let i = 1; i < bindingSelects.length; i += 1) {
      expect(bindingSelects[i].getBoundingClientRect().top).toBeGreaterThanOrEqual(bindingSelects[i - 1].getBoundingClientRect().bottom - 1)
    }
    for (const select of bindingSelects) expect(select.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth() - 2)
    await vi.waitFor(() => expect(host!.querySelectorAll('.pk-skill-card').length).toBeGreaterThan(0))
    expectFitsHorizontally(inner(), '写作 Skills')
    expectTouchControls(inner(), '写作 Skills')

    // 项目备份：表单单列、按钮整行、文字长串（URL/哈希）不撑破
    await switchPage('backup', '项目备份')
    await vi.waitFor(() => expect(host!.querySelector('[data-testid="project-backup-panel"]')).not.toBeNull())
    const backup = host!.querySelector<HTMLElement>('[data-testid="project-backup-panel"]')!
    const backupInputs = [...backup.querySelectorAll<HTMLInputElement>('#backup-endpoint, #backup-username, #backup-secret, #backup-cloud-book')]
    expect(backupInputs).toHaveLength(4)
    for (let i = 1; i < backupInputs.length; i += 1) {
      expect(backupInputs[i].getBoundingClientRect().top).toBeGreaterThanOrEqual(backupInputs[i - 1].getBoundingClientRect().bottom - 1)
    }
    for (const input of backupInputs) expect(input.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentWidth() - 34)
    const backupButtons = [...backup.querySelectorAll<HTMLButtonElement>('.pi-btn')]
    expect(backupButtons.length).toBeGreaterThanOrEqual(3)
    for (const button of backupButtons) {
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
      expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(390)
    }
    expectFitsHorizontally(inner(), '项目备份')
    expectTouchControls(inner(), '项目备份')

    // 关于与更新：更新卡按钮全宽、星级条与参与改进计划行不溢出
    await switchPage('about', '关于与更新')
    await vi.waitFor(() => expect(host!.querySelector('.stage-update')).not.toBeNull())
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-inner')?.textContent).toContain('参与软件改进计划'))
    const updateButtons = [...host!.querySelectorAll<HTMLButtonElement>('.stage-update button, .stage-update-settings > .stage-set-row button')]
    expect(updateButtons.length).toBeGreaterThan(2)
    for (const button of updateButtons) expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(host!.querySelector('.star-strip')).not.toBeNull()
    expectFitsHorizontally(inner(), '关于与更新')
    expectTouchControls(inner(), '关于与更新')
  })

  it('空状态、未选默认、检索模型表单、参与计划明细与 Skill 预览卡：390px 下不溢出且可点', async () => {
    useLLMStore.setState({ defaultModelId: null, defaultEmbeddingModelId: null, defaultRerankModelId: null })
    await mountShell(390, 'llm')
    await vi.waitFor(() => expect(host!.querySelectorAll('.stage-set-model')).toHaveLength(2))
    // 未选默认：每张卡都露出「设为默认」次按钮，操作区仍是独立一行
    for (const card of host!.querySelectorAll<HTMLElement>('.stage-set-model')) {
      const actions = [...card.querySelectorAll<HTMLButtonElement>('.stage-set-model-actions button')]
      expect(actions.length).toBe(3)
      expect(actions[0].textContent?.trim()).toBe('设为默认')
      expect(actions[0].getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    }
    expectFitsHorizontally(inner(), '未选默认的模型列表')
    expectTouchControls(inner(), '未选默认的模型列表')

    // 空模型：空状态与整行主按钮
    await act(async () => useLLMStore.setState({ models: [BGE, RERANK], defaultModelId: null }))
    await vi.waitFor(() => expect(inner().querySelector('.pi-empty')).not.toBeNull())
    const emptyAdd = buttonByText('添加模型')!
    expect(emptyAdd.getBoundingClientRect().height).toBeGreaterThanOrEqual(48)
    expect(emptyAdd.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentBoxWidth(inner().querySelector<HTMLElement>('.pi-empty')!) - 2)
    expectFitsHorizontally(inner(), 'AI 模型空状态')
    expectTouchControls(inner(), 'AI 模型空状态')

    // 检索模型页：未配置检索的 Notice、重排展开、检索模型编辑表单（向量化高级参数 3 列改单列）
    useLLMStore.setState({ models: [LONG, BGE, RERANK], defaultModelId: 'long', defaultEmbeddingModelId: null, defaultRerankModelId: null })
    await switchPage('embedding', '检索模型')
    await vi.waitFor(() => expect(inner().querySelector('.pi-notice')).not.toBeNull())
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-rerank')).not.toBeNull())
    expectFitsHorizontally(inner(), '检索模型（未配置检索）')
    expectTouchControls(inner(), '检索模型（未配置检索）')
    await act(async () => host!.querySelector<HTMLButtonElement>('.stage-set-rerank-head')!.click())
    await vi.waitFor(() => expect(buttonByText('添加重排模型')).toBeTruthy())
    expect(buttonByText('添加重排模型')!.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentBoxWidth(inner()) - 30)
    expectFitsHorizontally(inner(), '重排展开')
    expectTouchControls(inner(), '重排展开')
    await act(async () => buttonByLabel('编辑「BGE M3」')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-model-form h3')?.textContent).toBe('编辑：BGE M3'))
    const embedInputs = [...host!.querySelectorAll<HTMLInputElement>('.pk-model-form .grid-cols-3 input')]
    expect(embedInputs).toHaveLength(3)
    const embedGrid = embedInputs[0].parentElement!.parentElement!
    for (let index = 1; index < embedInputs.length; index += 1) {
      expect(embedInputs[index].getBoundingClientRect().top).toBeGreaterThanOrEqual(embedInputs[index - 1].getBoundingClientRect().bottom - 1)
    }
    for (const input of embedInputs) {
      expect(input.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentBoxWidth(embedGrid) - 2)
    }
    const lowVram = buttonByText('应用低显存推荐')!
    expect(lowVram.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expectFitsHorizontally(inner(), '检索模型编辑表单')
    expectTouchControls(inner(), '检索模型编辑表单')
    await act(async () => buttonByText('取消')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-model-form')).toBeNull())

    // 关于页：展开参与改进计划的发送内容明细（等宽 JSON 字段不撑破页面）
    await switchPage('about', '关于与更新')
    await vi.waitFor(() => expect(buttonByText('查看详细内容')).toBeTruthy())
    await act(async () => buttonByText('查看详细内容')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.usage-stats-contents')).not.toBeNull())
    expect(host!.querySelectorAll('.usage-stats-report').length).toBeGreaterThan(0)
    expectFitsHorizontally(inner(), '参与改进计划明细展开')
    expectTouchControls(inner(), '参与改进计划明细展开')

    // 写作 Skills：本机选择后的预览卡（长英文说明换行、确认安装按钮整行）
    invoke.mockImplementation(async (channel: string) => channel === 'skills:pick-local'
      ? { success: true, cancelled: false, inspection: LOCAL_SKILL_INSPECTION }
      : ipcReply(channel))
    await switchPage('skills', '写作 Skills')
    await vi.waitFor(() => expect(buttonByText('选择文件夹')).toBeTruthy())
    await act(async () => buttonByText('选择文件夹')!.click())
    await vi.waitFor(() => expect(host!.querySelector('.pk-skill-candidate')).not.toBeNull())
    const candidate = host!.querySelector<HTMLElement>('.pk-skill-candidate')!
    const install = candidate.querySelector<HTMLButtonElement>('.pi-btn--primary')!
    expect(install.getBoundingClientRect().height).toBeGreaterThanOrEqual(44)
    expect(install.getBoundingClientRect().width).toBeGreaterThanOrEqual(contentBoxWidth(candidate) - 2)
    expect(install.getBoundingClientRect().top).toBeGreaterThanOrEqual(candidate.querySelector('.pk-skill-candidate-row > div')!.getBoundingClientRect().bottom - 1)
    expectFitsHorizontally(inner(), 'Skill 预览卡')
    expectTouchControls(inner(), 'Skill 预览卡')
  })

  it('英文界面 390px：全部 9 个子页不横向溢出、按钮不截断文字且控件 ≥44px', async () => {
    useLocaleStore.setState({ locale: 'en-US' })
    await mountShell(390, 'llm')
    const waits: Record<string, () => Promise<void> | void> = {
      llm: async () => { await vi.waitFor(() => expect(host!.querySelectorAll('.stage-set-model')).toHaveLength(2)) },
      embedding: async () => {
        await vi.waitFor(() => expect(host!.querySelector('.stage-set-rerank')).not.toBeNull())
        await vi.waitFor(() => expect(inner().querySelectorAll('.stage-set-rows').length).toBeGreaterThan(0))
      },
      appearance: () => { expect(host!.querySelectorAll('.stage-set-theme')).toHaveLength(2) },
      'stage-models': () => { expect(host!.querySelectorAll('[data-stage]')).toHaveLength(5) },
      proxy: () => { expect(inner().querySelector('[role="switch"]')).not.toBeNull() },
      prompts: async () => { await vi.waitFor(() => expect(host!.querySelectorAll('.pk-prompt-item').length).toBeGreaterThan(3)) },
      skills: async () => {
        await vi.waitFor(() => expect(host!.querySelector('.pk-skill-local')).not.toBeNull())
        await vi.waitFor(() => expect(host!.querySelectorAll('.pk-skill-card').length).toBeGreaterThan(0))
      },
      backup: () => { expect(host!.querySelector('[data-testid="project-backup-panel"]')).not.toBeNull() },
      about: async () => {
        await vi.waitFor(() => expect(host!.querySelector('.stage-update')).not.toBeNull())
        await vi.waitFor(() => expect(inner().querySelectorAll('.stage-set-row [role="switch"]').length).toBeGreaterThan(0))
      },
    }
    for (const spec of SETTINGS_PAGES) {
      await switchPage(spec.id, spec.name[1])
      await waits[spec.id]?.()
      const label = `${spec.id}（${spec.name[1]}）`
      const scope = inner()
      expectNoOverflow(host!.querySelector('.stage-settings'), label)
      expectNoOverflow(host!.querySelector('.stage-set-body'), label)
      expectNoOverflow(scope, label)
      expectFitsHorizontally(scope, label)
      expectTouchControls(scope, label)
    }
  })

  it('桌面宽度 1280px：不写 data-mobile，移动设置样式不生效，设置页保持桌面布局', async () => {
    await mountShell(1280, 'llm')
    await vi.waitFor(() => expect(host!.querySelectorAll('.stage-set-model')).toHaveLength(2))
    const shell = host!.querySelector<HTMLElement>('.stage-shell')!
    expect(shell.dataset.mobile).toBeUndefined()
    expect(host!.querySelector('.pk-m-topbar')).toBeNull()
    expect(host!.querySelector('.pk-m-bottomnav')).toBeNull()

    const settings = host!.querySelector<HTMLElement>('.stage-settings')!
    const nav = host!.querySelector<HTMLElement>('.stage-set-nav')!
    const body = host!.querySelector<HTMLElement>('.stage-set-body')!
    const scope = inner()
    const pages = host!.querySelector<HTMLElement>('.stage-set-pages')!
    expect(getComputedStyle(settings).display).toBe('grid')
    expect(Math.round(nav.getBoundingClientRect().width)).toBe(232)
    expect(Math.round(body.getBoundingClientRect().left)).toBe(Math.round(nav.getBoundingClientRect().right))
    expect(getComputedStyle(pages).display).toBe('none')
    const group = host!.querySelector<HTMLElement>('.stage-set-group')!
    expect(getComputedStyle(group).display).toBe('flex')
    expect(getComputedStyle(scope).paddingLeft).toBe('48px')
    expect(getComputedStyle(scope).paddingTop).toBe('48px')

    const card = host!.querySelector<HTMLElement>('.stage-set-model')!
    expect(getComputedStyle(card).display).toBe('flex')
    expect(getComputedStyle(card).flexWrap).toBe('nowrap')
    const actions = host!.querySelector<HTMLElement>('.stage-set-model-actions')!
    expect(getComputedStyle(actions).display).toBe('contents')
    const edit = buttonByLabel('编辑「DeepSeek V4 Flash」')!
    expect(Math.round(edit.getBoundingClientRect().height)).toBe(28)
    const add = buttonByText('添加模型')!
    expect(Math.round(add.getBoundingClientRect().height)).toBe(36)

    // 外观页桌面仍是：136px 主题卡两张并排、32×18 开关、侧栏链接可切换
    await act(async () => host!.querySelector<HTMLButtonElement>('.stage-set-link[aria-current]')!.click())
    const appearanceLink = [...host!.querySelectorAll<HTMLButtonElement>('.stage-set-link')].find(link => link.textContent?.trim() === '外观')!
    await act(async () => appearanceLink.click())
    await vi.waitFor(() => expect(host!.querySelector('.stage-set-title')?.textContent).toBe('外观'))
    const themes = [...host!.querySelectorAll<HTMLElement>('.stage-set-theme')]
    expect(themes).toHaveLength(2)
    for (const theme of themes) expect(Math.round(theme.getBoundingClientRect().width)).toBe(136)
    expect(getComputedStyle(host!.querySelector<HTMLElement>('.stage-set-themes')!).display).toBe('flex')
    const sw = host!.querySelector<HTMLElement>('.pi-switch')!
    expect(Math.round(sw.getBoundingClientRect().width)).toBe(32)
    expect(Math.round(sw.getBoundingClientRect().height)).toBe(18)
    const row = host!.querySelector<HTMLElement>('.stage-set-row')!
    expect(getComputedStyle(row).alignItems).toBe('center')
    const rowSelect = host!.querySelector<HTMLElement>('.stage-set-row-ctl .stage-select')!
    expect(Math.round(rowSelect.getBoundingClientRect().width)).toBe(240)
  })
})
