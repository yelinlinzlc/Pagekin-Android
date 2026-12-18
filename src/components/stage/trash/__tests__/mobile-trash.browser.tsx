/* eslint-disable react-refresh/only-export-components -- 测试内联 Harness 组件不需要 Fast Refresh */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import '../../../../index.css'
import '../../../../styles/paper-ink/index.css'
import '../../../../styles/mobile.css'
import type { DamagedTrashEntry, RestoreTrashedChapterResult, TrashedChapter } from '../../../../shared/chapter-deletion'
import type { ProjectData } from '../../../../shared/ipc-channels'
import { setActiveProjectSessionContext } from '../../../../shared/project-session-context'
import { globalEventBus } from '../../../../shared/event-bus'
import { useLocaleStore } from '../../../../stores/locale-store'
import { useProjectStore } from '../../../../stores/project-store'
import { toast } from '../../../ui/Toast'
import TrashDialog from '../TrashDialog'
import { useChapterTrash } from '../use-chapter-trash'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROJECT_PATH = 'C:\\novels\\trash-mobile'
const SESSION = { projectId: 'trash-mobile', leaseId: 'trash-mobile-lease', projectPath: PROJECT_PATH }
const originalProject = useProjectStore.getState()

let root: Root | undefined
let host: HTMLDivElement | undefined
let entries: TrashedChapter[]
let damaged: DamagedTrashEntry[]
let restoreResult: RestoreTrashedChapterResult
let invoke: ReturnType<typeof vi.fn>

const calls = (channel: string) => invoke.mock.calls.filter(call => call[0] === channel)

function entry(chapterNumber: number, overrides: Partial<TrashedChapter> = {}): TrashedChapter {
  return {
    deletionId: `del-${chapterNumber}`, draftId: chapterNumber * 10, chapterNumber, chapterTitle: `灯塔${chapterNumber}`,
    deletedAt: '2026-11-05T06:00:00.000Z', wordCount: 3120, versionCount: 2, cleanup: 'completed', restoreMode: 'into-gap', ...overrides,
  }
}

function project(): ProjectData {
  return {
    id: 'trash-mobile', sessionLease: 'trash-mobile-lease', name: '灯塔', path: PROJECT_PATH,
    novelConfig: {
      genre: '悬疑', subGenre: '', targetAudience: '成人', totalChapters: 12, wordsPerChapter: 3000, plotStructure: 'three_act',
      narrativePOV: 'third_limited', coreOutline: '灯塔', worldSetting: '', goldenFinger: '', protagonistProfile: '', globalGuidance: '',
    },
    characterStates: '', createdAt: '', updatedAt: '',
  }
}

function Harness() {
  const [open, setOpen] = useState(true)
  const trash = useChapterTrash() ?? { entries: [], damaged: [], byChapter: new Map(), stale: false }
  return (
    <TrashDialog
      open={open}
      onOpenChange={next => setOpen(next)}
      trash={trash}
    />
  )
}

async function render(mobile: boolean, width = mobile ? 390 : 1280, height = mobile ? 844 : 900) {
  await page.viewport(width, height)
  host = document.createElement('div')
  host.className = 'paper-ink'
  if (mobile) host.dataset.mobile = 'true'
  host.dataset.theme = 'light'
  host.style.cssText = mobile ? 'width:390px;height:844px;display:flex;flex-direction:column' : 'width:1280px;height:900px;display:flex;flex-direction:column'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(<Harness />))
}

