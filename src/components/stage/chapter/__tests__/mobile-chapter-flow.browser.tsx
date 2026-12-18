/* eslint-disable react-refresh/only-export-components -- 测试内联 Harness 组件不需要 Fast Refresh */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../../../styles/mobile.css'
import StageShell from '../../StageShell'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import type { ReplacementImpact } from '../../../../shared/chapter-reopen'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLayoutStore } from '../../../../stores/layout-store'
import { useLLMStore } from '../../../../stores/llm-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { navigate } from '../../../../stores/navigation/navigation-intents'
import { openDraftTab } from '../../../../stores/open-draft-tab'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import { toast } from '../../../ui/Toast'
import { BLUEPRINT, ORIGINAL, REVISED, SESSION, chapterProject, createChapterBackend, generationModel, reopenOf } from './chapter-fixture'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const restores = [useEditorStore, useLayoutStore, useLLMStore, useLocaleStore, useStageStore, useProjectStore, useDraftStore, useWorkflowStore].map(store => {
  const typed = store as StoreApi<unknown>
  const state = typed.getState()
  return () => typed.setState(state, true)
})

let root: Root | undefined
let host: HTMLDivElement | undefined
let backend: ReturnType<typeof createChapterBackend>
let startWorkflow: ReturnType<typeof vi.fn>

beforeEach(async () => {
  backend = createChapterBackend()
  const answer = backend.invoke.getMockImplementation()!
  backend.invoke.mockImplementation(async (channel, ...args) => {
    try {
      return await answer(channel, ...args)
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('unexpected IPC')) throw error
      return channel.endsWith('-list') || channel.endsWith('get-all') ? [] : undefined
    }
  })
  backend.install()
  startWorkflow = vi.fn(async () => 'chapter-run')
  useLocaleStore.setState({ interfaceLocale: 'zh-CN', locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: chapterProject(), recentProjects: [] })
  setActiveProjectSessionContext(SESSION)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useLayoutStore.setState({ sidebarView: 'project', settingsOpen: false })
  useStageStore.setState({ work: null, spineFacts: null, chapterRequest: null, writeRequest: null, sheet: null, palette: null, focus: false, proseFind: null, mergeChoices: {} })
  useLLMStore.setState({ models: [generationModel('grok')], defaultModelId: 'grok', loaded: true })
  useWorkflowStore.setState({ activeRuns: [], history: [], startWorkflow: startWorkflow as never, addLog: vi.fn() as never, getResourceConflict: (() => null) as never })
  vi.spyOn(toast, 'success').mockImplementation(() => 'toast')
  vi.spyOn(toast, 'error').mockImplementation(() => 'toast')
  vi.spyOn(toast, 'info').mockImplementation(() => 'toast')
  vi.spyOn(toast, 'warning').mockImplementation(() => 'toast')
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  document.querySelectorAll('[data-test-layer]').forEach(node => node.remove())
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

async function mountShell(width: number, height: number) {
  await page.viewport(width, height)
  host = document.createElement('div')
  host.style.cssText = `width:${width}px;height:${height}px;display:flex`
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageShell theme="light" />))
}

async function openDraft(draftId: number) {
  await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
  const draft = Object.values(useDraftStore.getState().draftsByChapter).flat().find(candidate => candidate.id === draftId)!
  await act(async () => { await openDraftTab(draft, `第 ${draft.chapterNumber} 章 · 雨夜车站`, SESSION) })
}

const activeTab = () => useEditorStore.getState().tabs.find(tab => tab.id === useEditorStore.getState().activeTabId)
const writes = (channel: string) => backend.writes(channel)
const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
const click = (name: string | RegExp) => act(async () => button(name).click())
const clickEl = (element: Element | null | undefined) => act(async () => {
  expect(element).toBeTruthy()
  ;(element as HTMLElement).click()
})
const sheet = (selector: string) => document.querySelector<HTMLElement>(selector)
const waitSheet = async (selector: string) => {
  await expect.poll(() => sheet(selector)).not.toBeNull()
  await expect.poll(() => getComputedStyle(sheet(selector)!).transform).toBe('none')
  return sheet(selector)!
}
const rectOf = (element: Element | null | undefined) => {
  expect(element).toBeTruthy()
  return (element as HTMLElement).getBoundingClientRect()
}
const expectTouchTargets = (container: ParentNode) => {
  const controls = [...container.querySelectorAll<HTMLElement>('button, [role="button"], summary, select, input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]), textarea')]
    .filter(element => element.getClientRects().length > 0 && !element.hasAttribute('hidden'))
  for (const element of controls) {
    const rect = element.getBoundingClientRect()
    expect(rect.height, `${element.tagName} ${element.textContent?.slice(0, 24) ?? element.getAttribute('aria-label') ?? ''}`).toBeGreaterThanOrEqual(43.5)
  }
}
const expectNoOverflow = (container: HTMLElement) => {
  expect(container.scrollWidth, container.className).toBeLessThanOrEqual(container.clientWidth + 1)
}
const impactOnThree = (overrides: Partial<ReplacementImpact> = {}): ReplacementImpact => ({
  chapterNumber: 3, finalizationId: null, laterChapters: [4, 6, 7, 8, 10], blueprintOnlyChapters: [9], characters: ['林舟', '老周'],
  unmovedConfirmations: [{ threadTitle: '匿名信', evidence: '他想起母亲说过，这座车站在三十年前就该拆了。' }],
  ...overrides,
})

async function seedLaterChapters() {
  const titles: Record<number, string> = { 4: '潮声', 5: '夜路', 6: '旧信', 7: '归航', 8: '灯塔', 9: '暗门', 10: '尾声' }
  backend.state.laterBlueprints = [4, 5, 6, 7, 8, 9, 10].map(chapterNumber => ({ ...BLUEPRINT, chapterNumber, title: titles[chapterNumber]! }))
  backend.addDraft({ status: 'finalized', chapterNumber: 4, version: 1, content: '潮声。', createdAt: '2026-10-14 09:00:00', updatedAt: '2026-10-14 09:00:00' })
  backend.addDraft({ status: 'draft', chapterNumber: 6, version: 1, content: '旧信。', createdAt: '2026-10-14 09:10:00', updatedAt: '2026-10-14 09:10:00' })
}

