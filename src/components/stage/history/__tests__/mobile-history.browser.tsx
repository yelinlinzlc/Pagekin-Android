import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../../../styles/mobile.css'
import '../../stage.css'
import type { ProjectData } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import { toast } from '../../../ui/Toast'
import StageHistory from '../StageHistory'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const session = { projectId: '雨夜列车', projectPath: 'C:/novels/night-train', leaseId: '本次打开' }

interface Draft { id: number; chapterNumber: number; version: number; status: string; content: string; stale?: boolean }

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useProjectStore, useLocaleStore, useEditorStore, useDraftStore].map(store => snapshot(store as StoreApi<unknown>))

let root: Root | undefined
let host: HTMLDivElement | undefined
let drafts: Draft[]
let chapters: { chapterNumber: number; title: string }[]
let listFailures: Set<number>
let createGate: Promise<void> | null
let invoke: ReturnType<typeof vi.fn<(channel: string, ...args: unknown[]) => Promise<unknown>>>

const meta = (draft: Draft) => ({
  id: draft.id, chapterNumber: draft.chapterNumber, version: draft.version, status: draft.status,
  wordCount: draft.content.length, createdAt: `2026-10-0${draft.version} 21:05:00`, dependenciesStale: draft.stale ?? false,
})

beforeEach(async () => {
  await page.viewport(390, 844)
  await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([390, 844]))
  drafts = [
    { id: 11, chapterNumber: 3, version: 1, status: 'draft', content: `雨从傍晚开始就没有停过。\n林舟攥着那封灰色的信。${'长'.repeat(60)}${'A'.repeat(140)}` },
    { id: 12, chapterNumber: 3, version: 2, status: 'draft', content: '雨从傍晚开始就没有停过。\n林舟攥着那封没有署名的信。\n他想起母亲说过的话。' },
  ]
  chapters = [{ chapterNumber: 3, title: '雨夜车站' }, { chapterNumber: 4, title: '第三节车厢' }]
  listFailures = new Set()
  createGate = null
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'db:blueprint-get-all') return chapters
    if (channel === 'db:draft-list') {
      const chapter = args[0] as number
      if (listFailures.has(chapter)) throw new Error('数据库忙')
      return drafts.filter(draft => draft.chapterNumber === chapter).map(meta)
    }
    if (channel === 'db:draft-get-full') return drafts.find(draft => draft.id === args[0]) ?? null
    if (channel === 'db:draft-get-latest') {
      const own = drafts.filter(draft => draft.chapterNumber === args[0]).sort((a, b) => b.version - a.version)
      return own[0] ? meta(own[0]) : null
    }
    if (channel === 'db:draft-next-version') return Math.max(0, ...drafts.filter(draft => draft.chapterNumber === args[0]).map(draft => draft.version)) + 1
    if (channel === 'db:draft-create') {
      if (createGate) await createGate
      const input = args[0] as { chapterNumber: number; content: string }
      const id = 100 + drafts.length
      const version = Math.max(0, ...drafts.filter(draft => draft.chapterNumber === input.chapterNumber).map(draft => draft.version)) + 1
      drafts.push({ id, chapterNumber: input.chapterNumber, version, status: 'draft', content: input.content })
      return { success: true, id }
    }
    if (channel === 'db:draft-list-all') return drafts.map(meta)
    throw new Error(`未配置调用：${channel}`)
  })
  Object.defineProperty(window, 'aiNovelAPI', { configurable: true, value: { invoke, on: () => () => {} } })
  useProjectStore.setState({ currentProject: { id: session.projectId, path: session.projectPath, sessionLease: session.leaseId, name: '雨夜列车', novelConfig: {} } as unknown as ProjectData })
  setActiveProjectSessionContext(session)
  useLocaleStore.setState({ locale: 'zh-CN' })
  useEditorStore.setState({ tabs: [], activeTabId: null })
  useDraftStore.setState({
    draftsByChapter: { 3: drafts.filter(draft => draft.chapterNumber === 3).map(meta) } as never,
    dataProjectSession: session,
  })
  vi.spyOn(toast, 'success').mockImplementation(() => undefined)
  vi.spyOn(toast, 'error').mockImplementation(() => undefined)
  vi.spyOn(toast, 'info').mockImplementation(() => undefined)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  setActiveProjectSessionContext(null)
  for (const restore of restores) restore()
  await page.viewport(1280, 800)
  vi.restoreAllMocks()
})

async function mountMobile() {
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.setAttribute('data-mobile', 'true')
  host.style.cssText = 'width:390px;height:844px;display:flex;flex-direction:column;overflow:hidden'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageHistory projectKey={session.projectPath} />))
}

