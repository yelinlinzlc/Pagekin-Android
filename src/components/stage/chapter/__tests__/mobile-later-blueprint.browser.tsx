import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { StoreApi } from 'zustand'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../../../styles/mobile.css'
import '../../stage.css'
import type { ContinuitySuggestionList, ContinuitySuggestionView } from '../../../../shared/blueprint-continuity-suggest'
import type { ProjectData } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { useDraftStore } from '../../../../stores/draft-store'
import { CHAPTER_CARD_TAB_ID } from '../../../editor/chapter-card-draft-ledger'
import { useEditorStore } from '../../../../stores/editor-store'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useStageStore } from '../../../../stores/navigation/stage-store'
import { useProjectStore } from '../../../../stores/project-store'
import { useWorkflowStore } from '../../../../stores/workflow-store'
import LaterBlueprintSuggestions from '../LaterBlueprintSuggestions'
import type { LaterBlueprintCheck } from '../use-later-blueprint-check'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PATH = 'C:/novels/later-book'
const session = { projectId: 'later-book', projectPath: PATH, leaseId: 'lease-1' }
const NODE = {
  eventId: 'N-1', since: { zhCN: '第 3 章起', enUS: 'from chapter 3' }, fromChapter: 4,
  subjectName: '林舟', aspect: 'relation' as const, targetName: '老周', value: '死敌',
}

function snapshot<T>(store: StoreApi<T>): () => void {
  const state = store.getState()
  return () => store.setState(state, true)
}
const restores = [useProjectStore, useLocaleStore, useEditorStore, useDraftStore, useStageStore, useWorkflowStore].map(store => snapshot(store as StoreApi<unknown>))

let root: Root | undefined
let host: HTMLDivElement | undefined

function card(chapterNumber: number, overrides: Partial<ContinuitySuggestionView> = {}): ContinuitySuggestionView {
  return {
    suggestionId: `run-1:${chapterNumber}`,
    chapterNumber,
    status: 'pending',
    issues: [`第 ${chapterNumber} 章写林舟和老周并肩，新稿里两人已成死敌。`],
    basis: [NODE],
    before: { title: '并肩', keyEvents: '林舟与老周并肩守站台。' },
    after: { keyEvents: '林舟与老周在站台对峙。' },
    ...overrides,
  }
}

function suggestionList(suggestions: ContinuitySuggestionView[]): ContinuitySuggestionList {
  return { runId: 'run-1', checkedChapters: [4, 5, 6, 7], droppedSuggestions: 0, suggestions }
}

function makeCheck(list: ContinuitySuggestionList) {
  const decide = vi.fn(async () => undefined)
  const run = vi.fn(async () => undefined)
  const check = {
    status: { kind: 'done' },
    list,
    busy: false,
    decided: new Set<string>(),
    run,
    decide,
  } as unknown as LaterBlueprintCheck
  return { check, decide, run }
}

