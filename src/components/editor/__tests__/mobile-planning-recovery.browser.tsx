/* eslint-disable react-refresh/only-export-components -- 测试文件内的本地宿主组件无需 Fast Refresh */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../index.css'
import '../../../styles/paper-ink/index.css'
import '../../stage/stage.css'
import '../../../styles/mobile.css'
import type { GenerationRecoveryContext } from '../../../shared/generation-owner-contract'
import type { ProjectData } from '../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../shared/project-session-context'
import { useEditorStore, openPlanningRecoveryDraft } from '../../../stores/editor-store'
import { useLLMStore } from '../../../stores/llm-store'
import { useLocaleStore } from '../../../stores/locale-store'
import { useProjectStore } from '../../../stores/project-store'
import { useWorkflowStore } from '../../../stores/workflow-store'
import { Notice } from '../../ui/Notice'
import { Button } from '../../ui/Button'
import { PlanningRecoveryFrame } from '../../stage/PlanningRecoveryFrame'
import BlueprintRecovery from '../../stage/blueprint/BlueprintRecovery'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useEditorStore, useLLMStore, useLocaleStore, useProjectStore, useWorkflowStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const PATH = 'C:\\synthetic\\planning-recovery-mobile'
const SESSION = Object.freeze({ projectId: 'recovery-mobile', leaseId: 'lease-1', projectPath: PATH })
const HANDLE = { projectId: SESSION.projectId, epoch: 'epoch-original', rootActionId: 'root-1', runId: 'run-1' }
const PROJECT = {
  id: SESSION.projectId, sessionLease: SESSION.leaseId, name: 'Recovery', path: PATH,
  novelConfig: {
    genre: '', subGenre: '', targetAudience: '', totalChapters: 3, wordsPerChapter: 2000,
    plotStructure: 'three_act', narrativePOV: 'third_limited', coreOutline: '', worldSetting: '', goldenFinger: '',
    protagonistProfile: '', globalGuidance: '',
  },
  characterStates: '', createdAt: '', updatedAt: '',
} as unknown as ProjectData

const LONG_URL = 'https://example.com/recovery/draft/very-long-path-segment-without-spaces-abcdefghijklmnopqrstuvwxyz-0123456789'

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let context: GenerationRecoveryContext = recoveryContext()
let savedPayload: unknown

async function mount(node: ReactNode) {
  await page.viewport(390, 844)
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.dataset.mobile = 'true'
  host.style.cssText = 'width:390px;height:844px;display:flex;flex-direction:column;overflow:hidden;'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
}

async function unmount() {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.getElementById('ai-novel-ink-overlay')?.remove()
}

const q = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = host ?? document) => scope.querySelector<T>(selector)
const qa = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = host ?? document) => [...scope.querySelectorAll<T>(selector)]
const isVisible = (el: HTMLElement) => el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden'
const buttonByText = (scope: ParentNode, text: string) => qa<HTMLButtonElement>('button', scope).find(button => button.textContent?.trim() === text)
const buttonByLabel = (scope: ParentNode, label: string) => qa<HTMLButtonElement>('button', scope).find(button => button.getAttribute('aria-label') === label)

async function click(element: Element | null | undefined) {
  expect(element, '要点击的元素存在').toBeTruthy()
  await act(async () => { (element as HTMLElement).click() })
}

async function fill(element: HTMLInputElement | HTMLTextAreaElement | null | undefined, value: string) {
  expect(element, '要填写的控件存在').toBeTruthy()
  await act(async () => {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value)
    element!.dispatchEvent(new Event('input', { bubbles: true }))
  })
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

function expectControlHeights(scope: HTMLElement, label: string, includeEditables = false) {
  const selector = includeEditables
    ? 'button, input:not([type="checkbox"]):not([type="radio"]), select, textarea'
    : 'button, input:not([type="checkbox"]):not([type="radio"]), select'
  for (const control of qa<HTMLElement>(selector, scope).filter(isVisible)) {
    const name = (control.getAttribute('aria-label') ?? control.textContent ?? control.tagName).trim().slice(0, 28)
    expect(control.getBoundingClientRect().height, `${label} 控件高度 ≥44：${name}`).toBeGreaterThanOrEqual(43.5)
  }
}

