import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../stage.css'
import '../../../../styles/mobile.css'
import type { AuthoritativeChapterSequence } from '../../../../shared/chapter-sequence'
import type { ModelProfile, ProjectData } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import BatchWriteDialog from '../BatchWriteDialog'
import GenerateBlueprintsDialog from '../GenerateBlueprintsDialog'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useDraftStore, useEditorStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore, useWorkflowStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const PATH = 'C:\\novels\\mobile-dialogs'
const SESSION = Object.freeze({ projectId: 'mobile-dialogs', leaseId: 'lease-1', projectPath: PATH })
const PROJECT = {
  id: 'mobile-dialogs', sessionLease: 'lease-1', name: '灯塔', path: PATH,
  novelConfig: {
    genre: '悬疑', subGenre: '', targetAudience: '成年读者', totalChapters: 12, wordsPerChapter: 3000,
    plotStructure: 'three_act', narrativePOV: 'third_limited', coreOutline: '雾钟提前一刻响起。', worldSetting: '',
    goldenFinger: '', protagonistProfile: '', globalGuidance: '',
  },
  characterStates: '', createdAt: '', updatedAt: '',
} as unknown as ProjectData

const model = (id: string, name: string): ModelProfile => ({
  id, name, provider: 'custom', protocol: 'openai', modelName: id, apiKey: 'k',
  baseUrl: 'https://models.example/v1', temperature: 0.7, maxTokens: 4096, purposes: ['generation'],
})
const FLASH = model('flash', 'Flash 模型')
const PRO = model('pro', 'Pro 模型')

const blueprint = (chapterNumber: number) => ({
  chapterNumber, title: `第${chapterNumber}章标题`, role: '发展', purpose: '推进', keyEvents: '事件',
  characters: ['林岚'], relationships: [], suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '',
})

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let authority: AuthoritativeChapterSequence
let blueprints: ReturnType<typeof blueprint>[]
let blueprintTargetUnits: number

function ipcReply(channel: string, args: unknown[]): unknown {
  if (channel === 'config:get') return { blueprintTargetUnits }
  if (channel === 'config:set') {
    const payload = args[0] as { blueprintTargetUnits?: number } | undefined
    if (typeof payload?.blueprintTargetUnits === 'number') blueprintTargetUnits = payload.blueprintTargetUnits
    return { success: true }
  }
  if (channel === 'db:draft-authority-sequence') return authority
  if (channel === 'db:blueprint-get-all') return blueprints
  if (channel === 'db:blueprint-get') return blueprints.find(item => item.chapterNumber === Number(args[0])) ?? null
  if (channel === 'generation:list-directory-progress') return { progress: [], diagnostics: [] }
  if (channel === 'db:blueprint-character-sync-list-pending') return []
  if (channel === 'db:blueprint-relationship-hints') return {}
  if (channel === 'db:character-continuity-preflight-nodes') return []
  if (channel === 'finalized-character:list-relation-candidates') return []
  if (channel === 'db:consistency-exemption-list') return []
  if (channel === 'db:character-get-all') return [{ id: 1 }]
  if (channel === 'db:draft-get-finalized') return { chapterNumber: Number(args[0]) }
  if (channel === 'db:post-process-get-latest-run') return null
  return { success: true }
}

function continuous(next: number, last: number): AuthoritativeChapterSequence {
  return { status: 'continuous', lastChapterNumber: last, nextChapterNumber: next, gaps: [], duplicateChapterNumbers: [], authorityFingerprint: 'a'.repeat(64) }
}

async function mount(node: ReactNode, { width = 390, height = 844, mobile = true }: { width?: number; height?: number; mobile?: boolean } = {}) {
  await page.viewport(width, height)
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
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

function fieldControl(scope: ParentNode, labelText: string): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  const label = qa<HTMLLabelElement>('label', scope).find(item => item.textContent?.replace(/\s+/g, '').includes(labelText.replace(/\s+/g, '')))
  expect(label, `字段标签：${labelText}`).toBeTruthy()
  const byFor = label!.htmlFor ? scope.querySelector<HTMLElement>(`#${CSS.escape(label!.htmlFor)}`) : null
  const control = byFor ?? label!.querySelector<HTMLElement>('input:not([type=radio]):not([type=checkbox]), textarea, select')
  expect(control, `字段控件：${labelText}`).toBeTruthy()
  return control as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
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
  for (const labelEl of qa<HTMLElement>('.stage-bp-option, .stage-bp-mode, .pk-m-dialog-sheet .pi-check', scope).filter(isVisible)) {
    expect(labelEl.getBoundingClientRect().height, `${label} 选项行高度`).toBeGreaterThanOrEqual(43.5)
  }
}

