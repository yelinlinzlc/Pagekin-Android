import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { page } from 'vitest/browser'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../stage.css'
import '../../../../styles/mobile.css'
import type { ProjectData } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { EMPTY_CARD, EMPTY_STATE, useCharacterStore, type CharacterCard, type CharacterAvatarDraft } from '../../../../stores/character-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import CharacterProfile from '../CharacterProfile'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useCharacterStore, useEditorStore, useLocaleStore, useProjectStore, useWorkflowStore]
  .map(store => snapshot(store as StoreApi<unknown>))

const PATH = 'C:\\novels\\avatar-mobile'
const SESSION = Object.freeze({ projectId: 'avatar-mobile', leaseId: 'lease-1', projectPath: PATH })
const PROJECT = {
  id: 'avatar-mobile', sessionLease: 'lease-1', name: '灯塔', path: PATH,
  novelConfig: { totalChapters: 12, wordsPerChapter: 3000, writingLanguage: 'zh-CN' }, characterStates: '', createdAt: '', updatedAt: '',
} as unknown as ProjectData
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const CARD: CharacterCard = {
  ...EMPTY_CARD, characterId: 'c-linlan', name: '林岚', role: 'protagonist', gender: '女', age: '29',
  background: '档案修复师，回到北堤接手父亲留下的灯塔。',
  currentState: { ...EMPTY_STATE, location: '北堤灯塔', updatedAtChapter: 4 },
}

let root: Root | undefined
let host: HTMLDivElement | undefined
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>
let savedAvatar: { characterId: string; assetRevision: number; mime: 'image/png'; base64: string } | null
let chooseFails: boolean

function ipcReply(channel: string, args: unknown[]): unknown {
  if (channel === 'character-avatar:read-batch') {
    return { success: true, avatars: savedAvatar ? [savedAvatar] : [] }
  }
  if (channel === 'character-avatar:choose') {
    if (chooseFails) return { success: false, failure: { code: 'CHARACTER_AVATAR_IMAGE_FORMAT_INVALID' } }
    return { success: true, cancelled: false, image: { characterId: 'c-linlan', mime: 'image/png', base64: PNG_BASE64 } }
  }
  if (channel === 'character-avatar:commit') {
    savedAvatar = { characterId: String(args[0]), assetRevision: 2, mime: 'image/png', base64: String(args[1]) }
    return { success: true, avatar: savedAvatar }
  }
  if (channel === 'character-avatar:remove') {
    savedAvatar = null
    return { success: true }
  }
  if (channel === 'db:character-roster-commit') {
    const request = args[0] as { entries: unknown[]; expectedRevision: number }
    return {
      success: true,
      receipt: {
        revision: request.expectedRevision + 1,
        snapshot: { entries: request.entries, identityRevision: request.expectedRevision + 1 },
      },
    }
  }
  if (channel === 'db:character-continuity-timeline') return { relations: [], unfinalizedChapters: [], nodes: [], chapterRange: { next: 5, last: 20 } }
  if (channel === 'finalized-character:list-relation-candidates') return []
  if (channel === 'character-proposal:list-pending-finalized') return []
  if (channel === 'finalized-character:list-state-candidates') return []
  if (channel === 'db:character-roster-read') return { schemaVersion: 1, revision: 1, migrationState: 'ready', status: 'ready', entries: [], renderedMarkdown: '', projectionHash: 'p', factHash: 'f' }
  return { success: true }
}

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

const draft = () => useCharacterStore.getState().avatarDrafts['c-linlan'] as CharacterAvatarDraft | undefined
const commitCalls = () => invoke.mock.calls.filter(([channel]) => channel === 'character-avatar:commit')
const removeCalls = () => invoke.mock.calls.filter(([channel]) => channel === 'character-avatar:remove')

beforeEach(() => {
  savedAvatar = null
  chooseFails = false
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => ipcReply(channel, args))
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })
  setActiveProjectSessionContext(SESSION)
  useProjectStore.setState({ currentProject: PROJECT } as never)
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  useWorkflowStore.setState({ activeRuns: [], history: [], waitingRuns: {}, globalLogs: [], addLog: vi.fn() } as never)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useCharacterStore.setState({
    characters: [{ ...CARD, currentState: { ...CARD.currentState!, updatedAtChapter: 4 } }],
    avatarDrafts: {}, dataProjectKey: PATH, dataProjectSession: SESSION, loadingProjectKey: null, lastError: null,
    loaded: true, saving: false, identityBusy: false, selectedId: 'c-linlan', rosterRevision: 1, identityRevision: 1,
  } as never)
})