async function mountDesktop() {
  await page.viewport(1280, 800)
  host = document.createElement('div')
  host.className = 'paper-ink stage-shell'
  host.style.cssText = 'width:1280px;height:800px;display:flex;overflow:hidden'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<StageHistory projectKey={session.projectPath} />))
  await vi.waitFor(() => expect(button(/雨夜车站/)).toBeTruthy())
}

const button = (name: string | RegExp) => [...document.querySelectorAll<HTMLButtonElement>('button')]
  .find(candidate => typeof name === 'string' ? candidate.textContent?.trim() === name : name.test(candidate.textContent ?? ''))
const click = async (name: string | RegExp) => {
  const target = button(name)
  expect(target, String(name)).toBeTruthy()
  await act(async () => target!.click())
}
const clickEl = async (element: Element | null | undefined) => {
  expect(element).toBeTruthy()
  await act(async () => { (element as HTMLElement).click() })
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
const inner = () => document.querySelector<HTMLElement>('.pk-misc-hist-inner')!
const sheet = (selector: string) => document.querySelector<HTMLElement>(selector)
const waitSheet = async (selector: string) => {
  await expect.poll(() => sheet(selector)).not.toBeNull()
  await expect.poll(() => getComputedStyle(sheet(selector)!).transform).toBe('none')
  return sheet(selector)!
}

describe('D-09 版本历史移动页（390×844）', () => {
  it('默认选中第一章；章节按钮打开底部抽屉（搜索/稿数/切换）；版本列表倒序可读、无溢出、控件 ≥44', async () => {
    await mountMobile()
    await vi.waitFor(() => expect(button(/草稿 v1/)).toBeTruthy())
    const chapterBtn = host!.querySelector<HTMLButtonElement>('.pk-misc-hist-chapter-btn')!
    expect(chapterBtn.textContent).toContain('第 3 章')
    expect(chapterBtn.textContent).toContain('雨夜车站')
    expect(chapterBtn.textContent).toContain('切换章节')
    expect(rectOf(chapterBtn).height).toBeGreaterThanOrEqual(55.5)
    const timeline = host!.querySelector<HTMLElement>('[aria-label="版本时间线"]')!
    expect([...timeline.querySelectorAll('.stage-hist-version-name')].map(node => node.firstChild?.textContent)).toEqual(['草稿 v2', '草稿 v1'])
    expect(timeline.querySelector('li:first-child')!.textContent).toContain('当前')
    const rows = [...timeline.querySelectorAll<HTMLButtonElement>('.stage-hist-version')]
    for (const row of rows) expect(rectOf(row).height).toBeGreaterThanOrEqual(55.5)
    expectNoOverflow(inner())
    expectTouchTargets(inner())

    await clickEl(chapterBtn)
    const picker = await waitSheet('.pk-misc-hist-picker-sheet')
    expect(picker.querySelector('.pk-m-sheet-title')?.textContent).toBe('选择章节')
    expect(picker.querySelector('.pk-m-sheet-sub')?.textContent).toBe('共 2 章')
    const search = picker.querySelector<HTMLInputElement>('input[type="search"]')!
    expect(rectOf(search).height).toBeGreaterThanOrEqual(43.5)
    const pickerRows = [...picker.querySelectorAll<HTMLButtonElement>('.pk-misc-hist-picker-row')]
    expect(pickerRows).toHaveLength(2)
    expect(pickerRows[0]!.textContent).toContain('雨夜车站')
    expect(pickerRows[0]!.textContent).toContain('2 稿')
    expect(pickerRows[0]!.getAttribute('aria-current')).toBe('true')
    expect(pickerRows[1]!.textContent).toContain('第三节车厢')
    expect(pickerRows[1]!.textContent).toContain('未开始')
    expect(pickerRows[1]!.hasAttribute('data-empty')).toBe(true)
    for (const row of pickerRows) expect(rectOf(row).height).toBeGreaterThanOrEqual(55.5)
    expectTouchTargets(picker)

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(search, '第三节')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await vi.waitFor(() => expect(picker.querySelectorAll('.pk-misc-hist-picker-row')).toHaveLength(1))
    await clickEl(picker.querySelector('.pk-misc-hist-picker-row'))
    await vi.waitFor(() => expect(sheet('.pk-misc-hist-picker-sheet')).toBeNull())
    await vi.waitFor(() => expect(host!.querySelector('.pk-misc-hist-chapter-name')?.textContent).toBe('第三节车厢'))
    await vi.waitFor(() => expect(host!.textContent).toContain('这一章还没有稿。写出第一稿后会出现在这里。'))
    expect(host!.querySelector('.stage-hist-chapter-title')?.textContent).toBe('第三节车厢')
    expectNoOverflow(inner())
  })

  it('点版本进入只读对比：长文换行不溢出、新增/删去统计、不可编辑；当前稿不显示回退；返回版本列表', async () => {
    await mountMobile()
    await vi.waitFor(() => expect(button(/草稿 v1/)).toBeTruthy())
    await click(/草稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())
    const compare = host!.querySelector<HTMLElement>('.pk-misc-hist-compare')!
    expect(compare.getAttribute('aria-label')).toBe('对比')
    const article = compare.querySelector<HTMLElement>('article[aria-readonly="true"]')!
    expect(article).toBeTruthy()
    expect([...article.querySelectorAll('del')].map(node => node.textContent).join('')).toContain('灰色的')
    expect([...article.querySelectorAll('ins')].map(node => node.textContent).join('')).toContain('没有署名的')
    expect(article.textContent).toContain('长'.repeat(60))
    const stats = compare.querySelector('.stage-hist-stats')!.textContent!
    expect(stats).toMatch(/新增 \d+ 处/)
    expect(stats).toMatch(/删去 \d+ 处/)
    expect(stats).toContain('只读对比，不能在这里编辑')
    expect(compare.querySelector('textarea, input, [contenteditable="true"], .cm-editor')).toBeNull()
    expect(compare.querySelector('.stage-hist-pair')!.textContent).toContain('草稿 v1')
    expect(compare.querySelector('.stage-hist-pair')!.textContent).toContain('当前 · 草稿 v2')
    expect(rectOf(button('回退到此版本…')).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(article).width).toBeLessThanOrEqual(390)
    expect(article.scrollWidth).toBeLessThanOrEqual(article.clientWidth + 1)
    expectNoOverflow(inner())
    expectNoOverflow(compare)
    expectTouchTargets(compare)

    await click('版本列表')
    await vi.waitFor(() => expect(host!.querySelector('[aria-label="版本时间线"]')).not.toBeNull())
    expect(host!.querySelector('.pk-misc-hist-compare')).toBeNull()

    await click(/草稿 v2/)
    await vi.waitFor(() => expect(host!.textContent).toContain('与当前稿相同'))
    expect(button('回退到此版本…')).toBeUndefined()
    expect(host!.querySelector('.stage-hist-readonly')?.textContent).toContain('只读对比')
  })

  it('回退确认走底部抽屉：取消不写；确认时按钮禁用，成功后回到列表且新草稿置顶为当前', async () => {
    const success = vi.spyOn(toast, 'success')
    await mountMobile()
    await vi.waitFor(() => expect(button(/草稿 v1/)).toBeTruthy())
    await click(/草稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())
    await click('回退到此版本…')
    const revert = await waitSheet('.pk-misc-revert-sheet')
    expect(revert.getAttribute('role')).toBe('dialog')
    expect(revert.getAttribute('aria-modal')).toBe('true')
    const revertRect = rectOf(revert)
    expect(revertRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(revertRect.right).toBeLessThanOrEqual(390.5)
    expect(Math.abs(revertRect.bottom - 844)).toBeLessThanOrEqual(1.5)
    expect(revert.querySelector('.pk-m-sheet-title')?.textContent).toBe('回退到草稿 v1？')
    expect(revert.textContent).toContain('新建一份草稿 v3')
    expect(revert.textContent).toContain('现在的草稿 v2和所有历史版本都会保留')
    expect(rectOf(button('取消')).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(button('新建回滚草稿')).height).toBeGreaterThanOrEqual(47.5)
    expectTouchTargets(revert)
    expectNoOverflow(revert)

    await click('取消')
    await vi.waitFor(() => expect(sheet('.pk-misc-revert-sheet')).toBeNull())
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:draft-create')).toHaveLength(0)
    expect(host!.querySelector('.pk-misc-hist-compare')).not.toBeNull()

    await click('回退到此版本…')
    await waitSheet('.pk-misc-revert-sheet')
    let release!: () => void
    createGate = new Promise<void>(resolve => { release = resolve })
    const confirm = button('新建回滚草稿')!
    await clickEl(confirm)
    await vi.waitFor(() => expect(confirm.disabled).toBe(true))
    expect(sheet('.pk-misc-revert-sheet')).not.toBeNull()
    await act(async () => { release(); await createGate })
    await vi.waitFor(() => expect(sheet('.pk-misc-revert-sheet')).toBeNull())
    await vi.waitFor(() => expect(button(/草稿 v3/)).toBeTruthy())
    expect(success).toHaveBeenCalledWith('已新建草稿 v3，原有各稿都保留')
    const created = invoke.mock.calls.find(([channel]) => channel === 'db:draft-create')![1] as { chapterNumber: number; version: number; source: string; content: string }
    expect(created).toMatchObject({ chapterNumber: 3, version: 3, source: 'rewrite' })
    expect(created.content).toContain('灰色的信')
    const timeline = host!.querySelector<HTMLElement>('[aria-label="版本时间线"]')!
    expect([...timeline.querySelectorAll('.stage-hist-version-name')].map(node => node.firstChild?.textContent)).toEqual(['草稿 v3', '草稿 v2', '草稿 v1'])
    expect(timeline.querySelector('li:first-child')!.textContent).toContain('当前')
    expect(host!.querySelector('.pk-misc-hist-list')).not.toBeNull()
  })

  it('读取失败可重试不误报空；慢读取 >150ms 才显示正在读取；零章节整页空态可读', async () => {
    listFailures.add(3)
    await mountMobile()
    await vi.waitFor(() => expect(host!.textContent).toContain('没能读出这一章的各稿'))
    expect(host!.textContent).toContain('这次没读出来，可以重新读取。')
    expect(host!.textContent).not.toContain('这一章还没有稿')
    const retry = button('重新读取')!
    expect(rectOf(retry).height).toBeGreaterThanOrEqual(43.5)
    listFailures.delete(3)
    await clickEl(retry)
    await vi.waitFor(() => expect(button(/草稿 v1/)).toBeTruthy())
    expect(host!.textContent).not.toContain('没能读出这一章的各稿')

    // 慢读取：切到第 4 章（空章）前先挂起，150ms 后才显示「正在读取…」
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation(async (channel, ...args) => {
      if (channel === 'db:draft-list' && args[0] === 4) await gate
      return base(channel, ...args)
    })
    await clickEl(host!.querySelector('.pk-misc-hist-chapter-btn'))
    const picker = await waitSheet('.pk-misc-hist-picker-sheet')
    const fourth = [...picker.querySelectorAll<HTMLButtonElement>('.pk-misc-hist-picker-row')].find(row => row.textContent?.includes('第三节车厢'))!
    await clickEl(fourth)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 40)) })
    expect(host!.querySelector('.pk-misc-hist-versions')!.textContent).not.toContain('正在读取…')
    expect(host!.querySelector('.pk-misc-hist-versions')!.textContent).not.toContain('这一章还没有稿')
    await vi.waitFor(() => expect(host!.querySelector('.pk-misc-hist-versions')!.textContent).toContain('正在读取…'), { timeout: 1000 })
    await act(async () => { release(); await gate })
    await vi.waitFor(() => expect(host!.textContent).toContain('这一章还没有稿。写出第一稿后会出现在这里。'))

    // 零章节整页空态
    await act(async () => root!.unmount())
    host!.remove()
    chapters = []
    await mountMobile()
    await vi.waitFor(() => expect(host!.textContent).toContain('还没有可回看的章节'))
    const openBlueprint = button('打开蓝图')!
    expect(rectOf(openBlueprint).height).toBeGreaterThanOrEqual(47.5)
    expectNoOverflow(host!.querySelector<HTMLElement>('.stage-hist--empty')!)
  })

  it('1280px 桌面零回归：三栏保留、初始不自动选章、版本列表与对比在原列、回退仍为 InkDialog .pi-dialog', async () => {
    await mountDesktop()
    expect(host!.hasAttribute('data-mobile')).toBe(false)
    expect(host!.querySelector('.pk-misc-hist')).toBeNull()
    expect(host!.textContent).toContain('从左边选一章，查看它的各稿。')
    expect(host!.querySelector('[aria-label="章节"]')).not.toBeNull()
    expect(host!.querySelector('[aria-label="这一章的各稿"]')).not.toBeNull()
    expect(host!.querySelector('[aria-label="对比"]')).not.toBeNull()
    await click(/雨夜车站/)
    await vi.waitFor(() => expect(button(/草稿 v1/)).toBeTruthy())
    expect(host!.querySelector('.stage-hist-versions')!.textContent).not.toContain('切换章节')
    await click(/草稿 v1/)
    await vi.waitFor(() => expect(button('回退到此版本…')).toBeTruthy())
    expect(host!.querySelector('.stage-hist-diff article[aria-readonly="true"]')).not.toBeNull()
    expect(host!.querySelector('.pk-misc-hist-compare')).toBeNull()
    await click('回退到此版本…')
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.classList.contains('pi-dialog')).toBe(true)
    expect(dialog.classList.contains('pk-m-sheet')).toBe(false)
    expect(dialog.classList.contains('pk-misc-revert-sheet')).toBe(false)
    expect(rectOf(dialog).width).toBeLessThanOrEqual(480.5)
    expect(dialog.textContent).toContain('回退到草稿 v1？')
    expect(dialog.textContent).toContain('新建一份草稿 v3')
    await click('取消')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(invoke.mock.calls.filter(([channel]) => channel === 'db:draft-create')).toHaveLength(0)
  })
})
