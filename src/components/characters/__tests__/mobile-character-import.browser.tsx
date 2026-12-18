/* eslint-disable react-refresh/only-export-components -- 测试文件内的本地订阅组件无需 Fast Refresh */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../../stage/stage.css'
import '../../../styles/mobile.css'
import '../../../styles/mobile-tools.css'
import type { CharacterProposalBatch } from '../../../shared/character-proposal'
import type { StepExecutor, WorkflowDefinition } from '../../../stores/workflow-store'
import type { ModelProfile, ProjectData } from '../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { useDraftStore } from '../../../stores/draft-store'
import { useEditorStore } from '../../../stores/editor-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useStageStore } from '../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { CharacterCardImportButton } from '../CharacterCardImportButton'
import { CharacterProposalSelectionPanel } from '../CharacterProposalSelectionPanel'
import { RunCard } from '../../stage/run/RunCard'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useDraftStore, useEditorStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore, useWorkflowStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const PATH = 'C:\\novels\\paste-mobile'
const SESSION = Object.freeze({ projectId: 'paste-mobile', leaseId: 'lease-1', projectPath: PATH })
const PROJECT = {
  id: 'paste-mobile', sessionLease: 'lease-1', name: '雾港', path: PATH,
  novelConfig: { writingLanguage: 'zh-CN', totalChapters: 12, genre: '悬疑' }, characterStates: '', createdAt: '', updatedAt: '',
} as unknown as ProjectData
const MODEL = {
  id: 'flash', name: 'Test model', modelName: 'test-model', provider: 'deepseek', protocol: 'openai', apiKey: 'k',
  baseUrl: 'https://example.invalid/v1', temperature: 0.7, maxTokens: 4096, purposes: ['generation'],
} as unknown as ModelProfile
const HANDLE = { projectId: SESSION.projectId, epoch: 'epoch-1', rootActionId: 'root-1', runId: 'run-1' }
const ORIGINAL_START_WORKFLOW = useWorkflowStore.getState().startWorkflow

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let filesResult: () => Promise<unknown>
let startWorkflow: ReturnType<typeof vi.fn>

function makeWorkflow(batchCapture: (choices: unknown) => void): WorkflowDefinition {
  const batch: CharacterProposalBatch = {
    proposalBatchId: 'cpb-planning', revision: 1, status: 'pending-approval',
    source: { kind: 'generation', inputKind: 'planning-material', handle: HANDLE, artifacts: [{ artifactId: 'a', revision: 1, textHash: 'h' }] },
    items: [
      {
        selectionKey: 'cand-1', sourceId: 'material:0',
        fields: { name: '林舟', role: 'protagonist', background: '旧港调查员，左手有旧伤。' },
        relationships: [{ targetName: '沈砚', relation: '师徒' }],
        resolution: { status: 'unresolved', candidateIds: [] },
      },
      {
        selectionKey: 'cand-2', sourceId: 'material:0',
        fields: { name: '沈砚', role: 'supporting', background: '守塔人，三十年前沉船事件的知情者。' },
        relationships: [],
        resolution: { status: 'unresolved', candidateIds: [] },
      },
    ],
  }
  const proposeStep: StepExecutor = async (_step, context) => {
    context.data.characterProposalBatch = structuredClone(batch)
    return '解析出 2 个角色候选'
  }
  const confirmStep: StepExecutor = async (_step, context) => {
    batchCapture(context.data.characterProposalChoices)
    return '确认采用'
  }
  return {
    type: 'post_process', title: '从创作资料提取角色卡', projectPath: PATH, projectSession: SESSION, uiLocale: 'zh-CN',
    steps: [
      { name: { key: 'chapter.draft' }, executor: proposeStep },
      { name: { key: 'chapter.draft' }, requiresConfirmation: true, executor: confirmStep },
    ],
  } as unknown as WorkflowDefinition
}

function ipcReply(channel: string): unknown {
  if (channel === 'character-identity:read') {
    return {
      revision: 1,
      characters: [{ characterId: 'shen', retired: false, revision: 1, fields: { name: '沈砚', role: 'supporting' }, provenance: {} }],
      aliases: [], relationships: [],
    }
  }
  if (channel === 'skills:list-user') return []
  if (channel === 'fs:check-exists') return false
  return { success: true }
}