function frameHost() {
  const onEnd = vi.fn()
  const onProceed = vi.fn()
  const onSave = vi.fn()
  const onReload = vi.fn()
  function FrameHost() {
    const [end, setEnd] = useState('2')
    const [showError, setShowError] = useState(false)
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
        <PlanningRecoveryFrame
          label="蓝图恢复"
          eyebrow="蓝图 · 恢复稿"
          heading="补齐中断的蓝图"
          busy={false}
          end={{ value: end, min: 1, max: 3, disabled: false, onChange: value => { setEnd(value); onEnd(value) } }}
          proceed={{ disabled: false, onClick: () => { onProceed(); setShowError(true) } }}
          save={{ label: '保存恢复蓝图', title: '只写入本地，不调用模型', disabled: false, onClick: onSave }}
          primary="save"
          tools={<Button variant="icon" aria-label="重新读取恢复状态" onClick={onReload}><span aria-hidden>↻</span></Button>}
          notices={(
            <>
              <Notice tone="warn" title="蓝图未完整生成，原文已保留">
                请补齐 JSON 中的引号、括号和必填内容，只保留要保存的连续完整章节。保存只写入本地，不会调用模型。{LONG_URL}
              </Notice>
              <Notice tone="info" title="第 1–2 章已写好，第 3 章没写成">
                点「继续生成缺少的章节」重新生成；也可以自己补全后保存。第 3 章那次的回复在「原始候选」里。
              </Notice>
            </>
          )}
          error={showError ? '恢复的蓝图没保存：合成失败原因说明，保留输入并允许重试。' : ''}
          original={`[{"chapterNumber":1,"title":"雨夜"}\n${LONG_URL}\n未完成片段`}
        >
          <div className="cm-editor" style={{ height: '100%', padding: 12 }}>编辑恢复稿</div>
        </PlanningRecoveryFrame>
      </div>
    )
  }
  return { FrameHost, onEnd, onProceed, onSave, onReload }
}

function recoveryContext(): GenerationRecoveryContext {
  return {
    modelId: 'model', handle: HANDLE, operation: 'generate-directory', authorInputs: [],
    selectedDraftIds: [], selectedFinalizedDraftIds: [], selectedBlueprintChapterNumbers: [], composition: null,
    lastCompositionFinishReason: 'length', attemptedPurposes: ['normal', 'compact'], draftSave: { kind: 'absent' },
    planningContinuation: { sourceHandle: HANDLE, remainingRange: { from: 1, to: 3 }, targetUnits: 600, state: 'ready' },
    blueprintRecovery: {
      sourceHandle: HANDLE, leaseEpoch: SESSION.leaseId,
      draft: JSON.stringify([{ chapterNumber: 1, title: '雨夜', role: '建置', purpose: '寻找证据', keyEvents: '找到信件', characters: ['沈砺'], relationships: [], suspenseHook: '信封有新线索', userGuidance: '保留作者指示', notes: '作者笔记', notesUpdatedAt: '2026-10-04T00:00:00Z' }]),
      editRange: { from: 1, to: 3 }, writeState: 'ready', saved: null,
    },
  }
}

beforeEach(() => {
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'generation:read-context') return context
    if (channel === 'db:blueprint-commit-range' || channel === 'db:project-core-synopsis-commit') {
      savedPayload = args[0]
      return { success: true, receipt: { snapshot: [{ chapterNumber: 1, title: '雨夜' }] } }
    }
    if (channel === 'db:project-core-get') return { premise: '', worldbuilding: '', synopsis: '', totalChapters: 3, writingLanguage: 'zh-CN' }
    if (channel === 'skills:list-user') return []
    if (channel === 'fs:check-exists') return false
    if (channel === 'db:blueprint-get-all' || channel === 'generation:list-recovery') return []
    return { success: true }
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })
  setActiveProjectSessionContext(SESSION)
  useProjectStore.setState({ currentProject: PROJECT } as never)
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  useLLMStore.setState({ models: [{ id: 'model', purposes: ['generation'] }] as never, defaultModelId: 'model' } as never)
  useWorkflowStore.setState({ activeRuns: [], history: [], waitingRuns: {}, globalLogs: [], addLog: vi.fn(), startWorkflow: vi.fn(async () => 'run-1') } as never)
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