beforeEach(async () => {
  entries = [entry(3), entry(5, { cleanup: 'failed', versionCount: 1, wordCount: 1200 })]
  damaged = [{ deletionId: 'del-broken', error: 'CHAPTER_TRASH_ENTRY_INVALID' }]
  restoreResult = { success: true, outcome: 'restored', chapterNumber: 3, draftId: 30, finalizationId: 'fin-3', publicationStatus: 'published' }
  useLocaleStore.setState({ locale: 'zh-CN', interfaceLocale: 'zh-CN' })
  useProjectStore.setState({ currentProject: project() })
  setActiveProjectSessionContext(SESSION)
  invoke = vi.fn(async (channel: string, ...args: unknown[]) => {
    if (channel === 'chapter:trash-list') return { success: true, entries, damaged }
    if (channel === 'chapter:trash-restore') {
      if (restoreResult.success) entries = entries.filter(item => item.deletionId !== (args[0] as { deletionId: string }).deletionId)
      return restoreResult
    }
    if (channel === 'chapter:trash-purge') {
      const request = args[0] as { deletionIds?: string[] }
      const purged = request.deletionIds ?? []
      entries = entries.filter(item => !purged.includes(item.deletionId))
      damaged = damaged.filter(item => !purged.includes(item.deletionId))
      return { success: true, purged, alreadyGone: [] }
    }
    if (channel === 'chapter:retry-deletion') {
      entries = entries.map(item => item.deletionId === args[0] ? { ...item, cleanup: 'completed' } : item)
      return { success: true, committed: true }
    }
    if (channel === 'db:draft-list-all') return []
    throw new Error(`unexpected IPC ${channel}`)
  })
  Object.defineProperty(window, 'aiNovelAPI', {
    configurable: true,
    value: { invoke, on: vi.fn(() => () => {}), once: vi.fn(), send: vi.fn(), setZoomLevel: vi.fn(), setZoomFactor: vi.fn(), getZoomLevel: vi.fn(() => 0) },
  })
  vi.spyOn(toast, 'success').mockImplementation(() => 'toast')
  vi.spyOn(toast, 'error').mockImplementation(() => 'toast')
  vi.spyOn(toast, 'warning').mockImplementation(() => 'toast')
  vi.spyOn(toast, 'info').mockImplementation(() => 'toast')
})

afterEach(async () => {
  await act(async () => root?.unmount())
  host?.remove()
  root = undefined
  host = undefined
  Reflect.deleteProperty(window, 'aiNovelAPI')
  setActiveProjectSessionContext(null)
  useProjectStore.setState(originalProject, true)
  vi.restoreAllMocks()
  await page.viewport(1280, 900)
})

const sheet = () => document.querySelector<HTMLElement>('.pk-mcf-trash-sheet')
const waitSheet = async () => {
  await expect.poll(() => sheet()).not.toBeNull()
  await expect.poll(() => getComputedStyle(sheet()!).transform).toBe('none')
  return sheet()!
}
const item = (text: string) => [...document.querySelectorAll<HTMLElement>('.stage-trash-item')].find(node => node.textContent?.includes(text))!
const buttonIn = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.trim() === text)!
const rectOf = (element: Element | null | undefined) => {
  expect(element).toBeTruthy()
  return (element as HTMLElement).getBoundingClientRect()
}
const expectTouchTargets = (container: ParentNode) => {
  const controls = [...container.querySelectorAll<HTMLElement>('button, [role="button"], summary, select, input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]), textarea')]
    .filter(element => element.getClientRects().length > 0 && !element.hasAttribute('hidden'))
  for (const element of controls) {
    expect(element.getBoundingClientRect().height, `${element.tagName} ${element.textContent?.slice(0, 20) ?? ''}`).toBeGreaterThanOrEqual(43.5)
  }
}
const dialogByTitle = (title: string) => {
  const node = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(candidate => candidate.querySelector('h2')?.textContent === title)
  expect(node, title).toBeTruthy()
  return node!
}