afterEach(async () => {
  await unmount()
  setActiveProjectSessionContext(null)
  Reflect.deleteProperty(window, 'aiNovelAPI')
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

describe('D3-4j 角色头像选择 / 预览 / 保存确认 / 移除（390px）', () => {
  it('选择头像 → 预览（居中裁切显示）→ 取消更改 → 重新选择并保存提交 → 移除并保存提交；错误可读，无溢出触控 ≥44', async () => {
    await mount(
      <div className="pk-ma-cast" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <CharacterProfile projectKey={PATH} onBack={() => {}} />
      </div>,
    )
    await vi.waitFor(() => expect(q('.pk-ma-profile')).not.toBeNull())
    const profile = q<HTMLElement>('.pk-ma-profile')!
    expect(q('.cast-profile-name')?.textContent).toBe('林岚')
    // 初始无头像：首字占位 + 选择头像按钮（≥44）
    expect(q('img.cast-profile-avatar')).toBeNull()
    expect(q('span.cast-profile-avatar')?.textContent).toBe('林')
    const chooseButton = () => buttonByText(profile, '选择头像') ?? buttonByText(profile, '更换头像')
    expect(chooseButton()!.getBoundingClientRect().height).toBeGreaterThanOrEqual(43.5)
    expectNoOverflow(profile, '角色档案')
    expectTouch(profile, '角色档案')

    // 选择头像：走原 character-avatar:choose，返回图片 base64 → 预览（不立即写库）
    await click(chooseButton())
    await vi.waitFor(() => expect(q('img.cast-profile-avatar')).not.toBeNull())
    expect(invoke.mock.calls.some(([channel]) => channel === 'character-avatar:choose')).toBe(true)
    const preview = q<HTMLImageElement>('img.cast-profile-avatar')!
    expect(preview.src.startsWith('blob:')).toBe(true)
    expect(preview.alt).toBe('林岚头像')
    expect(getComputedStyle(preview).objectFit).toBe('cover')
    const previewRect = preview.getBoundingClientRect()
    expect(Math.round(previewRect.width)).toBe(56)
    expect(Math.round(previewRect.height)).toBe(56)
    expect(draft()).toMatchObject({ kind: 'image', mime: 'image/png', base64: PNG_BASE64 })
    expect(commitCalls()).toHaveLength(0)
    expect(profile.textContent).toContain('头像更改在保存角色时提交。')
    for (const label of ['更换头像', '移除头像', '取消头像更改', '保存角色']) {
      expect(buttonByText(profile, label), label).toBeTruthy()
      expect(buttonByText(profile, label)!.getBoundingClientRect().height, label).toBeGreaterThanOrEqual(43.5)
    }
    expectNoOverflow(profile, '头像预览后角色档案')
    expectTouch(profile, '头像预览后角色档案')

    // 取消头像更改：丢弃草稿，不提交
    await click(buttonByText(profile, '取消头像更改'))
    await vi.waitFor(() => expect(q('img.cast-profile-avatar')).toBeNull())
    expect(q('span.cast-profile-avatar')?.textContent).toBe('林')
    expect(draft()).toBeUndefined()
    expect(commitCalls()).toHaveLength(0)
    expect(profile.textContent).not.toContain('头像更改在保存角色时提交。')

    // 重新选择并点保存角色：先提交角色名单，再 character-avatar:commit 写入头像草稿
    await click(chooseButton())
    await vi.waitFor(() => expect(q('img.cast-profile-avatar')).not.toBeNull())
    await click(buttonByText(profile, '保存角色'))
    await vi.waitFor(() => expect(commitCalls()).toHaveLength(1))
    await vi.waitFor(() => expect(draft()).toBeUndefined())
    expect(commitCalls()[0]).toEqual(['character-avatar:commit', 'c-linlan', PNG_BASE64, SESSION])
    expect(invoke.mock.calls.some(([channel]) => channel === 'db:character-roster-commit')).toBe(true)
    expect(savedAvatar).toMatchObject({ characterId: 'c-linlan', assetRevision: 2, mime: 'image/png' })
    await vi.waitFor(() => expect(q('img.cast-profile-avatar')).not.toBeNull())
    expect(profile.textContent).not.toContain('头像更改在保存角色时提交。')
    expectNoOverflow(profile, '保存头像后角色档案')

    // 移除头像 → 暂存 remove → 保存角色提交 character-avatar:remove
    await click(buttonByText(profile, '移除头像'))
    await vi.waitFor(() => expect(q('img.cast-profile-avatar')).toBeNull())
    expect(draft()).toEqual({ kind: 'remove' })
    expect(profile.textContent).toContain('头像更改在保存角色时提交。')
    await vi.waitFor(() => expect(buttonByText(profile, '保存角色')?.disabled).toBe(false))
    await click(buttonByText(profile, '保存角色'))
    await vi.waitFor(() => expect(removeCalls()).toHaveLength(1))
    await vi.waitFor(() => expect(draft()).toBeUndefined())
    expect(savedAvatar).toBeNull()
    expect(q('span.cast-profile-avatar')?.textContent).toBe('林')

    // 选择失败：错误在档案头 role=alert 可读，不产生草稿
    chooseFails = true
    await click(buttonByText(profile, '选择头像'))
    await vi.waitFor(() => expect(profile.querySelector('.cast-profile-error[role="alert"]')?.textContent).toContain('PNG'))
    expect(draft()).toBeUndefined()
    expect(q('img.cast-profile-avatar')).toBeNull()
    expectNoOverflow(profile, '头像失败后角色档案')
    expectTouch(profile, '头像失败后角色档案')
  })
})