describe('移动章节后半程流程（390×844 移动壳）', () => {
  it('D-11 定稿确认底部抽屉：三后果/章名行/未保存提示；再看看不丢修改；章名在别处改了回抽屉再确认后才提交', async () => {
    const draft = backend.addDraft({ status: 'revised' })
    await mountShell(390, 844)
    await openDraft(draft.id)
    await expect.poll(() => host!.querySelector('.stage-ch-actions')).not.toBeNull()
    const edited = `${ORIGINAL}\n\n还没保存的一句。`
    await act(async () => useEditorStore.getState().updateTabContent(activeTab()!.id, edited))
    await expect.element(button('定稿')).toBeVisible()
    await click('定稿')
    const panel = await waitSheet('.pk-mcf-finalize-sheet')
    expect(panel.classList.contains('pk-m-sheet')).toBe(true)
    expect(panel.getAttribute('role')).toBe('dialog')
    expect(panel.getAttribute('aria-modal')).toBe('true')
    const panelRect = rectOf(panel)
    expect(panelRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(panelRect.right).toBeLessThanOrEqual(390.5)
    expect(Math.abs(panelRect.bottom - 844)).toBeLessThanOrEqual(1.5)
    expect(panelRect.height).toBeGreaterThanOrEqual(760)
    expect(panelRect.height).toBeLessThanOrEqual(785)
    expect(getComputedStyle(panel).borderRadius.startsWith('20px')).toBe(true)
    const close = panel.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!
    expect(rectOf(close).width).toBeGreaterThanOrEqual(43.5)
    expect(rectOf(close).height).toBeGreaterThanOrEqual(43.5)

    // 标题、说明、章名行、三条提交后果、未保存提示
    expect(panel.querySelector('.pk-m-sheet-title')?.textContent).toBe('定稿第 3 章？')
    expect(panel.querySelector('.pk-m-sheet-sub')?.textContent).toContain('定稿是这部作品里的一次提交。提交后本章只读，后面的章节都以它为准。')
    const body = panel.querySelector<HTMLElement>('.pk-mcf-finalize-body')!
    expect(body.textContent).toContain('章名：《雨夜车站》')
    const rename = [...body.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === '改章名')!
    expect(rectOf(rename).height).toBeGreaterThanOrEqual(43.5)
    expect(body.querySelector('.stage-ch-commit')?.textContent).toContain('写入正文。')
    expect(body.querySelector('.stage-ch-commit')?.textContent).toContain('自动做定稿后处理。')
    expect(body.querySelector('.stage-ch-commit')?.textContent).toContain('之后不能直接修改。')
    expect(body.querySelector('.stage-ch-commit')?.textContent).toMatch(/这 [\d,]+ ?字成为第 3 章正文，同时保存为正文文件。/)
    expect(body.textContent).toContain('还没保存的修改会一并定稿')
    expect(body.textContent).toContain('定稿以你现在看到的正文为准。')
    expectNoOverflow(body)
    expectTouchTargets(panel)

    // 底栏固定可见：再看看（默认焦点） / 确认定稿（带箭头）
    const foot = panel.querySelector<HTMLElement>('.pk-m-sheet-foot')!
    const footRect = rectOf(foot)
    expect(footRect.bottom).toBeLessThanOrEqual(844.5)
    expect(footRect.top).toBeGreaterThan(740)
    const notYet = [...foot.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === '再看看')!
    const confirm = [...foot.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === '确认定稿')!
    expect(rectOf(notYet).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(confirm).height).toBeGreaterThanOrEqual(47.5)
    expect(confirm.textContent).not.toBe('确认定稿 →')
    expect(confirm.textContent).toBe('确认定稿')
    expect(confirm.querySelector('svg')).not.toBeNull()
    await expect.poll(() => document.activeElement?.textContent?.trim()).toBe('再看看')

    // 再看看：关闭抽屉，未保存正文保留，不发定稿工作流
    await clickEl(notYet)
    await expect.poll(() => sheet('.pk-mcf-finalize-sheet')).toBeNull()
    expect(activeTab()?.content).toBe(edited)
    expect(activeTab()?.dirty).toBe(true)
    expect(startWorkflow).not.toHaveBeenCalled()

    // 再次打开确认抽屉；期间章名在别处改了：第一次确认只换新章名并提醒再确认，第二次才提交
    await click('定稿')
    await waitSheet('.pk-mcf-finalize-sheet')
    expect(sheet('.pk-mcf-finalize-sheet')?.textContent).toContain('章名：《雨夜车站》')
    backend.state.blueprint = { ...BLUEPRINT, title: '别处改的章名' }
    await act(async () => [...sheet('.pk-mcf-finalize-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-m-sheet-foot button')].find(node => node.textContent?.trim() === '确认定稿')!.click())
    await expect.poll(() => sheet('.pk-mcf-finalize-sheet')?.textContent).toContain('章名：《别处改的章名》')
    expect(sheet('.pk-mcf-finalize-sheet')?.textContent).toContain('章名刚才改过了，请再确认一次。')
    expect(startWorkflow).not.toHaveBeenCalled()
    const retryConfirm = [...sheet('.pk-mcf-finalize-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-m-sheet-foot button')].find(node => node.textContent?.trim() === '确认定稿')!
    await clickEl(retryConfirm)
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    await expect.poll(() => sheet('.pk-mcf-finalize-sheet')).toBeNull()
    expect((startWorkflow.mock.calls[0]?.[0] as { title?: string } | undefined)?.title).toBe('第 3 章 · 定稿')
    expect(writes('db:blueprint-get').length).toBeGreaterThanOrEqual(2)
  })

  it('D-11 定稿抽屉里点改章名：移动端打开改章名底部抽屉（非居中框）；关闭回到定稿抽屉；用自拟章名后回定稿抽屉显示新章名与再确认警告', async () => {
    const draft = backend.addDraft({ status: 'revised' })
    await mountShell(390, 844)
    await openDraft(draft.id)
    await click('定稿')
    await waitSheet('.pk-mcf-finalize-sheet')

    const rename = [...sheet('.pk-mcf-finalize-sheet')!.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === '改章名')!
    await clickEl(rename)
    const retitle = await waitSheet('.pk-mcf-retitle-sheet')
    await expect.poll(() => sheet('.pk-mcf-finalize-sheet')).toBeNull()
    expect(retitle.classList.contains('pk-m-sheet')).toBe(true)
    expect(retitle.querySelector('.pk-m-sheet-title')?.textContent).toBe('改章名')
    const retitleRect = rectOf(retitle)
    expect(retitleRect.right).toBeLessThanOrEqual(390.5)
    expect(Math.abs(retitleRect.bottom - 844)).toBeLessThanOrEqual(1.5)
    expect(retitle.querySelector('.stage-ch-titles')).not.toBeNull()
    expect(retitle.querySelector<HTMLInputElement>('.stage-ch-owntitle')).not.toBeNull()
    expect(retitle.querySelector<HTMLInputElement>('.stage-ch-owntitle')!.closest('.stage-ch-titleoption')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(47.5)
    expectTouchTargets(retitle)

    // 关闭改章名 → 回到定稿确认抽屉，确认内容还在
    const closeRetitle = [...retitle.querySelectorAll<HTMLButtonElement>('.pk-m-sheet-foot button')].find(node => node.textContent?.trim() === '关闭')!
    await clickEl(closeRetitle)
    await waitSheet('.pk-mcf-finalize-sheet')
    expect(sheet('.pk-mcf-retitle-sheet')).toBeNull()
    expect(sheet('.pk-mcf-finalize-sheet')?.textContent).toContain('章名：《雨夜车站》')

    // 再点改章名：自己写一个章名并应用 → 回到定稿抽屉显示新章名 + 警告「章名刚才改过了，请再确认一次。」
    const renameAgain = [...sheet('.pk-mcf-finalize-sheet')!.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === '改章名')!
    await clickEl(renameAgain)
    await waitSheet('.pk-mcf-retitle-sheet')
    const own = sheet('.pk-mcf-retitle-sheet')!.querySelector<HTMLInputElement>('.stage-ch-owntitle')!
    await act(async () => {
      own.focus()
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(own, '末班车不停')
      own.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const apply = [...sheet('.pk-mcf-retitle-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-m-sheet-foot button')].find(node => node.textContent?.trim() === '用这个章名')!
    await expect.poll(() => apply.disabled).toBe(false)
    await clickEl(apply)
    await waitSheet('.pk-mcf-finalize-sheet')
    await expect.poll(() => sheet('.pk-mcf-finalize-sheet')?.textContent).toContain('章名：《末班车不停》')
    expect(sheet('.pk-mcf-finalize-sheet')?.textContent).toContain('章名刚才改过了，请再确认一次。')
    expect(sheet('.pk-mcf-retitle-sheet')).toBeNull()
    expect(backend.state.blueprint?.title).toBe('末班车不停')
  })

  it('D-11 定稿后处理：390px 单列逐步状态（完成/处理中/失败原因）、重试失败步骤与行内重试；全部完成默认折叠成一行可展开', async () => {
    const failed = backend.addDraft({ status: 'finalized' })
    backend.state.postProcess = { steps: [
      { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
      { stepKey: 'kb_import', label: '导入知识库', ok: false },
      { stepKey: 'character_cards', label: '角色状态更新', ok: false, attemptCount: 1, errorMsg: 'PROJECT_SESSION_STALE' },
    ] }
    await mountShell(390, 844)
    await openDraft(failed.id)
    await expect.poll(() => host!.querySelector('.stage-ch-post-step[data-state="failed"]')).not.toBeNull()

    const card = host!.querySelector<HTMLElement>('.stage-ch-post')!
    expect(card.textContent).toContain('定稿后处理')
    expect(card.textContent).toContain('1 / 3 完成')
    expect(card.getAttribute('data-mobile-collapsed')).toBeNull()
    expect(card.querySelectorAll('.stage-ch-post-step')).toHaveLength(3)
    const rows = [...card.querySelectorAll<HTMLElement>('.stage-ch-post-step')]
    expect(rows.map(row => row.dataset.state)).toEqual(['success', 'pending', 'failed'])
    expect(rows.map(row => row.querySelector('b')?.textContent)).toEqual(['章节剧情要点', '导入知识库', '角色状态更新'])
    expect(rows[0]?.querySelector('.stage-ch-post-detail')?.textContent).toBe('完成')
    expect(rows[1]?.querySelector('.stage-ch-post-detail')?.textContent).toBe('处理中')
    expect(rows[2]?.querySelector('.stage-ch-post-detail')?.textContent).toBe('没有执行，作品切换或重新打开过。请在当前作品里再试。')
    expect(rows[2]?.textContent).not.toMatch(/PROJECT_SESSION_STALE/)
    expect(rows[0]?.querySelector('button')).toBeNull()
    expect(rows[1]?.querySelector('button')).toBeNull()
    const rowRetry = rows[2]!.querySelector<HTMLButtonElement>('button')!
    expect(rowRetry.textContent).toBe('重试')
    const cardRetry = [...card.querySelectorAll<HTMLButtonElement>('.stage-ch-post-head button')].find(node => node.textContent?.includes('重试失败步骤'))!
    expect(rectOf(rowRetry).height).toBeGreaterThanOrEqual(43.5)
    expect(rectOf(cardRetry).height).toBeGreaterThanOrEqual(43.5)
    expectNoOverflow(card)
    expectTouchTargets(card)
    const rowRect = rectOf(rows[2])
    expect(rowRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(rowRect.right).toBeLessThanOrEqual(390.5)

    await clickEl(cardRetry)
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledTimes(1))
    await clickEl(rowRetry)
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledTimes(2))

    // 全部成功：默认折叠为一行 + 计数 + 展开/收起开关
    backend.state.postProcess = { steps: [
      { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
      { stepKey: 'kb_import', label: '导入知识库', ok: true },
      { stepKey: 'character_cards', label: '角色状态更新', ok: true },
    ] }
    const done = backend.addDraft({ status: 'finalized', chapterNumber: 4, version: 1 })
    backend.state.blueprint = { ...BLUEPRINT }
    backend.state.laterBlueprints = [{ ...BLUEPRINT, chapterNumber: 4, title: '潮声' }]
    await act(async () => { await useDraftStore.getState().loadAllDrafts(SESSION.projectPath, SESSION) })
    await openDraft(done.id)
    await expect.poll(() => host!.querySelector('.stage-ch-post[data-mobile-collapsed="true"]')).not.toBeNull()
    const collapsed = host!.querySelector<HTMLElement>('.stage-ch-post[data-mobile-collapsed="true"]')!
    expect(collapsed.textContent).toContain('3 / 3 完成')
    expect(collapsed.querySelector('.stage-ch-post-steps')).toBeNull()
    expect(collapsed.querySelector('.pk-mcf-post-collapsed')?.textContent).toContain('全部完成')
    const toggle = collapsed.querySelector<HTMLButtonElement>('.pk-mcf-post-toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-label')).toBe('展开定稿后处理步骤')
    expect(rectOf(toggle).height).toBeGreaterThanOrEqual(43.5)
    await clickEl(toggle)
    await expect.poll(() => host!.querySelector('.stage-ch-post[data-mobile-collapsed="true"]')).toBeNull()
    const expanded = host!.querySelector<HTMLElement>('.stage-ch-post')!
    expect(expanded.querySelectorAll('.stage-ch-post-step[data-state="success"]')).toHaveLength(3)
    expect(expanded.querySelectorAll('.stage-ch-post-step b')).toHaveLength(3)
    const hide = expanded.querySelector<HTMLButtonElement>('.pk-mcf-post-toggle')!
    expect(hide.getAttribute('aria-expanded')).toBe('true')
    expect(hide.getAttribute('aria-label')).toBe('收起定稿后处理步骤')
    await clickEl(hide)
    await expect.poll(() => host!.querySelector('.stage-ch-post[data-mobile-collapsed="true"]')).not.toBeNull()
  })

  it('D-07 重新打开修改：390px 确认改为底部抽屉（说明/两条要点/取消/重新打开），取消留原定稿，确认后创建并进入重开稿', async () => {
    const final = backend.addDraft({ status: 'finalized' })
    await mountShell(390, 844)
    await openDraft(final.id)
    await click('重新打开修改')
    const panel = await waitSheet('.pk-mcf-reopen-sheet')
    expect(panel.classList.contains('pk-m-sheet')).toBe(true)
    expect(panel.getAttribute('role')).toBe('dialog')
    expect(panel.querySelector('.pk-m-sheet-title')?.textContent).toBe('重新打开第 3 章？')
    expect(panel.querySelector('.pk-m-sheet-sub')?.textContent).toContain('现在的定稿会复制成新稿，照常编辑、审稿、修稿。')
    const panelRect = rectOf(panel)
    expect(panelRect.right).toBeLessThanOrEqual(390.5)
    expect(Math.abs(panelRect.bottom - 844)).toBeLessThanOrEqual(1.5)
    expect(panel.textContent).toContain('后面的章节不会跟着改。')
    expect(panel.textContent).toContain('随时可以放弃。')
    expect(panel.textContent).toContain('在「更多」里放弃修改，第 3 章回到现在的定稿。')
    expectNoOverflow(panel.querySelector<HTMLElement>('.pk-m-sheet-body')!)
    expectTouchTargets(panel)
    const cancel = [...panel.querySelectorAll<HTMLButtonElement>('.pk-m-sheet-foot button')].find(node => node.textContent?.trim() === '取消')!
    const confirm = [...panel.querySelectorAll<HTMLButtonElement>('.pk-m-sheet-foot button')].find(node => node.textContent?.trim() === '重新打开')!
    expect(rectOf(cancel).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(confirm).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(panel.querySelector('.pk-m-sheet-foot')!).bottom).toBeLessThanOrEqual(844.5)
    await expect.poll(() => document.activeElement?.textContent?.trim()).toBe('取消')

    // 取消：不创建重开稿，仍停原定稿
    await clickEl(cancel)
    await expect.poll(() => sheet('.pk-mcf-reopen-sheet')).toBeNull()
    expect(writes('chapter:reopen')).toEqual([])
    expect(activeTab()?.draftId).toBe(final.id)

    // 再打开并确认：发 chapter:reopen，切到新重开稿，显示重开稿 Notice
    await click('重新打开修改')
    await waitSheet('.pk-mcf-reopen-sheet')
    const confirmAgain = [...sheet('.pk-mcf-reopen-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-m-sheet-foot button')].find(node => node.textContent?.trim() === '重新打开')!
    await clickEl(confirmAgain)
    await vi.waitFor(() => expect(writes('chapter:reopen')).toEqual([[{ chapterNumber: 3 }, SESSION.projectPath, SESSION]]))
    const reopened = backend.state.drafts.find(draft => draft.id !== final.id)!
    await vi.waitFor(() => expect(activeTab()?.draftId).toBe(reopened.id))
    expect(sheet('.pk-mcf-reopen-sheet')).toBeNull()
    await expect.element(page.getByText('正在修改已定稿的第 3 章')).toBeVisible()
    await expect.element(page.getByText(/AI 审稿不检查与后续章节的一致性/)).toBeVisible()
  })

  it('D-07 替换定稿影响清单（近全屏）：加载中禁用；三卡（后续章节前 5 条+展开全部 / 角色状态 / 线索确认）、折叠、未保存提示、再看看保留修改；确认替换走原定稿流程', async () => {
    const final = backend.addDraft({ status: 'finalized', version: 1 })
    const reopened = backend.addDraft({ status: 'revised', version: 2, content: REVISED, createdAt: '2026-10-13 20:30:00', ...reopenOf(final) })
    backend.state.preview = impactOnThree()
    let release!: () => void
    backend.state.previewGate = new Promise(resolve => { release = resolve })
    await seedLaterChapters()
    await mountShell(390, 844)
    await openDraft(reopened.id)
    await expect.poll(() => useStageStore.getState().spineFacts).not.toBeNull()
    const unsaved = `${REVISED}\n\n还没保存的一句。`
    await act(async () => useEditorStore.getState().updateTabContent(activeTab()!.id, unsaved))
    await click('定稿')
    const panel = await waitSheet('.pk-mcf-impact-sheet')

    // 加载中：不显示旧影响，占位 3 行，主按钮禁用并显示「正在核对影响…」
    expect(panel.classList.contains('pk-m-sheet')).toBe(true)
    expect(panel.getAttribute('role')).toBe('dialog')
    expect(panel.querySelector('.pk-m-sheet-title')?.textContent).toBe('替换定稿前，请确认影响')
    const panelRect = rectOf(panel)
    expect(Math.abs(panelRect.left)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(panelRect.right - 390)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(panelRect.bottom - 844)).toBeLessThanOrEqual(1.5)
    expect(panelRect.height).toBeGreaterThanOrEqual(760)
    expect(panelRect.height).toBeLessThanOrEqual(785)
    expect(panel.querySelector('.pk-m-sheet-sub')?.textContent).toContain('第 3 章《雨夜车站》 · 新稿 v2 → 替换现定稿（定稿 v1）')
    const loading = panel.querySelector('.pk-mcf-impact-loading')!
    expect(loading.getAttribute('role')).toBe('status')
    expect(loading.textContent).toContain('正在核对影响…')
    expect(loading.querySelectorAll('.pk-mcf-skel-row')).toHaveLength(3)
    const confirmButton = () => sheet('.pk-mcf-impact-sheet')!.querySelector<HTMLButtonElement>('.pk-m-sheet-foot .pi-btn--primary')!
    const notYetButton = () => sheet('.pk-mcf-impact-sheet')!.querySelector<HTMLButtonElement>('.pk-m-sheet-foot .pi-btn--secondary')!
    expect(confirmButton().disabled).toBe(true)
    expect(confirmButton().textContent).toBe('正在核对影响…')
    await act(async () => { release() })
    await expect.poll(() => sheet('.pk-mcf-impact-sheet')?.querySelectorAll('.pk-mcf-impact-card').length).toBe(3)

    await vi.waitFor(() => expect(panel.textContent).toContain('第 4 章'))
    expect(panel.querySelector('.pk-mcf-lead')?.textContent).toContain('原定稿会留在版本历史，标为「已被替换的定稿」，只读；后续章节以新定稿为准。')
    // 三张影响卡标题与计数
    const cards = [...sheet('.pk-mcf-impact-sheet')!.querySelectorAll<HTMLElement>('.pk-mcf-impact-card')]
    expect(cards.map(card => card.dataset.kind)).toEqual(['chapters', 'characters', 'threads'])
    expect(cards.map(card => card.querySelector('.pk-mcf-impact-title')?.textContent)).toEqual(['后续章节6', '角色状态2', '线索确认1'])
    expect(cards.every(card => card.querySelector('.pk-mcf-impact-head')?.getAttribute('aria-expanded') === 'true')).toBe(true)

    // 后续章节：前 5 条 + 展开全部；行内显示章名、状态与影响说明
    const chapterCard = cards[0]!
    expect(chapterCard.querySelectorAll('.pk-mcf-impact-row')).toHaveLength(5)
    const firstRow = chapterCard.querySelector<HTMLElement>('.pk-mcf-impact-row')!
    expect(firstRow.textContent).toContain('第 4 章')
    expect(firstRow.textContent).toContain('潮声')
    expect(firstRow.textContent).toContain('定稿')
    expect(firstRow.textContent).toContain('可能和新内容不符，不会自动修改')
    const sixth = [...chapterCard.querySelectorAll<HTMLElement>('.pk-mcf-impact-row')].find(row => row.textContent?.includes('第 9 章'))
    expect(sixth).toBeUndefined()
    const more = chapterCard.querySelector<HTMLButtonElement>('.pk-mcf-impact-more')!
    expect(more.textContent).toBe('展开全部（共 6 章）')
    expect(rectOf(more).height).toBeGreaterThanOrEqual(43.5)
    await clickEl(more)
    expect(chapterCard.querySelectorAll('.pk-mcf-impact-row')).toHaveLength(6)
    const planned = [...chapterCard.querySelectorAll<HTMLElement>('.pk-mcf-impact-row')].find(row => row.textContent?.includes('第 9 章'))!
    expect(planned.textContent).toContain('暗门')
    expect(planned.textContent).toContain('待写')
    expect(planned.textContent).toContain('只有蓝图，蓝图可能需调整')
    await clickEl(chapterCard.querySelector<HTMLButtonElement>('.pk-mcf-impact-more')!)
    expect(chapterCard.querySelectorAll('.pk-mcf-impact-row')).toHaveLength(5)

    // 角色状态 / 线索确认
    expect(cards[1]!.textContent).toContain('林舟')
    expect(cards[1]!.textContent).toContain('老周')
    expect(cards[1]!.textContent).toContain('林舟、老周的当前状态来自后续章节，没有按新内容重算。')
    expect(cards[2]!.textContent).toContain('匿名信')
    expect(cards[2]!.textContent).toContain('这些线索确认的证据已不在新正文里，不再计入线索进度；替换后可重新确认回收。')

    // 折叠卡：收起不丢计数，再展开
    await clickEl(chapterCard.querySelector<HTMLButtonElement>('.pk-mcf-impact-head')!)
    expect(chapterCard.querySelector('.pk-mcf-impact-head')?.getAttribute('aria-expanded')).toBe('false')
    expect(chapterCard.querySelector('.pk-mcf-impact-row')).toBeNull()
    expect(chapterCard.querySelector('.pk-mcf-impact-title')?.textContent).toBe('后续章节6')
    await clickEl(chapterCard.querySelector<HTMLButtonElement>('.pk-mcf-impact-head')!)
    expect(chapterCard.querySelectorAll('.pk-mcf-impact-row')).toHaveLength(5)

    // 底部未保存提示 + 固定底栏按钮
    const foot = sheet('.pk-mcf-impact-sheet')!.querySelector<HTMLElement>('.pk-m-sheet-foot')!
    expect(foot.textContent).toContain('未保存的修改会一并定稿 · 定稿以你现在看到的正文为准')
    expect(rectOf(foot).bottom).toBeLessThanOrEqual(844.5)
    expect(rectOf(notYetButton()).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(confirmButton()).height).toBeGreaterThanOrEqual(47.5)
    expect(confirmButton().disabled).toBe(false)
    expect(confirmButton().textContent).toBe('确认替换定稿')
    expect(confirmButton().querySelector('svg')).not.toBeNull()
    expect(panel.querySelector('.pk-m-sheet-body')!.scrollWidth).toBeLessThanOrEqual(panel.querySelector<HTMLElement>('.pk-m-sheet-body')!.clientWidth + 1)
    expectTouchTargets(sheet('.pk-mcf-impact-sheet')!)
    expect(writes('chapter:replacement-impact-preview').map(([draftId, content]) => [draftId, content])).toEqual([[reopened.id, unsaved]])

    // 再看看：回编辑保留重开稿与未保存修改；再次定稿重新请求预览
    await clickEl(notYetButton())
    await expect.poll(() => sheet('.pk-mcf-impact-sheet')).toBeNull()
    expect(activeTab()?.draftId).toBe(reopened.id)
    expect(activeTab()?.content).toBe(unsaved)
    expect(activeTab()?.dirty).toBe(true)
    expect(startWorkflow).not.toHaveBeenCalled()

    await click('定稿')
    await expect.poll(() => sheet('.pk-mcf-impact-sheet')).not.toBeNull()
    await expect.poll(() => sheet('.pk-mcf-impact-sheet')?.querySelectorAll('.pk-mcf-impact-card').length).toBe(3)
    await vi.waitFor(() => expect(writes('chapter:replacement-impact-preview')).toHaveLength(2))
    const finalConfirm = sheet('.pk-mcf-impact-sheet')!.querySelector<HTMLButtonElement>('.pk-m-sheet-foot .pi-btn--primary')!
    expect(finalConfirm.textContent).toBe('确认替换定稿')
    expect(finalConfirm.disabled).toBe(false)
    await clickEl(finalConfirm)
    await vi.waitFor(() => expect(startWorkflow).toHaveBeenCalledOnce())
    await expect.poll(() => sheet('.pk-mcf-impact-sheet')).toBeNull()
  })

  it('D-07 影响清单读取失败：显示「影响清单没读出来」并禁用确认替换，重试成功后恢复可确认；全空时三节显示无影响', async () => {
    const final = backend.addDraft({ status: 'finalized', version: 1 })
    const reopened = backend.addDraft({ status: 'revised', version: 2, content: REVISED, createdAt: '2026-10-13 20:30:00', ...reopenOf(final) })
    let fail!: (error: Error) => void
    backend.state.previewGate = new Promise((_resolve, reject) => { fail = reject })
    backend.state.preview = impactOnThree()
    await mountShell(390, 844)
    await openDraft(reopened.id)
    await click('定稿')
    const failurePanel = await waitSheet('.pk-mcf-impact-sheet')
    expect(failurePanel.getAttribute('role')).toBe('dialog')
    await vi.waitFor(() => expect(writes('chapter:replacement-impact-preview')).toHaveLength(1))
    await act(async () => { fail(new Error('IPC_UNAVAILABLE')) })
    await expect.poll(() => sheet('.pk-mcf-impact-sheet .pk-mcf-impact-error')).not.toBeNull()
    const errorBox = sheet('.pk-mcf-impact-sheet .pk-mcf-impact-error')!
    expect(errorBox.getAttribute('role')).toBe('alert')
    expect(errorBox.textContent).toContain('影响清单没读出来')
    expect(errorBox.textContent).toContain('先重试或回编辑页')
    const footerConfirm = () => sheet('.pk-mcf-impact-sheet')!.querySelector<HTMLButtonElement>('.pk-m-sheet-foot .pi-btn--primary')!
    expect(footerConfirm().disabled).toBe(true)
    expect(footerConfirm().textContent).toBe('确认替换定稿')
    expect(sheet('.pk-mcf-impact-sheet')!.querySelectorAll('.pk-mcf-impact-card')).toHaveLength(0)
    const retry = [...errorBox.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === '重试')!
    expect(rectOf(retry).height).toBeGreaterThanOrEqual(43.5)
    const back = [...errorBox.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === '返回')!
    expect(rectOf(back).height).toBeGreaterThanOrEqual(43.5)
    expectTouchTargets(sheet('.pk-mcf-impact-sheet')!)
    expectNoOverflow(sheet('.pk-mcf-impact-sheet .pk-m-sheet-body')!)

    // 重试成功回来：三卡恢复，主按钮可用
    backend.state.previewGate = null
    await clickEl(retry)
    await expect.poll(() => sheet('.pk-mcf-impact-sheet')?.querySelectorAll('.pk-mcf-impact-card').length).toBe(3)
    await vi.waitFor(() => expect(writes('chapter:replacement-impact-preview')).toHaveLength(2))
    expect(footerConfirm().disabled).toBe(false)
    expect(sheet('.pk-mcf-impact-sheet .pk-mcf-impact-error')).toBeNull()
    // 点遮罩不关闭影响清单（防误触跳过）
    await act(async () => sheet('.pk-m-sheet-scrim')!.click())
    expect(sheet('.pk-mcf-impact-sheet')).not.toBeNull()
    await click('再看看')
    await expect.poll(() => sheet('.pk-mcf-impact-sheet')).toBeNull()

    // 全空影响：不隐藏分节，三节写「无影响」，顶部说明替换不影响当前后续内容，主按钮可用
    backend.state.preview = impactOnThree({ laterChapters: [], blueprintOnlyChapters: [], characters: [], unmovedConfirmations: [] })
    await click('定稿')
    await expect.poll(() => sheet('.pk-mcf-impact-sheet')?.querySelectorAll('.pk-mcf-impact-card').length).toBe(3)
    const emptyPanel = sheet('.pk-mcf-impact-sheet')!
    expect(emptyPanel.querySelector('.pk-mcf-impact-none')?.textContent).toBe('替换定稿不会影响当前后续内容。')
    expect(emptyPanel.querySelector('.pk-mcf-impact-card[data-kind="chapters"]')?.textContent).toContain('后续章节暂不受影响')
    expect(emptyPanel.querySelector('.pk-mcf-impact-card[data-kind="characters"]')?.textContent).toContain('没有需要更新的角色状态')
    expect(emptyPanel.querySelector('.pk-mcf-impact-card[data-kind="threads"]')?.textContent).toContain('本章没有已确认的线索事件')
    expect(footerConfirm().disabled).toBe(false)
  })

  it('章节目录抽屉 + 版本切换底部抽屉：移动壳隐藏桌面标签条；目录可切到有稿/无稿章（含蓝图页）；版本抽屉切版本、显示已归档、未保存切换确认走底部抽屉', async () => {
    const archived = backend.addDraft({ status: 'archived', version: 1, content: '旧稿。', createdAt: '2026-10-12 08:00:00', updatedAt: '2026-10-12 08:00:00' })
    const superseded = backend.addDraft({ status: 'superseded', version: 2, content: '被替换稿。', createdAt: '2026-10-13 08:00:00', updatedAt: '2026-10-13 08:00:00' })
    const current = backend.addDraft({ status: 'finalized', version: 3, content: '现在的定稿。', createdAt: '2026-10-14 08:00:00', updatedAt: '2026-10-14 08:00:00', chapterTitle: '雨夜车站' })
    backend.state.laterBlueprints = [
      { ...BLUEPRINT, chapterNumber: 4, title: '潮声' },
      { ...BLUEPRINT, chapterNumber: 5, title: '归航' },
    ]
    const fourth = backend.addDraft({ status: 'draft', chapterNumber: 4, version: 1, content: '潮声初稿。', createdAt: '2026-10-14 09:00:00', updatedAt: '2026-10-14 09:00:00' })
    await mountShell(390, 844)
    await openDraft(current.id)
    await expect.poll(() => useStageStore.getState().spineFacts).not.toBeNull()
    await expect.poll(() => host!.querySelector('.pk-mcf-toc-trigger')).not.toBeNull()

    // 章头：章节目录触发按钮 ≥44；移动壳无桌面标签条（即使打开两个标签也不显示桌面条）
    const trigger = host!.querySelector<HTMLButtonElement>('.pk-mcf-toc-trigger')!
    expect(trigger.textContent).toBe('章节目录')
    expect(rectOf(trigger).height).toBeGreaterThanOrEqual(43.5)
    expect(rectOf(trigger).right).toBeLessThanOrEqual(390.5)
    // 打开发稿章节 4 的标签再回到第 3 章：桌面标签条节点存在但移动壳隐藏
    await act(async () => { navigate({ kind: 'chapter', chapterNumber: 4 }) })
    await vi.waitFor(() => expect(activeTab()?.draftId).toBe(fourth.id))
    await expect.poll(() => host!.querySelector('.stage-tabbar')).not.toBeNull()
    expect(getComputedStyle(host!.querySelector<HTMLElement>('.stage-tabbar')!).display).toBe('none')
    await click('章节目录')
    const toc = await waitSheet('.pk-mcf-toc-sheet')
    expect(toc.querySelector('.pk-m-sheet-title')?.textContent).toBe('章节目录')
    expect(toc.querySelector('.pk-m-sheet-sub')?.textContent).toBe('共 3 章 · 已定稿 1 章')
    const tocItems = () => [...sheet('.pk-mcf-toc-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-mcf-toc-item')]
    expect(tocItems()).toHaveLength(3)
    expect(tocItems().map(item => item.querySelector('.pk-mcf-toc-title')?.textContent)).toEqual(['雨夜车站', '潮声', '归航'])
    expect(tocItems().map(item => item.querySelector('.pk-mcf-toc-status')?.textContent)).toEqual(['定稿', '待审稿', '待写'])
    const fourthItem = tocItems()[1]!
    expect(fourthItem.getAttribute('aria-current')).toBe('page')
    expect(fourthItem.dataset.current).toBe('true')
    expect(fourthItem.textContent).toContain('当前')
    for (const item of tocItems()) {
      expect(rectOf(item).height).toBeGreaterThanOrEqual(55.5)
      expect(rectOf(item).right).toBeLessThanOrEqual(390.5)
    }
    expectNoOverflow(toc.querySelector<HTMLElement>('.pk-mcf-toc-body')!)
    expectTouchTargets(toc)
    // 切回第 3 章（当前定稿）
    await clickEl(tocItems()[0]!)
    await expect.poll(() => sheet('.pk-mcf-toc-sheet')).toBeNull()
    await vi.waitFor(() => expect(activeTab()?.draftId).toBe(current.id))
    await expect.poll(() => host!.querySelector('.stage-ch-title')?.textContent).toBe('雨夜车站')

    // 目录切到无草稿的第 5 章 → 打开蓝图页（ChapterPlan），仍有章节目录入口
    await click('章节目录')
    await waitSheet('.pk-mcf-toc-sheet')
    await expect.poll(() => sheet('.pk-mcf-toc-sheet')?.querySelectorAll('.pk-mcf-toc-item').length).toBe(3)
    await clickEl(sheet('.pk-mcf-toc-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-mcf-toc-item')[2]!)
    await vi.waitFor(() => expect(activeTab()?.chapterNumber).toBe(5))
    await vi.waitFor(() => expect(activeTab()?.filePath).toBeUndefined())
    await expect.poll(() => host!.querySelector('.stage-ch-plan')).not.toBeNull()
    expect(host!.querySelector('.pk-mcf-toc-trigger')).not.toBeNull()
    expect(host!.querySelector('.stage-ch-title')?.textContent).toBe('归航')

    // 回到第 3 章再验证版本切换抽屉
    await click('章节目录')
    await waitSheet('.pk-mcf-toc-sheet')
    await expect.poll(() => sheet('.pk-mcf-toc-sheet')?.querySelectorAll('.pk-mcf-toc-item').length).toBe(3)
    await clickEl(sheet('.pk-mcf-toc-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-mcf-toc-item')[0]!)
    await vi.waitFor(() => expect(activeTab()?.draftId).toBe(current.id))
    await expect.poll(() => host!.querySelector('.stage-ch-version')).not.toBeNull()
    const versionTrigger = host!.querySelector<HTMLButtonElement>('.stage-ch-version')!
    expect(rectOf(versionTrigger).height).toBeGreaterThanOrEqual(43.5)
    expect(versionTrigger.getAttribute('aria-haspopup')).toBe('dialog')
    await clickEl(versionTrigger)
    const versionSheet = await waitSheet('.pk-mcf-version-sheet')
    expect(versionSheet.querySelector('.pk-m-sheet-title')?.textContent).toBe('本章版本')
    expect(versionSheet.querySelector('.pk-m-sheet-sub')?.textContent).toBe('定稿 · 5 字 · 雨夜车站')
    expect(versionSheet.querySelector('.pi-menu')).toBeNull()
    const rows = () => [...sheet('.pk-mcf-version-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-mcf-version-row')]
    expect(rows()).toHaveLength(2)
    expect(rows()[0]!.textContent).toContain('定稿 v3')
    expect(rows()[0]!.textContent).toContain('当前')
    expect(rows()[0]!.textContent).toContain('6 字')
    expect(rows()[0]!.getAttribute('aria-current')).toBe('true')
    expect(rows()[1]!.textContent).toContain('已被替换的定稿 v2')
    expect(rows()[1]!.textContent).toMatch(/\d+ 字 · \d+\/\d+ \d{2}:\d{2}/)
    for (const row of rows()) {
      expect(rectOf(row).height).toBeGreaterThanOrEqual(55.5)
      expect(rectOf(row).right).toBeLessThanOrEqual(390.5)
    }
    const archivedToggle = sheet('.pk-mcf-version-sheet')!.querySelector<HTMLButtonElement>('.pk-mcf-version-archived')!
    expect(archivedToggle.textContent).toContain('显示已归档（1）')
    expect(archivedToggle.getAttribute('aria-pressed')).toBe('false')
    expect(rectOf(archivedToggle).height).toBeGreaterThanOrEqual(43.5)
    await clickEl(archivedToggle)
    expect(rows()).toHaveLength(3)
    expect(rows()[2]!.textContent).toContain('已归档 v1')
    expect(archivedToggle.getAttribute('aria-pressed')).toBe('true')
    expectTouchTargets(sheet('.pk-mcf-version-sheet')!)
    expectNoOverflow(sheet('.pk-mcf-version-sheet .pk-m-sheet-body')!)

    // 切到「已被替换的定稿 v2」：无未保存修改直接切换，抽屉关闭
    await clickEl(rows().find(row => row.textContent?.includes('已被替换的定稿 v2'))!)
    await vi.waitFor(() => expect(activeTab()?.draftId).toBe(superseded.id))
    await expect.poll(() => sheet('.pk-mcf-version-sheet')).toBeNull()

    // 有未保存修改时切换：确认走底部抽屉（继续编辑 / 放弃修改并切换 / 保存并切换）
    await act(async () => useEditorStore.getState().updateTabContent(activeTab()!.id, '被替换稿。\n\n未保存。'))
    await expect.poll(() => host!.querySelector('.stage-ch-version')).not.toBeNull()
    await clickEl(host!.querySelector<HTMLButtonElement>('.stage-ch-version')!)
    await waitSheet('.pk-mcf-version-sheet')
    const targetRow = [...sheet('.pk-mcf-version-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-mcf-version-row')].find(row => row.textContent?.includes('定稿 v3'))!
    await clickEl(targetRow)
    const confirmPanel = await waitSheet('.pk-mcf-version-confirm-sheet')
    await expect.poll(() => sheet('.pk-mcf-version-sheet')).toBeNull()
    expect(confirmPanel.getAttribute('role')).toBe('dialog')
    expect(confirmPanel.querySelector('.pk-m-sheet-title')?.textContent).toBe('切换前保存修改？')
    expect(confirmPanel.querySelector('.pk-m-sheet-sub')?.textContent).toBe('「已被替换的定稿 v2 · 7 字」有未保存的修改。保存后再打开定稿 v3，或放弃这些修改。')
    const confirmButtons = [...confirmPanel.querySelectorAll<HTMLButtonElement>('.pk-m-sheet-foot button')]
    expect(confirmButtons.map(node => node.textContent)).toEqual(['继续编辑', '放弃修改并切换', '保存并切换'])
    for (const node of confirmButtons) expect(rectOf(node).height).toBeGreaterThanOrEqual(43.5)
    expectTouchTargets(confirmPanel)
    // 继续编辑：留在原稿，未保存内容保留
    await clickEl(confirmButtons[0]!)
    await expect.poll(() => sheet('.pk-mcf-version-confirm-sheet')).toBeNull()
    expect(activeTab()?.draftId).toBe(superseded.id)
    expect(activeTab()?.content).toBe('被替换稿。\n\n未保存。')
    // 再选一次并放弃修改并切换：切到定稿 v3，不发保存
    await clickEl(host!.querySelector<HTMLButtonElement>('.stage-ch-version')!)
    await waitSheet('.pk-mcf-version-sheet')
    const targetRowAgain = [...sheet('.pk-mcf-version-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-mcf-version-row')].find(row => row.textContent?.includes('定稿 v3'))!
    await clickEl(targetRowAgain)
    await waitSheet('.pk-mcf-version-confirm-sheet')
    const discard = [...sheet('.pk-mcf-version-confirm-sheet')!.querySelectorAll<HTMLButtonElement>('.pk-m-sheet-foot button')].find(node => node.textContent === '放弃修改并切换')!
    await clickEl(discard)
    await vi.waitFor(() => expect(activeTab()?.draftId).toBe(current.id))
    await expect.poll(() => sheet('.pk-mcf-version-confirm-sheet')).toBeNull()
    expect(writes('db:draft-update-content').some(([id]) => id === superseded.id)).toBe(false)
    expect(archived.version).toBe(1)
  })

  it('1280px 桌面零回归：定稿/重开/版本仍是居中 InkDialog 与锚定菜单，后处理卡不折叠，无移动节点，标签条可见', async () => {
    const final = backend.addDraft({ status: 'finalized', version: 1 })
    const reopened = backend.addDraft({ status: 'revised', version: 2, content: REVISED, createdAt: '2026-10-13 20:30:00', ...reopenOf(final) })
    const fourth = backend.addDraft({ status: 'revised', chapterNumber: 4, version: 1, content: '潮声初稿。', createdAt: '2026-10-14 09:00:00', updatedAt: '2026-10-14 09:00:00' })
    const fifth = backend.addDraft({ status: 'finalized', chapterNumber: 5, version: 1, content: '归航定稿。', createdAt: '2026-10-14 10:00:00', updatedAt: '2026-10-14 10:00:00' })
    backend.state.laterBlueprints = [
      { ...BLUEPRINT, chapterNumber: 4, title: '潮声' },
      { ...BLUEPRINT, chapterNumber: 5, title: '归航' },
    ]
    backend.state.preview = impactOnThree()
    await mountShell(1280, 800)
    await expect.poll(() => host!.querySelector('.stage-topbar, .stage-shell')).not.toBeNull()
    expect(host!.querySelector<HTMLElement>('.stage-shell')!.dataset.mobile).toBeUndefined()
    expect(host!.querySelector('.pk-mcf-toc-trigger')).toBeNull()
    await openDraft(reopened.id)
    await expect.poll(() => host!.querySelector('.stage-ch-actions')).not.toBeNull()
    expect(host!.querySelector('.pk-mcf-toc-trigger')).toBeNull()

    // 定稿确认仍是居中 InkDialog（.pi-dialog），没有移动底部抽屉
    await click('定稿')
    await expect.poll(() => document.querySelector('.pi-dialog')).not.toBeNull()
    const finalizeDialog = document.querySelector<HTMLElement>('.pi-dialog')!
    expect(finalizeDialog.querySelector('.pi-dialog-title')?.textContent).toBe('定稿第 3 章？')
    expect(document.querySelector('.pk-mcf-sheet, .pk-mcf-impact-sheet, .pk-mcf-finalize-sheet')).toBeNull()
    expect(finalizeDialog.parentElement?.classList.contains('paper-ink')).toBe(true)
    expect(getComputedStyle(finalizeDialog).position).toBe('fixed')
    expect(rectOf(finalizeDialog).width).toBeLessThanOrEqual(480.5)
    expect(finalizeDialog.textContent).toContain('替换正文。')
    await expect.poll(() => document.querySelector('.pi-dialog')?.textContent).toContain('后面的内容不会跟着改')
    expect(finalizeDialog.querySelectorAll('.stage-ch-commit li')).toHaveLength(3)
    await click('再看看')
    await expect.poll(() => document.querySelector('.pi-dialog')).toBeNull()

    // 普通草稿定稿：桌面仍为 InkDialog，按钮确认定稿，点「再看看」关闭
    await openDraft(fourth.id)
    await expect.poll(() => host!.querySelector('.stage-ch-actions')).not.toBeNull()
    await click('定稿')
    await expect.poll(() => document.querySelector('.pi-dialog')).not.toBeNull()
    expect(document.querySelector('.pi-dialog-title')?.textContent).toBe('定稿第 4 章？')
    expect(document.querySelector('.pk-mcf-sheet, .pk-mcf-finalize-sheet')).toBeNull()
    await click('再看看')
    await expect.poll(() => document.querySelector('.pi-dialog')).toBeNull()

    // 桌面版本切换仍是锚定菜单（.pi-menu.stage-ch-versions + menuitemradio），不是底部抽屉
    await expect.poll(() => host!.querySelector('.stage-ch-version')).not.toBeNull()
    const versionTrigger = host!.querySelector<HTMLButtonElement>('.stage-ch-version')!
    expect(versionTrigger.getAttribute('aria-haspopup')).toBe('menu')
    await clickEl(versionTrigger)
    await expect.poll(() => document.querySelector('.pi-menu.stage-ch-versions')).not.toBeNull()
    expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(1)
    expect(document.querySelector('.pk-mcf-version-sheet')).toBeNull()
    await clickEl(host!.querySelector<HTMLButtonElement>('.stage-ch-version'))
    await expect.poll(() => document.querySelector('.pi-menu.stage-ch-versions')).toBeNull()

    // 桌面定稿后：全部成功的后处理卡仍逐步展开（无折叠开关）
    backend.state.postProcess = { steps: [
      { stepKey: 'chapter_notes', label: '章节剧情要点', ok: true },
      { stepKey: 'character_cards', label: '角色状态更新', ok: true },
    ] }
    await openDraft(final.id)
    await expect.poll(() => host!.querySelector('.stage-ch-post .stage-ch-post-step')).not.toBeNull()
    await expect.poll(() => host!.querySelectorAll('.stage-ch-post-step').length).toBeGreaterThan(0)
    expect(host!.querySelector('.stage-ch-post')?.hasAttribute('data-mobile-collapsed')).toBe(false)
    expect(host!.querySelector('.pk-mcf-post-toggle')).toBeNull()
    expect(host!.querySelector('.pk-mcf-post-collapsed')).toBeNull()

    // 桌面重新打开确认仍是居中 InkDialog（第 5 章只有定稿）
    await openDraft(fifth.id)
    await expect.poll(() => host!.querySelector('.stage-ch-actions')).not.toBeNull()
    await click('重新打开修改')
    await expect.poll(() => document.querySelector('.pi-dialog')).not.toBeNull()
    expect(document.querySelector('.pi-dialog-title')?.textContent).toBe('重新打开第 5 章？')
    expect(document.querySelector('.pk-mcf-reopen-sheet, .pk-m-sheet')).toBeNull()
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('.pi-dialog .pi-dialog-foot button')].find(node => node.textContent?.trim() === '取消')!.click())
    await expect.poll(() => document.querySelector('.pi-dialog')).toBeNull()

    // 桌面多标签：标签条可见（移动端才隐藏）
    await expect.poll(() => host!.querySelector('.stage-tabbar')).not.toBeNull()
    expect(getComputedStyle(host!.querySelector<HTMLElement>('.stage-tabbar')!).display).not.toBe('none')
  })
})