describe('移动回收站（D-10，390×844 移动壳）', () => {
  it('全屏资源页：页头返回/关闭 + 标题「回收站（N）」+说明；回收项卡（章节/删除时间/字数/版本数/恢复模式提示/清理未完成+重试清理/恢复/彻底删除）、读不全项只可彻底删除、危险区清空；长列表滚动且无横向溢出、控件 ≥44', async () => {
    const longTitle = '这是一个非常非常长的章节标题用来验证在三百九十像素宽的回收站卡片里能够正常换行而不会把按钮挤出屏幕 VeryLongUnbrokenWordWithoutSpaces'
    entries = [
      entry(3, { chapterTitle: '潮声', wordCount: 2840, versionCount: 3, restoreMode: 'as-history' }),
      entry(5, { chapterTitle: '归航', wordCount: 3120, versionCount: 2, cleanup: 'failed', restoreMode: 'into-gap' }),
      entry(7, { chapterTitle: longTitle, wordCount: 1200, versionCount: 1, restoreMode: 'reopen-as-draft' }),
    ]
    damaged = [{ deletionId: 'del-broken', error: 'CHAPTER_TRASH_ENTRY_INVALID' }]
    await render(true)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    const panel = await waitSheet()
    await expect.poll(() => sheet()?.querySelector('.pk-m-sheet-title')?.textContent).toBe('回收站（4）')

    // 全屏资源页：390×844、无圆角、贴视口四边
    const panelRect = rectOf(panel)
    expect(panelRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(panelRect.right).toBeLessThanOrEqual(390.5)
    expect(panelRect.width).toBe(390)
    expect(panelRect.top).toBeLessThanOrEqual(0.5)
    expect(panelRect.bottom).toBeGreaterThanOrEqual(843.5)
    expect(getComputedStyle(panel).borderRadius).toBe('0px')
    expect(panel.getAttribute('role')).toBe('dialog')
    expect(panel.getAttribute('aria-modal')).toBe('true')

    // 页头：标题 回收站（N），N = entries + damaged，说明，关闭按钮 ≥44
    expect(panel.querySelector('.pk-m-sheet-title')?.textContent).toBe('回收站（4）')
    expect(panel.querySelector('.pk-m-sheet-sub')?.textContent).toBe('回收站里的章节会随备份和导出一起带走。')
    const close = panel.querySelector<HTMLButtonElement>('.pk-m-sheet-close')!
    expect(rectOf(close).width).toBeGreaterThanOrEqual(43.5)
    expect(rectOf(close).height).toBeGreaterThanOrEqual(43.5)
    expect(close.getAttribute('aria-label')).toBe('关闭回收站')

    const items = [...panel.querySelectorAll<HTMLElement>('.stage-trash-item')]
    expect(items).toHaveLength(4)
    // 第 3 章：重写过，提示恢复后作为旧版本放回
    const third = item('第 3 章')
    expect(third.textContent).toContain('潮声')
    expect(third.querySelector('.stage-trash-meta')?.textContent).toMatch(/^删除于 .* · 2,840 字 · 3 个版本$/)
    expect(third.textContent).toContain('这一章重写过，恢复后作为旧版本放回。')
    expect([...third.querySelectorAll('button')].map(node => node.textContent?.trim())).toEqual(['恢复', '彻底删除…'])
    // 第 5 章：清理未完成 + 重试清理
    const fifth = item('第 5 章')
    expect(fifth.textContent).toContain('归航')
    expect(fifth.querySelector('.stage-trash-meta')?.textContent).toMatch(/3,120 字 · 2 个版本/)
    expect(fifth.textContent).toContain('实体稿或知识库还没清理完')
    expect([...fifth.querySelectorAll('button')].map(node => node.textContent?.trim())).toEqual(['重试清理', '恢复', '彻底删除…'])
    // 第 7 章：导入作品提示 + 超长标题换行不溢出
    const seventh = item('第 7 章')
    expect(seventh.querySelector('.stage-trash-meta')?.textContent).toMatch(/1,200 字 · 1 个版本/)
    expect(seventh.textContent).toContain('导入的作品，恢复会开一份新草稿。')
    const longName = seventh.querySelector<HTMLElement>('.stage-trash-title')!
    expect(getComputedStyle(longName).whiteSpace).toBe('normal')
    expect(longName.scrollWidth).toBeLessThanOrEqual(longName.clientWidth + 1)
    expect(rectOf(longName).right).toBeLessThanOrEqual(rectOf(seventh).right + 0.5)
    expect(rectOf(longName).height).toBeGreaterThan(32)
    // 读不全的项：只给彻底删除，不露错误码
    const broken = item('有一项读不全')
    expect(broken.dataset.damaged).toBe('true')
    expect(broken.textContent).toContain('这项坏了，没法恢复，其他章没事')
    expect(broken.textContent).not.toContain('CHAPTER_TRASH_ENTRY_INVALID')
    expect([...broken.querySelectorAll('button')].map(node => node.textContent?.trim())).toEqual(['彻底删除…'])

    // 卡片不横向溢出
    for (const card of items) {
      expect(rectOf(card).left).toBeGreaterThanOrEqual(-0.5)
      expect(rectOf(card).right).toBeLessThanOrEqual(390.5)
      expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth + 1)
    }

    // 危险区在列表底部（内容区里，不是底栏按钮）
    const danger = panel.querySelector<HTMLElement>('.pk-mcf-trash-danger')!
    expect(danger).not.toBeNull()
    expect(danger.getAttribute('aria-label')).toBe('危险区')
    expect(danger.querySelector('.pk-mcf-trash-danger-title')?.textContent).toBe('危险区')
    expect(danger.textContent).toContain('清空回收站会彻底删除里面的所有章节和版本，这一步无法撤销。')
    const emptyButton = buttonIn(danger, '清空回收站…')
    expect(emptyButton).toBeTruthy()
    expect(rectOf(emptyButton).height).toBeGreaterThanOrEqual(47.5)
    expect(panel.querySelector('.pk-m-sheet-foot')?.contains(emptyButton)).toBe(false)
    // 底栏固定：只有关闭，位于视口底部
    const footer = panel.querySelector<HTMLElement>('.pk-m-sheet-foot')!
    const footerRect = rectOf(footer)
    expect(footerRect.bottom).toBeLessThanOrEqual(844.5)
    expect(footerRect.top).toBeGreaterThan(740)
    const footerClose = buttonIn(footer, '关闭')
    expect(rectOf(footerClose).height).toBeGreaterThanOrEqual(47.5)
    expect(rectOf(footerClose).width).toBeGreaterThan(300)

    // 长列表：body 内部纵向滚动、无横向溢出；滚到底后危险区按钮在视口内，底栏仍贴底
    const body = panel.querySelector<HTMLElement>('.pk-mcf-trash-body')!
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth + 1)
    expect(body.scrollHeight).toBeGreaterThan(body.clientHeight)
    await act(async () => { body.scrollTop = body.scrollHeight })
    const emptyRect = rectOf(emptyButton)
    expect(emptyRect.top).toBeGreaterThanOrEqual(0)
    expect(emptyRect.bottom).toBeLessThanOrEqual(footerRect.top + 1)
    expect(rectOf(footer).bottom).toBeLessThanOrEqual(844.5)
    expectTouchTargets(panel)
    expect(body.scrollWidth).toBeLessThanOrEqual(body.clientWidth + 1)
  })

  it('恢复/失败原因/重试清理：恢复成功走 chapter:trash-restore 并移除条目；失败保留条目且提示原因；重试清理走 chapter:retry-deletion', async () => {
    await render(true)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    await waitSheet()
    await expect.poll(() => sheet()?.querySelector('.pk-m-sheet-title')?.textContent).toBe('回收站（3）')

    // 恢复被拒：保留条目、给本地化原因、不露错误码
    restoreResult = { success: false, failure: { code: 'CHAPTER_RESTORE_BATCH_UNFINISHED' } }
    await act(async () => buttonIn(item('第 3 章'), '恢复').click())
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect((toast.error as unknown as ReturnType<typeof vi.fn>).mock.calls.map(call => call[0]).join('\n')).toMatch(/正文还在。等批量创作写完或取消/)
    expect((toast.error as unknown as ReturnType<typeof vi.fn>).mock.calls.map(call => call[0]).join('\n')).not.toContain('CHAPTER_RESTORE_BATCH_UNFINISHED')
    await expect.poll(() => sheet()?.querySelector('.pk-m-sheet-title')?.textContent).toBe('回收站（3）')
    expect(item('第 3 章')).toBeTruthy()
    await vi.waitFor(() => expect(buttonIn(item('第 3 章'), '恢复').disabled).toBe(false))

    // 恢复成功：发原载荷，Toast 说明恢复了什么，列表重读后条目消失、计数减少
    restoreResult = { success: true, outcome: 'restored', chapterNumber: 3, draftId: 30, finalizationId: 'fin-3', publicationStatus: 'published' }
    await act(async () => buttonIn(item('第 3 章'), '恢复').click())
    await vi.waitFor(() => expect(calls('chapter:trash-restore')).toHaveLength(2))
    expect(calls('chapter:trash-restore')[1]![1]).toEqual({ deletionId: 'del-3', draftId: 30, expectedMode: 'into-gap' })
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalled())
    expect((toast.success as unknown as ReturnType<typeof vi.fn>).mock.calls.map(call => call[0]).join('\n')).toMatch(/已恢复第 3 章的正文和全部版本/)
    await expect.poll(() => sheet()?.querySelector('.pk-m-sheet-title')?.textContent).toBe('回收站（2）')
    expect([...document.querySelectorAll('.stage-trash-item')].some(node => node.textContent?.includes('第 3 章'))).toBe(false)

    // 重试清理：续跑清理，完成后不再标清理未完成
    const fifthBefore = item('第 5 章')
    expect(fifthBefore.textContent).toContain('实体稿或知识库还没清理完')
    await vi.waitFor(() => expect(buttonIn(item('第 5 章'), '重试清理').disabled).toBe(false))
    await act(async () => buttonIn(fifthBefore, '重试清理').click())
    await vi.waitFor(() => expect(calls('chapter:retry-deletion')).toHaveLength(1))
    expect(calls('chapter:retry-deletion')[0]![1]).toBe('del-5')
    await expect.poll(() => item('第 5 章').textContent).not.toContain('还没清理完')
    await expect.poll(() => toast.success).toHaveBeenCalledTimes(2)
    expect((toast.success as unknown as ReturnType<typeof vi.fn>).mock.calls[1]?.[0]).toMatch(/第 5 章「灯塔5」的清理完成了/)
    expect(sheet()).not.toBeNull()
  })

  it('彻底删除单项与清空回收站：危险确认盖在回收站页之上、写清后果与无法撤销、取消不删、确认才调 chapter:trash-purge；清空后列表变空且危险区消失', async () => {
    entries = [
      entry(3, { chapterTitle: '潮声', cleanup: 'failed' }),
      entry(5, { chapterTitle: '归航', cleanup: 'completed' }),
    ]
    damaged = [{ deletionId: 'del-broken', error: 'CHAPTER_TRASH_ENTRY_INVALID' }]
    await render(true)
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    let panel = await waitSheet()
    await expect.poll(() => sheet()?.querySelector('.pk-m-sheet-title')?.textContent).toBe('回收站（3）')

    // 已清理完的项：彻底删除确认不带残留说明
    await act(async () => buttonIn(item('第 5 章'), '彻底删除…').click())
    let confirm = dialogByTitle('彻底删除第 5 章「归航」？')
    const confirmRect = rectOf(confirm)
    expect(confirmRect.left).toBeGreaterThanOrEqual(-0.5)
    expect(confirmRect.right).toBeLessThanOrEqual(390.5)
    expect(confirm.textContent).toContain('第 5 章的正文和版本会彻底删除，其他章节不受影响。')
    expect(confirm.textContent).toContain('这一步无法撤销。')
    expect(confirm.textContent).not.toContain('残留')
    const cancelPurge = buttonIn(confirm, '取消')
    const confirmPurge = buttonIn(confirm, '彻底删除')
    expect(rectOf(cancelPurge).height).toBeGreaterThanOrEqual(43.5)
    expect(rectOf(confirmPurge).height).toBeGreaterThanOrEqual(43.5)
    expectTouchTargets(confirm)
    // 危险确认的层级高于回收站抽屉（不会被抽屉盖住）
    expect(Number(getComputedStyle(confirm).zIndex)).toBeGreaterThan(Number(getComputedStyle(panel.parentElement!).zIndex))
    await act(async () => cancelPurge.click())
    await expect.poll(() => [...document.querySelectorAll('[role="dialog"]')].some(node => node.querySelector('h2')?.textContent === '彻底删除第 5 章「归航」？')).toBe(false)
    expect(calls('chapter:trash-purge')).toEqual([])
    expect(sheet()?.querySelector('.pk-m-sheet-title')?.textContent).toBe('回收站（3）')

    // 清理未完成的项：确认追加残留说明；确认后只删这一项
    await act(async () => buttonIn(item('第 5 章'), '彻底删除…').click())
    confirm = dialogByTitle('彻底删除第 5 章「归航」？')
    await act(async () => buttonIn(confirm, '彻底删除').click())
    await vi.waitFor(() => expect(calls('chapter:trash-purge')).toHaveLength(1))
    expect(calls('chapter:trash-purge')[0]![1]).toEqual({ deletionIds: ['del-5'] })
    await expect.poll(() => sheet()?.querySelector('.pk-m-sheet-title')?.textContent).toBe('回收站（2）')
    expect([...document.querySelectorAll('.stage-trash-item')].some(node => node.textContent?.includes('第 5 章'))).toBe(false)
    await vi.waitFor(() => expect(buttonIn(item('第 3 章'), '彻底删除…').disabled).toBe(false))

    // 清理未完成的第 3 章：确认框含残留说明；取消后保留
    await act(async () => buttonIn(item('第 3 章'), '彻底删除…').click())
    confirm = dialogByTitle('彻底删除第 3 章「潮声」？')
    expect(confirm.textContent).toContain('第 3 章的正文和版本会彻底删除，其他章节不受影响。')
    expect(confirm.textContent).toContain('它的清理没做完，项目文件夹或知识库里可能还有残留，需要时请手动删掉。')
    expect(confirm.textContent).toContain('这一步无法撤销。')
    await act(async () => buttonIn(confirm, '取消').click())
    await expect.poll(() => [...document.querySelectorAll('[role="dialog"]')].some(node => node.querySelector('h2')?.textContent === '彻底删除第 3 章「潮声」？')).toBe(false)
    expect(calls('chapter:trash-purge')).toHaveLength(1)
    expect(sheet()?.querySelector('.pk-m-sheet-title')?.textContent).toBe('回收站（2）')

    // 清空回收站：危险区按钮打开确认，汇总数量 + 未完成清理项提醒 + 无法撤销，确认才删
    await act(async () => buttonIn(sheet()!.querySelector('.pk-mcf-trash-danger')!, '清空回收站…').click())
    confirm = dialogByTitle('清空回收站？')
    expect(confirm.textContent).toContain('回收站里的 2 项会彻底删除，其他章节不受影响。')
    expect(confirm.textContent).toContain('其中 1 项清理没做完，项目文件夹或知识库里可能还有残留，需要时请手动删掉。')
    expect(confirm.textContent).toContain('这一步无法撤销。')
    const confirmEmpty = buttonIn(confirm, '清空回收站')
    expect(confirmEmpty.classList.contains('pi-btn--danger-solid')).toBe(true)
    expect(rectOf(confirmEmpty).height).toBeGreaterThanOrEqual(43.5)
    await act(async () => confirmEmpty.click())
    await vi.waitFor(() => expect(calls('chapter:trash-purge')).toHaveLength(2))
    expect(calls('chapter:trash-purge')[1]![1]).toEqual({ deletionIds: ['del-3', 'del-broken'] })
    await expect.poll(() => sheet()?.querySelector('.pk-m-sheet-title')?.textContent).toBe('回收站（0）')
    panel = sheet()!
    expect(panel.textContent).toContain('回收站是空的。删除的章节会放在这里。')
    expect(panel.querySelector('.pk-mcf-trash-danger')).toBeNull()
    expect(panel.querySelector('.pk-mcf-trash-danger, .stage-trash-item')).toBeNull()
    expect(buttonIn(panel.querySelector('.pk-m-sheet-foot')!, '关闭')).toBeTruthy()
    await vi.waitFor(() => expect((toast.success as unknown as ReturnType<typeof vi.fn>).mock.calls.map(call => call[0])).toContain('已清空回收站。'))
  })

  it('1280px 桌面零回归：仍为原 InkDialog（.pi-dialog，无移动全屏页/危险区），底栏保留清空回收站…与关闭，列表仍是桌面行布局', async () => {
    entries = [entry(3), entry(5, { cleanup: 'failed', versionCount: 1, wordCount: 1200 })]
    damaged = [{ deletionId: 'del-broken', error: 'CHAPTER_TRASH_ENTRY_INVALID' }]
    await render(false)
    await expect.poll(() => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].some(node => node.querySelector('h2')?.textContent === '回收站（3）')).toBe(true)
    const dia = dialogByTitle('回收站（3）')
    expect(dia.classList.contains('pi-dialog')).toBe(true)
    expect(dia.closest('.paper-ink')?.getAttribute('data-mobile')).toBeNull()
    expect(document.querySelector('.pk-mcf-trash-sheet, .pk-m-csheet, .pk-m-sheet')).toBeNull()
    expect(document.querySelector('.pk-mcf-trash-danger')).toBeNull()
    expect(dia.textContent).not.toContain('危险区')
    const foot = dia.querySelector<HTMLElement>('.pi-dialog-foot')!
    expect([...foot.querySelectorAll('button')].map(node => node.textContent?.trim())).toEqual(['清空回收站…', '关闭'])
    expect(dia.querySelector('.stage-trash-list')).not.toBeNull()
    expect(document.querySelectorAll('.stage-trash-item')).toHaveLength(3)
    const first = item('第 3 章')
    expect(getComputedStyle(first).flexDirection).toBe('row')
    expect(rectOf(dia).width).toBeLessThanOrEqual(480.5)
    expect(globalEventBus).toBeTruthy()
  })
})