async function mount(node: ReactNode, { width = 390, height = 844, mobile = true }: { width?: number; height?: number; mobile?: boolean } = {}) {
  await page.viewport(width, height)
  host = document.createElement('div')
  host.className = mobile ? 'paper-ink stage-shell' : 'paper-ink'
  if (mobile) host.dataset.mobile = 'true'
  host.style.cssText = `width:${width}px;height:${height}px;display:flex;flex-direction:column;overflow:hidden;`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
}

async function unmount() {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.querySelectorAll('.pk-m-sheet-scrim').forEach(node => node.remove())
  document.getElementById('ai-novel-ink-overlay')?.remove()
}

const q = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = host ?? document) => scope.querySelector<T>(selector)
const qa = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = host ?? document) => [...scope.querySelectorAll<T>(selector)]
const isVisible = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden'
const buttonByText = (scope: ParentNode, text: string) => qa<HTMLButtonElement>('button', scope).find(button => button.textContent?.trim() === text)

async function click(element: Element | null | undefined) {
  expect(element, '要点击的元素存在').toBeTruthy()
  await act(async () => { (element as HTMLElement).click() })
}

async function fill(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null | undefined, value: string) {
  expect(element, '要填写的控件存在').toBeTruthy()
  await act(async () => {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value)
    element!.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

async function pressEscape(target: EventTarget) {
  await act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
}

function expectNoOverflow(scope: HTMLElement, label: string) {
  expect(scope.scrollWidth, `${label} 不横向溢出`).toBeLessThanOrEqual(scope.clientWidth + 1)
  const box = scope.getBoundingClientRect()
  const offenders = qa<HTMLElement>('*', scope)
    .filter(node => isVisible(node) && !node.closest('.stage-visually-hidden'))
    .filter(node => {
      const rect = node.getBoundingClientRect()
      return rect.width > 0 && (rect.left < box.left - 0.5 || rect.right > box.right + 0.5)
    })
    .map(node => `${node.tagName.toLowerCase()}.${String(node.className).slice(0, 36)}`)
  expect(offenders, `${label} 内元素不越界`).toEqual([])
}

function expectTouch(scope: HTMLElement, label: string) {
  const controls = qa<HTMLElement>('button, input:not([type="checkbox"]):not([type="radio"]), select, textarea', scope)
    .filter(control => isVisible(control) && !control.closest('.stage-visually-hidden'))
  expect(controls.length, `${label} 有控件`).toBeGreaterThan(0)
  for (const control of controls) {
    const rect = control.getBoundingClientRect()
    const name = (control.getAttribute('aria-label') ?? control.textContent ?? control.getAttribute('placeholder') ?? control.tagName).trim().slice(0, 28)
    expect(rect.height, `${label} 控件高度 ≥44：${name}`).toBeGreaterThanOrEqual(43.5)
  }
}

beforeEach(() => {
  filesResult = async () => [{ grantId: 'grant-1', displayName: '角色资料.txt' }]
  startWorkflow = vi.fn(async () => 'run-1')
  invoke = vi.fn(async (channel: string) => {
    if (channel === 'dialog:select-knowledge-files') return filesResult()
    if (channel === 'fs:grant-read-file') return { success: true, content: '姓名：沈砚\n背景：守塔人，知道沉船旧事。' }
    return ipcReply(channel)
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })
  setActiveProjectSessionContext(SESSION)
  useProjectStore.setState({ currentProject: PROJECT } as never)
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  useLLMStore.setState({ models: [MODEL], defaultModelId: MODEL.id, stageModelIds: {} } as never)
  useWorkflowStore.setState({
    activeRuns: [], history: [], waitingRuns: {}, globalLogs: [], startWorkflow, addLog: vi.fn(), getResourceConflict: () => null,
  } as never)
  useStageStore.setState({ sheet: null } as never)
  useDraftStore.setState({ draftsByChapter: {}, dataProjectSession: null, loading: false })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  await unmount()
  setActiveProjectSessionContext(null)
  Reflect.deleteProperty(window, 'aiNovelAPI')
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

describe('D3-4j 角色卡导入移动全流程（CharacterCardImportButton，390px）', () => {
  it('粘贴/选文件 → 同意发送（模型与端点）→ 返回保留 → 发送解析工作流；空态禁用、无模型错误与未完成错误在抽屉内可读，无溢出触控 ≥44', async () => {
    await mount(<CharacterCardImportButton projectKey={PATH} />)
    const trigger = buttonByText(host!, '粘贴 / 导入角色卡')!
    expect(trigger.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    await click(trigger)
    const sheet = await vi.waitFor(() => {
      const found = q<HTMLElement>('.pk-m-sheet.pk-m-cast-import-sheet')
      expect(found).not.toBeNull()
      return found!
    })
    expect(q('.pi-dialog')).toBeNull()
    expect(sheet.getAttribute('role')).toBe('dialog')
    expect(sheet.getAttribute('aria-modal')).toBe('true')
    expect(sheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('粘贴 / 导入角色卡')
    expect(sheet.querySelector('.pk-m-sheet-sub')?.textContent).toBe('第 1 步，共 2 步 · 粘贴或选择资料')
    expect(sheet.textContent).toContain('AI 提取后由你预览确认，不会自动保存')
    expect(sheet.querySelector('.pk-m-cast-import-body .cast-import-description')).not.toBeNull()
    const textarea = sheet.querySelector<HTMLTextAreaElement>('textarea.cast-import-source')!
    expect(textarea.getAttribute('aria-label')).toBe('角色卡全文')
    expect(textarea.value).toBe('')
    // 空态：未填全文也未选文件，提取按钮禁用
    expect(buttonByText(sheet, 'AI 提取并预览')?.disabled).toBe(true)
    await vi.waitFor(() => expect(Math.round(sheet.getBoundingClientRect().bottom)).toBe(844))
    const sheetRect = sheet.getBoundingClientRect()
    expect(sheetRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(sheetRect.right).toBeLessThanOrEqual(390.5)
    expect(sheetRect.bottom).toBeLessThanOrEqual(844.5)
    expectNoOverflow(sheet, '导入抽屉')
    expectNoOverflow(sheet.querySelector<HTMLElement>('.pk-m-cast-import-body')!, '导入抽屉 body')
    expectTouch(sheet, '导入抽屉')

    // 粘贴全文 → 选文件走原 dialog:select-knowledge-files + fs:grant-read-file；文件名换行不溢出
    await fill(textarea, '姓名：林舟\n背景：旧港调查员')
    expect(buttonByText(sheet, 'AI 提取并预览')?.disabled).toBe(false)
    await click(buttonByText(sheet, '选择文件'))
    await vi.waitFor(() => expect(sheet.querySelector('.cast-import-names')?.textContent).toBe('角色资料.txt'))
    expect(invoke).toHaveBeenCalledWith('dialog:select-knowledge-files')
    expect(invoke).toHaveBeenCalledWith('fs:grant-read-file', 'grant-1')
    expectNoOverflow(sheet, '已选文件导入抽屉')
    await click(buttonByText(sheet, '清除文件'))
    await vi.waitFor(() => expect(sheet.querySelector('.cast-import-names')).toBeNull())
    await click(buttonByText(sheet, '选择文件'))
    await vi.waitFor(() => expect(sheet.querySelector('.cast-import-names')?.textContent).toBe('角色资料.txt'))

    // 第 2 步：发送前同意（长文本可换行滚动，显示模型名与端点）
    await click(buttonByText(sheet, 'AI 提取并预览'))
    await vi.waitFor(() => expect(sheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('AI 提取角色卡'))
    expect(sheet.querySelector('.pk-m-sheet-sub')?.textContent).toBe('第 2 步，共 2 步 · 发送前确认')
    expect(sheet.querySelector('textarea')).toBeNull()
    const consent = sheet.querySelector('.cast-import-consent')!
    expect(consent.textContent).toContain('Test model (test-model)')
    expect(consent.textContent).toContain('https://example.invalid/v1')
    expect(consent.textContent).toContain('是否发送并提取？')
    expectNoOverflow(sheet, '同意步骤导入抽屉')
    expectTouch(sheet, '同意步骤导入抽屉')
    expect(startWorkflow).not.toHaveBeenCalled()
    // 返回：保留全文与已选文件
    await click(buttonByText(sheet, '返回'))
    await vi.waitFor(() => expect(sheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('粘贴 / 导入角色卡'))
    expect(sheet.querySelector<HTMLTextAreaElement>('textarea.cast-import-source')?.value).toBe('姓名：林舟\n背景：旧港调查员')
    expect(sheet.querySelector('.cast-import-names')?.textContent).toBe('角色资料.txt')

    // 发送并提取 → 创建并启动解析工作流（不 mock workflow 模块，直接断言工作流定义）
    await click(buttonByText(sheet, 'AI 提取并预览'))
    await vi.waitFor(() => expect(buttonByText(sheet, '发送并提取')).toBeTruthy())
    await click(buttonByText(sheet, '发送并提取'))
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    const [workflow, stepByStep] = startWorkflow.mock.calls[0] as [{
      type: string; title: string; generationModelId: string; projectSession: typeof SESSION
      steps: Array<{ name: { key: string }; requiresConfirmation?: boolean }>
    }, boolean]
    expect(stepByStep).toBe(true)
    expect(workflow.type).toBe('post_process')
    expect(workflow.title).toBe('从创作资料提取角色卡')
    expect(workflow.generationModelId).toBe(MODEL.id)
    expect(workflow.projectSession).toMatchObject(SESSION)
    expect(workflow.steps.map(step => step.name.key)).toEqual(['planning.generate-character-candidates', 'planning.confirm-character-cards'])
    expect(workflow.steps[1].requiresConfirmation).toBe(true)
    // startWorkflow 返回的 runId 不在历史（未完成）→ 抽屉重开并显示错误，粘贴与文件保留
    await vi.waitFor(() => expect(q('.pk-m-cast-import-sheet')).not.toBeNull())
    const reopen = q<HTMLElement>('.pk-m-cast-import-sheet')!
    await vi.waitFor(() => expect(reopen.querySelector('.pk-m-cast-import-error')?.textContent).toBe('导入未完成，输入内容已保留；请查看任务详情。'))
    expect(reopen.querySelector<HTMLTextAreaElement>('textarea.cast-import-source')?.value).toBe('姓名：林舟\n背景：旧港调查员')
    expect(reopen.querySelector('.cast-import-names')?.textContent).toBe('角色资料.txt')
    expectNoOverflow(reopen, '未完成错误导入抽屉')

    // 没有可用模型：就地错误提示保留输入，不启动工作流
    await unmount()
    startWorkflow.mockClear()
    useLLMStore.setState({ models: [], defaultModelId: null, stageModelIds: {} } as never)
    await mount(<CharacterCardImportButton projectKey={PATH} />)
    await click(buttonByText(host!, '粘贴 / 导入角色卡'))
    const emptyModelSheet = await vi.waitFor(() => {
      const found = q<HTMLElement>('.pk-m-cast-import-sheet')
      expect(found).not.toBeNull()
      return found!
    })
    await fill(emptyModelSheet.querySelector<HTMLTextAreaElement>('textarea.cast-import-source'), '姓名：林舟')
    await click(buttonByText(emptyModelSheet, 'AI 提取并预览'))
    await vi.waitFor(() => expect(emptyModelSheet.querySelector('.pk-m-cast-import-error')?.textContent).toContain('没有可用模型'))
    expect(emptyModelSheet.querySelector('.pk-m-cast-import-error')?.getAttribute('role')).toBe('alert')
    expect(emptyModelSheet.querySelector<HTMLTextAreaElement>('textarea.cast-import-source')?.value).toBe('姓名：林舟')
    expect(startWorkflow).not.toHaveBeenCalled()
    expectNoOverflow(emptyModelSheet, '无模型错误导入抽屉')
  })

  it('遮罩不误关（保留输入），关闭按钮 / Esc 可关；文件选择失败显示可读错误', async () => {
    await mount(<CharacterCardImportButton projectKey={PATH} />)
    await click(buttonByText(host!, '粘贴 / 导入角色卡'))
    const sheet = await vi.waitFor(() => {
      const found = q<HTMLElement>('.pk-m-cast-import-sheet')
      expect(found).not.toBeNull()
      return found!
    })
    await fill(sheet.querySelector<HTMLTextAreaElement>('textarea.cast-import-source'), '未发送的草稿')
    await click(q('.pk-m-sheet-scrim'))
    expect(q('.pk-m-cast-import-sheet')).not.toBeNull()
    expect(sheet.querySelector<HTMLTextAreaElement>('textarea.cast-import-source')?.value).toBe('未发送的草稿')

    filesResult = async () => { throw new Error('dialog failed') }
    await click(buttonByText(sheet, '选择文件'))
    await vi.waitFor(() => expect(sheet.querySelector('.pk-m-cast-import-error')?.textContent).toContain('出了意外问题'))
    expectNoOverflow(sheet, '文件选择失败导入抽屉')

    await click(sheet.querySelector('.pk-m-sheet-close'))
    await vi.waitFor(() => expect(q('.pk-m-cast-import-sheet')).toBeNull())
    await click(buttonByText(host!, '粘贴 / 导入角色卡'))
    await vi.waitFor(() => expect(q('.pk-m-cast-import-sheet')).not.toBeNull())
    await pressEscape(q('.pk-m-cast-import-sheet')!)
    await vi.waitFor(() => expect(q('.pk-m-cast-import-sheet')).toBeNull())
  })
})

describe('D3-4j 解析预览与确认导入（CharacterProposalSelectionPanel / RunCard，390px）', () => {
  function RunHost() {
    const run = useWorkflowStore(state => state.activeRuns[0])
    return run ? (
      <div className="pk-m-run-sheet" style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'auto' }}>
        <RunCard run={run} />
      </div>
    ) : null
  }

  it('等待确认的运行卡内渲染候选预览：改采用方式/编辑候选/关系勾选可用且不溢出，确认推进工作流并带上选择', async () => {
    let captured: unknown
    useWorkflowStore.setState({ startWorkflow: ORIGINAL_START_WORKFLOW })
    await mount(<RunHost />)
    let pending!: Promise<string>
    await act(async () => {
      pending = useWorkflowStore.getState().startWorkflow(makeWorkflow(choices => { captured = choices }), false)
      await new Promise(resolve => setTimeout(resolve, 30))
    })
    await vi.waitFor(() => expect(q('.pk-m-proposal')).not.toBeNull(), { timeout: 3000 })
    const panel = q<HTMLElement>('.pk-m-proposal')!
    const card = q<HTMLElement>('.run-card')!
    expect(card.textContent).toContain('从创作资料提取角色卡')
    expect(card.textContent).toContain('等你确认')
    expect(panel.textContent).toContain('林舟 · 主角')
    expect(panel.textContent).toContain('旧港调查员，左手有旧伤。')
    expect(panel.textContent).toContain('沈砚 · 配角')
    const items = qa<HTMLElement>('.pk-m-proposal-item', panel)
    expect(items).toHaveLength(2)
    expect(items.every(item => item.getBoundingClientRect().height >= 44)).toBe(true)
    const selects = qa<HTMLSelectElement>('select[aria-label^="采用方式："]', panel)
    expect(selects).toHaveLength(2)
    expect([...selects[0].options].map(option => option.textContent)).toEqual(['暂不采用，保留候选', '新建独立角色', '沈砚 · 配角 · shen'])
    expect([...selects[1].options].map(option => option.textContent)).toEqual(['暂不采用，保留候选', '新建独立角色', '沈砚 · 配角 · shen'])
    expect(selects.every(select => select.getBoundingClientRect().height >= 43.5)).toBe(true)

    // 默认关系目标不唯一（候选与既有同名各一）→ 关系暂不可采用；把候选 2 映射到既有沈砚后关系可勾选
    const relationLabel = () => qa<HTMLLabelElement>('.pk-m-proposal-relation', panel).find(label => label.textContent?.includes('林舟 → 沈砚：师徒'))!
    expect(relationLabel().textContent).toContain('关系对象未确定，暂不采用')
    expect(relationLabel().querySelector('input')?.disabled).toBe(true)
    await fill(selects[1], 'map:shen')
    expect(relationLabel().textContent).not.toContain('关系对象未确定')
    const relationCheck = relationLabel().querySelector<HTMLInputElement>('input')!
    expect(relationCheck.disabled).toBe(false)
    expect(relationCheck.checked).toBe(false)
    await click(relationCheck)
    expect(relationCheck.checked).toBe(true)

    // 编辑导入候选（details 展开、字段 ≥44、可修改背景）
    const editSummary = items[0].querySelector<HTMLElement>('.pk-m-proposal-edit > summary')!
    expect(editSummary.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    await click(editSummary)
    expect(items[0].querySelector<HTMLDetailsElement>('details')?.open).toBe(true)
    const editInputs = qa<HTMLInputElement>('.pk-m-proposal-edit-grid input', items[0])
    expect(editInputs.length).toBeGreaterThanOrEqual(10)
    expect(editInputs.every(input => input.getBoundingClientRect().height >= 43.5)).toBe(true)
    await fill(editInputs.find(input => input.getAttribute('aria-label') === '编辑候选背景：cand-1'), '旧港调查员，左手有旧伤；曾在钟楼守夜。')
    const roleSelect = items[0].querySelector<HTMLSelectElement>('.pk-m-proposal-edit-grid select')!
    expect(roleSelect.value).toBe('protagonist')
    await fill(roleSelect, 'supporting')

    expectNoOverflow(card, '角色提议确认运行卡')
    expectNoOverflow(panel, '角色提议确认面板')
    expectTouch(panel, '角色提议确认面板')
    const confirm = buttonByText(card, '按当前选择确认')!
    expect(confirm.disabled).toBe(false)
    expect(confirm.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    await click(confirm)
    await act(async () => { await pending })
    await vi.waitFor(() => expect(captured).toBeTruthy())
    const choices = captured as {
      selections: Array<{ selectionKey: string; action: string; characterId?: string }>
      edits?: Array<{ selectionKey: string; fields: Record<string, string> }>
      relationships: unknown[]
    }
    expect(choices.selections).toEqual([
      { selectionKey: 'cand-1', action: 'create' },
      { selectionKey: 'cand-2', action: 'map', characterId: 'shen' },
    ])
    expect(choices.edits).toEqual([
      { selectionKey: 'cand-1', fields: { background: '旧港调查员，左手有旧伤；曾在钟楼守夜。', role: 'supporting' } },
    ])
    expect(choices.relationships).toEqual([{ sourceSelectionKey: 'cand-1', targetSelectionKey: 'cand-2', relation: '师徒' }])
    expect(useWorkflowStore.getState().history[0]?.status).toBe('completed')
  })

  it('候选提议版本失配时给出可读错误（独立面板/嵌套面板同样不溢出）', async () => {
    const batch: CharacterProposalBatch = {
      proposalBatchId: 'cpb-a', revision: 2, status: 'pending-approval', source: { kind: 'directory', operationId: 'op' },
      items: [{ selectionKey: '1', sourceId: '1', fields: { name: '林舟', background: '旧港调查员' }, relationships: [], resolution: { status: 'unresolved', candidateIds: [] } }],
    }
    await mount(
      <CharacterProposalSelectionPanel
        batch={batch}
        choices={{ proposalBatchId: 'cpb-a', revision: 1, identities: [], selections: [], relationships: [] }}
        onChange={() => {}}
      />,
    )
    const alert = host!.querySelector<HTMLElement>('[role="alert"]')!
    expect(alert.textContent).toBe('提议已改变，请重新载入选择。')
    expectNoOverflow(host!, '失配提议面板')
  })
})

describe('D3-4j 角色卡导入桌面 1280px 零回归', () => {
  it('桌面仍用原 InkDialog（.pi-dialog）与同一表单/同意步骤，不渲染移动抽屉', async () => {
    await mount(<CharacterCardImportButton projectKey={PATH} />, { width: 1280, height: 800, mobile: false })
    await click(buttonByText(host!, '粘贴 / 导入角色卡'))
    await vi.waitFor(() => expect(q('.pi-dialog.stage-dialog')).not.toBeNull())
    expect(q('.pk-m-cast-import-sheet')).toBeNull()
    expect(q('.pk-m-sheet-scrim')).toBeNull()
    const dialog = q<HTMLElement>('.pi-dialog')!
    expect(dialog.querySelector('.pi-dialog-title')?.textContent).toBe('粘贴 / 导入角色卡')
    const textarea = dialog.querySelector<HTMLTextAreaElement>('textarea.cast-import-source')!
    await fill(textarea, '姓名：林舟')
    await click(buttonByText(dialog, 'AI 提取并预览'))
    await vi.waitFor(() => expect(dialog.querySelector('.pi-dialog-title')?.textContent).toBe('AI 提取角色卡'))
    expect(dialog.querySelector('.cast-import-consent')?.textContent).toContain('https://example.invalid/v1')
    await click(buttonByText(dialog, '返回'))
    await vi.waitFor(() => expect(dialog.querySelector<HTMLTextAreaElement>('textarea.cast-import-source')?.value).toBe('姓名：林舟'))
    await click(buttonByText(dialog, '暂不导入'))
    await vi.waitFor(() => expect(q('.pi-dialog')).toBeNull())
    expect(startWorkflow).not.toHaveBeenCalled()
  })
})