beforeEach(() => {
  authority = continuous(2, 1)
  blueprints = [blueprint(1)]
  blueprintTargetUnits = 800
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => ipcReply(channel, args))
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })
  setActiveProjectSessionContext(SESSION)
  useProjectStore.setState({ currentProject: PROJECT } as never)
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  useLLMStore.setState({ models: [FLASH, PRO], defaultModelId: FLASH.id, stageModelIds: {} } as never)
  useWorkflowStore.setState({
    activeRuns: [], history: [], waitingRuns: {}, globalLogs: [],
    startWorkflow: vi.fn(async () => 'run-1'), addLog: vi.fn(), getResourceConflict: () => null,
  } as never)
  useStageStore.setState({ sheet: null } as never)
  useDraftStore.setState({ draftsByChapter: {}, dataProjectSession: null, loading: false })
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
})

afterEach(async () => {
  await unmount()
  setActiveProjectSessionContext(null)
  Reflect.deleteProperty(window, 'aiNovelAPI')
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

describe('D3-4j 蓝图生成 / 批量创作移动抽屉（390px）', () => {
  it('AI 生成蓝图：移动壳下为底部 MobileSheet（非 InkDialog），范围/数量/目标/节奏/覆盖字段可填，无溢出触控 ≥44，开始生成走原 onConfirm', async () => {
    const onConfirm = vi.fn(async () => true)
    const onClose = vi.fn()
    await mount(<GenerateBlueprintsDialog isOpen onClose={onClose} existingCount={1} onConfirm={onConfirm} />)
    const sheet = await vi.waitFor(() => {
      const found = q<HTMLElement>('.pk-m-sheet.pk-m-genbp-sheet')
      expect(found).not.toBeNull()
      return found!
    })
    expect(q('.pi-dialog')).toBeNull()
    expect(sheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('AI 生成蓝图')
    expect(sheet.querySelector('.pk-m-sheet-sub')?.textContent).toContain('已有 1 章蓝图')
    const rect = sheet.getBoundingClientRect()
    expect(rect.left).toBeGreaterThanOrEqual(-0.5)
    expect(rect.right).toBeLessThanOrEqual(390.5)
    await vi.waitFor(() => expect((fieldControl(sheet, '每章蓝图目标字数') as HTMLInputElement).value).toBe('800'))
    await vi.waitFor(() => expect(buttonByText(sheet, '开始生成')?.disabled).toBe(false))

    // 字段：范围（3 个单选项）、数量、起始/结束章、每章目标、已有蓝图处理（保留/覆盖）、节奏指导
    const radios = qa<HTMLInputElement>('.stage-bp-option input[type="radio"]', sheet)
    expect(radios).toHaveLength(3)
    expect(qa<HTMLElement>('.stage-bp-option', sheet).every(label => label.getBoundingClientRect().height >= 43.5)).toBe(true)
    await click(radios[1])
    const rangeStart = q<HTMLInputElement>('input[aria-label="蓝图起始章"]', sheet)!
    const rangeEnd = q<HTMLInputElement>('input[aria-label="蓝图结束章"]', sheet)!
    await fill(rangeStart, '2')
    await fill(rangeEnd, '3')
    expect(rangeStart.value).toBe('2')
    expect(rangeEnd.value).toBe('3')
    await click(radios[0])
    await fill(q<HTMLInputElement>('input[aria-label="本次蓝图章数"]', sheet), '2')
    await fill(fieldControl(sheet, '每章蓝图目标字数'), '900')
    await fill(fieldControl(sheet, '节奏与风格指导'), '前两章节奏快，第三章收束伏笔。')
    await click(buttonByText(sheet, '覆盖'))
    expect(sheet.textContent).toContain('已有蓝图会被覆盖，开始前再确认一次')
    expect(sheet.querySelector('.pk-m-sheet-foot .stage-bp-dialog-note')).not.toBeNull()

    expectNoOverflow(sheet, '生成蓝图抽屉')
    expectNoOverflow(sheet.querySelector<HTMLElement>('.pk-m-sheet-body')!, '生成蓝图抽屉 body')
    expectTouch(sheet, '生成蓝图抽屉')

    await click(buttonByText(sheet, '开始生成'))
    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledOnce())
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'full', startChapter: 1, count: 2, targetUnits: 900, pacingGuidance: '前两章节奏快，第三章收束伏笔。',
    }))
    expect(invoke).toHaveBeenCalledWith('config:set', { blueprintTargetUnits: 900 })
    expect(onClose).toHaveBeenCalledOnce()

    // 校验错误在抽屉内可读
    const onConfirmFail = vi.fn(async () => false)
    const onCloseKeep = vi.fn()
    await unmount()
    await mount(<GenerateBlueprintsDialog isOpen onClose={onCloseKeep} existingCount={1} onConfirm={onConfirmFail} />)
    const retrySheet = await vi.waitFor(() => {
      const found = q<HTMLElement>('.pk-m-sheet.pk-m-genbp-sheet')
      expect(found).not.toBeNull()
      return found!
    })
    await vi.waitFor(() => expect(buttonByText(retrySheet, '开始生成')?.disabled).toBe(false))
    await fill(q<HTMLInputElement>('input[aria-label="本次蓝图章数"]', retrySheet), '11')
    await click(buttonByText(retrySheet, '开始生成'))
    await vi.waitFor(() => expect(retrySheet.querySelector('.stage-dialog-error')?.textContent).toContain('一次最多 10 章'))
    expect(onConfirmFail).not.toHaveBeenCalled()
    expect(onCloseKeep).not.toHaveBeenCalled()
    expectNoOverflow(retrySheet, '生成蓝图错误态')
  })

  it('批量创作：移动壳下为底部 MobileSheet，章数/目标字数/本次模型/完成方式可填，自动定稿二次确认后开始，取消/Esc 不启动', async () => {
    authority = { status: 'empty', lastChapterNumber: 0, nextChapterNumber: 1, gaps: [], duplicateChapterNumbers: [], authorityFingerprint: 'a'.repeat(64) }
    blueprints = [blueprint(1), blueprint(2), blueprint(3)]
    const onClose = vi.fn()
    await mount(<BatchWriteDialog isOpen startChapterNumber={1} onClose={onClose} />)
    const sheet = await vi.waitFor(() => {
      const found = q<HTMLElement>('.pk-m-sheet.pk-m-batch-sheet')
      expect(found).not.toBeNull()
      return found!
    })
    expect(q('.pi-dialog')).toBeNull()
    expect(sheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('批量创作')
    expect(sheet.querySelector('.pk-m-sheet-sub')?.textContent).toContain('一次最多')
    await vi.waitFor(() => expect(fieldControl(sheet, '写几章')).toBeTruthy())
    await vi.waitFor(() => expect(q('.stage-bp-readonly', sheet)?.textContent).toBe('第 1 章'))

    // 字段：章数、每章目标字数、本次模型、写完后的处理
    await fill(fieldControl(sheet, '写几章'), '2')
    expect(buttonByText(sheet, '开始写 2 章')).toBeTruthy()
    await fill(fieldControl(sheet, '每章目标字数'), '1500')
    const modelSelect = fieldControl(sheet, '本次模型')
    expect(modelSelect.tagName).toBe('SELECT')
    await fill(modelSelect, PRO.id)
    expect((modelSelect as HTMLSelectElement).value).toBe(PRO.id)
    const autoRadio = qa<HTMLInputElement>('.stage-bp-mode input[type="radio"]', sheet).find(input => input.value === 'auto_finalize')!
    await click(autoRadio)
    expect(buttonByText(sheet, '继续确认自动定稿')).toBeTruthy()
    expect(sheet.textContent).toContain('自动定稿跳过逐章审稿')
    expect(sheet.textContent).toContain('将写第 1～2 章，共 2 章')
    expectNoOverflow(sheet, '批量创作抽屉')
    expectNoOverflow(sheet.querySelector<HTMLElement>('.pk-m-sheet-body')!, '批量创作抽屉 body')
    expectTouch(sheet, '批量创作抽屉')

    // 自动定稿需二次确认：第一次点到确认态，第二次点才真正启动
    const startWorkflow = useWorkflowStore.getState().startWorkflow as unknown as ReturnType<typeof vi.fn>
    await click(buttonByText(sheet, '继续确认自动定稿'))
    expect(buttonByText(sheet, '确认自动定稿并开始')).toBeTruthy()
    expect(startWorkflow).not.toHaveBeenCalled()
    await click(buttonByText(sheet, '确认自动定稿并开始'))
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    const definition = startWorkflow.mock.calls[0][0] as {
      type: string; title: string; completionMode: string; generationModelId: string; chapterWordsTarget: number; steps: unknown[]
    }
    expect(definition).toMatchObject({
      type: 'batch_generate', completionMode: 'auto_finalize', generationModelId: PRO.id, chapterWordsTarget: 1500,
    })
    expect(definition.title).toBe('批量自动定稿 · 第 1 至 2 章')
    expect(definition.steps).toHaveLength(2)
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce())

    // 取消 / Esc：不启动批量创作
    await unmount()
    const onCancel = vi.fn()
    await mount(<BatchWriteDialog isOpen startChapterNumber={1} onClose={onCancel} />)
    const cancelSheet = await vi.waitFor(() => {
      const found = q<HTMLElement>('.pk-m-sheet.pk-m-batch-sheet')
      expect(found).not.toBeNull()
      return found!
    })
    await vi.waitFor(() => expect(buttonByText(cancelSheet, '取消')).toBeTruthy())
    await click(buttonByText(cancelSheet, '取消'))
    expect(onCancel).toHaveBeenCalledOnce()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(onCancel).toHaveBeenCalledTimes(2)
    expect(startWorkflow).toHaveBeenCalledOnce()
  })

  it('1280px 桌面零回归：生成蓝图 / 批量创作仍是原 InkDialog（.pi-dialog），不渲染移动抽屉', async () => {
    const generateConfirm = vi.fn(async () => true)
    const generateClose = vi.fn()
    await mount(
      <GenerateBlueprintsDialog isOpen onClose={generateClose} existingCount={1} onConfirm={generateConfirm} />,
      { width: 1280, height: 800, mobile: false },
    )
    await vi.waitFor(() => expect(q('.pi-dialog.stage-dialog')).not.toBeNull())
    expect(q('.pk-m-dialog-sheet')).toBeNull()
    expect(q('.pk-m-sheet-scrim')).toBeNull()
    expect(host!.dataset.mobile).toBeUndefined()
    const desktopGenerate = q<HTMLElement>('.pi-dialog')!
    expect(desktopGenerate.querySelector('.pi-dialog-title')?.textContent).toBe('AI 生成蓝图')
    await vi.waitFor(() => expect(buttonByText(desktopGenerate, '开始生成')?.disabled).toBe(false))
    await click(buttonByText(desktopGenerate, '取消'))
    expect(generateClose).toHaveBeenCalledOnce()

    await unmount()
    const batchClose = vi.fn()
    await mount(<BatchWriteDialog isOpen startChapterNumber={1} onClose={batchClose} />, { width: 1280, height: 800, mobile: false })
    await vi.waitFor(() => expect(q('.pi-dialog.stage-dialog')).not.toBeNull())
    expect(q('.pk-m-dialog-sheet')).toBeNull()
    expect(q('.pk-m-sheet-scrim')).toBeNull()
    const desktopBatch = q<HTMLElement>('.pi-dialog')!
    expect(desktopBatch.querySelector('.pi-dialog-title')?.textContent).toBe('批量创作')
    await vi.waitFor(() => expect(fieldControl(desktopBatch, '写几章')).toBeTruthy())
    await click(buttonByText(desktopBatch, '取消'))
    expect(batchClose).toHaveBeenCalledOnce()
    const startWorkflow = useWorkflowStore.getState().startWorkflow as unknown as ReturnType<typeof vi.fn>
    expect(startWorkflow).not.toHaveBeenCalled()
  })
})