beforeEach(async () => {
  useLocaleStore.setState({ locale: 'zh-CN' })
  useProjectStore.setState({ currentProject: { id: session.projectId, path: PATH, sessionLease: session.leaseId, name: '潮声', novelConfig: {} } as unknown as ProjectData })
  setActiveProjectSessionContext(session)
  useEditorStore.setState({ tabs: [], activeTabId: null, draftLedgers: {} })
  useWorkflowStore.setState({ activeRuns: [] })
  useStageStore.setState({
    work: {
      session,
      architecture: {},
      blueprints: [4, 5, 6, 7].map(chapterNumber => ({ chapterNumber, title: `第 ${chapterNumber} 章蓝图` })),
    },
    spineFacts: session,
    chapterFacts: null,
    chapterRequest: null,
    writeRequest: null,
    sheet: null,
  })
  useDraftStore.setState({
    loading: false,
    dataProjectSession: session,
    draftsByChapter: {
      4: [{ id: 41, chapterNumber: 4, version: 1, status: 'draft', wordCount: 120, createdAt: '2026-10-14 09:00:00', updatedAt: '2026-10-14 09:00:00' }],
      6: [{ id: 61, chapterNumber: 6, version: 1, status: 'finalized', wordCount: 300, createdAt: '2026-10-14 09:10:00', updatedAt: '2026-10-14 09:10:00' }],
    } as never,
  })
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

async function mount(node: ReactNode, mobile: boolean) {
  if (mobile) {
    await page.viewport(390, 844)
    await vi.waitFor(() => expect([window.innerWidth, window.innerHeight]).toEqual([390, 844]))
  } else {
    await page.viewport(1280, 800)
    await vi.waitFor(() => expect(window.innerWidth).toBe(1280))
  }
  host = document.createElement('div')
  host.className = 'paper-ink'
  if (mobile) host.setAttribute('data-mobile', 'true')
  host.style.cssText = mobile ? 'width:390px;height:844px;overflow:auto' : 'width:1280px;height:800px;overflow:auto'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(node))
}

const rectOf = (element: Element | null | undefined) => {
  expect(element).toBeTruthy()
  return (element as HTMLElement).getBoundingClientRect()
}
const button = (container: ParentNode, name: string) => [...container.querySelectorAll<HTMLButtonElement>('button')]
  .find(candidate => candidate.textContent?.trim() === name)

describe('D-08 后续蓝图建议移动卡片（390×844）', () => {
  it('单列卡片：章节/状态/建议/依据/字段对比/草稿警告；过期与已定稿禁用；接受/不用复用原动作；稍后处理可收起再查看', async () => {
    const { check, decide } = makeCheck(suggestionList([
      card(4),
      card(5, { status: 'stale' }),
      card(6),
      card(7),
    ]))
    await mount(<LaterBlueprintSuggestions check={check} projectKey={PATH} pendingOnly={false} />, true)
    const section = host!.querySelector<HTMLElement>('section.stage-ch-suggest')!
    expect(section.getAttribute('aria-label')).toBe('后续蓝图的修改建议')
    expect(section.querySelector('.stage-ch-plan-title')!.textContent).toContain('检查了第 4–7 章')
    const stats = section.querySelector('.pk-misc-suggest-stats')!
    expect(stats.textContent).toBe('待处理 3 · 已接受 0 · 不用 0')

    const cards = [...section.querySelectorAll<HTMLElement>('.stage-ch-suggest-card')]
    expect(cards).toHaveLength(4)
    // 单列：卡片纵向排列、宽度一致且不溢出
    expect(rectOf(cards[1]).top).toBeGreaterThanOrEqual(rectOf(cards[0]).bottom - 0.5)
    expect(rectOf(cards[0]).width).toBeLessThanOrEqual(390)
    expect(section.scrollWidth).toBeLessThanOrEqual(section.clientWidth + 1)
    expect(host!.scrollWidth).toBeLessThanOrEqual(host!.clientWidth + 1)

    // 第 4 章：待处理 + 草案警告 + 逐字段新旧对比 + 按钮 ≥44
    const fourth = cards[0]!
    expect(fourth.querySelector('.stage-ch-suggest-head')?.textContent).toBe('第 4 章')
    expect(fourth.querySelector('.pk-misc-suggest-chip')?.textContent).toBe('待处理')
    expect(fourth.textContent).toContain('第 4 章写林舟和老周并肩，新稿里两人已成死敌。')
    expect(fourth.textContent).toContain('依据：第 3 章起，林舟和老周是「死敌」')
    expect(fourth.querySelector('.stage-ch-suggest-fields dt')?.textContent).toBe('关键事件')
    expect(fourth.querySelector('.stage-ch-suggest-fields del')?.textContent).toBe('并肩守站台')
    expect(fourth.querySelector('.stage-ch-suggest-fields ins')?.textContent).toBe('在站台对峙')
    expect(fourth.textContent).toContain('第 4 章已有草稿，蓝图改了正文不会跟着变。')
    const accept = button(fourth, '接受')!
    const reject = button(fourth, '不用')!
    expect(rectOf(accept).height).toBeGreaterThanOrEqual(43.5)
    expect(rectOf(reject).height).toBeGreaterThanOrEqual(43.5)
    await act(async () => accept.click())
    expect(decide).toHaveBeenCalledWith('run-1:4', 'accept')

    // 第 5 章：已过期禁用，无操作按钮
    const fifth = cards[1]!
    expect(fifth.getAttribute('data-status')).toBe('stale')
    expect(fifth.querySelector('.pk-misc-suggest-chip')?.textContent).toBe('已过期')
    expect(fifth.textContent).toContain('这章蓝图在建议之后改过，这条不再适用。重新检查一次。')
    expect(button(fifth, '接受')).toBeUndefined()
    expect(button(fifth, '不用')).toBeUndefined()

    // 第 6 章：已定稿禁用，无操作按钮，无草稿警告
    const sixth = cards[2]!
    expect(sixth.getAttribute('data-status')).toBe('finalized')
    expect(sixth.querySelector('.pk-misc-suggest-chip')?.textContent).toBe('已定稿')
    expect(sixth.textContent).toContain('该章已定稿，蓝图不再修改。')
    expect(sixth.textContent).not.toContain('已有草稿')
    expect(button(sixth, '接受')).toBeUndefined()
    expect(button(sixth, '不用')).toBeUndefined()

    // 第 7 章：无稿，不用动作
    const seventh = cards[3]!
    expect(seventh.textContent).not.toContain('已有草稿')
    await act(async () => button(seventh, '不用')!.click())
    expect(decide).toHaveBeenCalledWith('run-1:7', 'reject')

    // 稍后处理：保留未处理建议，可再展开
    const later = section.querySelector<HTMLButtonElement>('.pk-misc-suggest-later')!
    expect(later.textContent).toBe('稍后处理（保留未处理建议）')
    expect(rectOf(later).height).toBeGreaterThanOrEqual(47.5)
    await act(async () => later.click())
    expect(section.querySelectorAll('.stage-ch-suggest-card')).toHaveLength(0)
    const collapsed = section.querySelector<HTMLButtonElement>('.pk-misc-suggest-later')!
    expect(collapsed.textContent).toBe('后续蓝图有 3 条建议 · 查看')
    await act(async () => collapsed.click())
    expect(section.querySelectorAll('.stage-ch-suggest-card')).toHaveLength(4)
    expect(button(section.querySelectorAll<HTMLElement>('.stage-ch-suggest-card')[0]!, '接受')).toBeTruthy()
  })

  it('蓝图有未保存修改：接受禁用并说明，不用仍可用', async () => {
    useEditorStore.setState({
      draftLedgers: {
        [CHAPTER_CARD_TAB_ID]: JSON.stringify({ version: 1, projects: [{ projectKey: PATH, blueprints: [], dirtyChapterNumbers: [4] }] }),
      },
    })
    const { check } = makeCheck(suggestionList([card(4)]))
    await mount(<LaterBlueprintSuggestions check={check} projectKey={PATH} pendingOnly={false} />, true)
    const fourth = host!.querySelector<HTMLElement>('.stage-ch-suggest-card')!
    expect(button(fourth, '接受')!.disabled).toBe(true)
    expect(button(fourth, '不用')!.disabled).toBe(false)
    expect(fourth.textContent).toContain('蓝图里有没保存的修改，先保存或放弃当前修改。')
    expect(fourth.querySelector('.stage-ch-suggest-hint')?.getBoundingClientRect().height).toBeGreaterThan(0)
  })

  it('1280px 桌面零回归：无移动统计行/状态胶囊/稍后处理按钮，卡片、字段对比与动作保持原样', async () => {
    const { check, decide } = makeCheck(suggestionList([card(4), card(6)]))
    await mount(<LaterBlueprintSuggestions check={check} projectKey={PATH} pendingOnly={false} />, false)
    const section = host!.querySelector<HTMLElement>('section.stage-ch-suggest')!
    expect(section).toBeTruthy()
    expect(host!.hasAttribute('data-mobile')).toBe(false)
    expect(section.querySelector('.pk-misc-suggest-stats')).toBeNull()
    expect(section.querySelector('.pk-misc-suggest-chip')).toBeNull()
    expect(section.querySelector('.pk-misc-suggest-later')).toBeNull()
    const cards = [...section.querySelectorAll<HTMLElement>('.stage-ch-suggest-card')]
    expect(cards).toHaveLength(2)
    // 桌面保留原行为：已定稿章的卡片仍按原组件渲染动作按钮（移动端才锁定）
    expect(button(cards[1]!, '接受')).toBeTruthy()
    expect(cards[0]!.querySelector('.stage-ch-suggest-fields del')?.textContent).toBe('并肩守站台')
    expect(cards[0]!.textContent).toContain('第 4 章已有草稿，蓝图改了正文不会跟着变。')
    await act(async () => button(cards[0]!, '接受')!.click())
    expect(decide).toHaveBeenCalledWith('run-1:4', 'accept')
  })
})