describe('D3-4j 规划恢复稿移动适配（PlanningRecoveryFrame / BlueprintRecovery，390px）', () => {
  it('恢复稿全屏容器：标题/说明/错误可读、终点输入与按钮 ≥44、原始候选展开换行、操作可达且无横向溢出', async () => {
    const { FrameHost, onEnd, onProceed, onSave, onReload } = frameHost()
    await page.viewport(390, 844)
    host = document.createElement('div')
    host.className = 'paper-ink stage-shell'
    host.dataset.mobile = 'true'
    host.style.cssText = 'width:390px;height:844px;display:flex;flex-direction:column;overflow:hidden;'
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root!.render(<FrameHost />))
    const frame = await vi.waitFor(() => {
      const found = q<HTMLElement>('.stage-bp-recovery')
      expect(found).not.toBeNull()
      return found!
    })
    expect(frame.getAttribute('aria-label')).toBe('蓝图恢复')
    expect(getComputedStyle(frame).overflowY).toBe('auto')
    expect(getComputedStyle(frame).overflowX).toBe('hidden')
    const frameRect = frame.getBoundingClientRect()
    expect(frameRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(frameRect.right).toBeLessThanOrEqual(390.5)
    expect(frameRect.bottom).toBeLessThanOrEqual(844.5)
    expect(frame.querySelector('h1')?.textContent).toBe('补齐中断的蓝图')
    expect(frame.textContent).toContain('蓝图未完整生成，原文已保留')
    expect(frame.textContent).toContain(LONG_URL)
    expectNoOverflow(frame, '规划恢复稿')

    // 保存终点输入与三个动作按钮 ≥44，可编辑/触发
    const endInput = frame.querySelector<HTMLInputElement>('input[type="number"]')!
    expect(endInput.value).toBe('2')
    await fill(endInput, '3')
    expect(endInput.value).toBe('3')
    expect(onEnd).toHaveBeenLastCalledWith('3')
    const proceed = buttonByText(frame, '继续生成缺少的章节')!
    const save = buttonByText(frame, '保存恢复蓝图')!
    const reload = buttonByLabel(frame, '重新读取恢复状态')!
    for (const button of [proceed, save, reload]) {
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
      expect(button.getBoundingClientRect().left).toBeGreaterThanOrEqual(-0.5)
      expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(390.5)
    }
    expectControlHeights(frame, '规划恢复稿')
    await click(proceed)
    expect(onProceed).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(frame.querySelector('.stage-bp-recovery-error')?.getAttribute('role')).toBe('alert'))
    expect(frame.querySelector('.stage-bp-recovery-error')?.textContent).toContain('保留输入并允许重试')
    expectNoOverflow(frame, '规划恢复稿错误态')
    await click(save)
    await click(reload)
    expect(onSave).toHaveBeenCalledOnce()
    expect(onReload).toHaveBeenCalledOnce()

    // 原始候选 details：summary 可点 ≥44，展开后长原文/URL 换行滚动不溢出
    const original = frame.querySelector<HTMLDetailsElement>('.stage-bp-recovery-original')!
    expect(original.open).toBe(false)
    const summary = original.querySelector('summary')!
    expect(summary.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    await click(summary)
    expect(original.open).toBe(true)
    const pre = original.querySelector('pre')!
    expect(pre.textContent).toContain(LONG_URL)
    expect(pre.getBoundingClientRect().right).toBeLessThanOrEqual(frameRect.right + 0.5)
    expect(pre.scrollWidth).toBeLessThanOrEqual(pre.clientWidth + 1)
    expectNoOverflow(frame, '恢复稿展开原始候选')

    // 页面纵向可滚动，编辑区可达（min-height ≥320）
    const editor = frame.querySelector<HTMLElement>('.stage-bp-recovery-editor')!
    expect(editor.getBoundingClientRect().height).toBeGreaterThanOrEqual(319)
    expect(frame.scrollHeight).toBeGreaterThan(frame.clientHeight)
    frame.scrollTop = frame.scrollHeight
    expect(frame.scrollTop).toBeGreaterThan(0)
  })

  it('真实 BlueprintRecovery：390px 可读可保存，保存只写本地并显示已保存/后续只读', async () => {
    context = recoveryContext()
    openPlanningRecoveryDraft(context, SESSION.projectPath, '蓝图恢复稿')
    const tab = useEditorStore.getState().tabs[0]!
    await mount(<BlueprintRecovery tab={tab} projectKey={SESSION.projectPath} />)
    await vi.waitFor(() => expect(q('.stage-bp-recovery .cm-editor')).not.toBeNull(), { timeout: 3000 })
    const frame = q<HTMLElement>('.stage-bp-recovery')!
    expect(frame.querySelector('h1')?.textContent).toBe('补齐中断的蓝图')
    expect(frame.textContent).toContain('请补齐 JSON 中的引号、括号和必填内容')
    expect(buttonByText(frame, '继续生成缺少的章节')).toBeTruthy()
    expect(frame.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('1')
    expectNoOverflow(frame, 'BlueprintRecovery')
    expectControlHeights(frame, 'BlueprintRecovery')

    // 展开原始候选：草稿原文可读并换行
    await click(frame.querySelector('.stage-bp-recovery-original > summary'))
    expect(frame.querySelector('.stage-bp-recovery-original')?.hasAttribute('open')).toBe(true)
    expect(frame.querySelector('.stage-bp-recovery-original pre')?.textContent).toBe(context.blueprintRecovery!.draft)
    expectNoOverflow(frame, 'BlueprintRecovery 原始候选')

    // 保存恢复蓝图：只写本地 IPC，返回成功显示已保存、按钮/终点禁用
    const saveButton = () => buttonByText(frame, '保存恢复蓝图')!
    expect(saveButton().disabled).toBe(false)
    await click(saveButton())
    await vi.waitFor(() => expect(savedPayload).toMatchObject({ mode: 'replace-range', startChapter: 1, endChapter: 1 }))
    expect(savedPayload).toMatchObject({
      blueprints: [expect.objectContaining({ chapterNumber: 1, title: '雨夜' })],
      authorRecovery: { sourceHandle: HANDLE, leaseEpoch: SESSION.leaseId },
    })
    await vi.waitFor(() => expect(frame.textContent).toContain('本次恢复已保存，后续修改仅供复制。'))
    expect(saveButton().disabled).toBe(true)
    const continueButton = buttonByText(frame, '继续生成缺少的章节')!
    expect(continueButton.disabled).toBe(false)
    expect(continueButton.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    expectNoOverflow(frame, 'BlueprintRecovery 已保存')
  })
})
