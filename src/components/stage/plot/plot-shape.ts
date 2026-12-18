import {
  isTerminalNarrativeThreadStatus,
  narrativeThreadSchedule,
  type NarrativeThreadEventType,
  type NarrativeThreadView,
} from '../../../shared/narrative-thread'
import type { PlotTreeSnapshot } from '../../../shared/plot-tree'

export function plotChapters(snapshot: PlotTreeSnapshot | null, currentChapter: number): number[] {
  const values = new Set<number>()
  const add = (chapter: number) => {
    if (Number.isSafeInteger(chapter) && chapter >= 1) values.add(chapter)
  }
  add(currentChapter)
  for (const track of snapshot?.tracks ?? []) {
    add(track.startChapter)
    add(track.endChapter)
    for (const event of track.events) add(event.chapterNumber)
  }
  return [...values].sort((left, right) => left - right)
}

export function chapterWindow(chapters: readonly number[], currentChapter: number, size: number, requestedStart: number | null) {
  const currentIndex = chapters.findIndex(chapter => chapter >= currentChapter)
  const centered = Math.max(0, currentIndex - Math.floor(size / 2))
  const maximum = Math.max(0, chapters.length - size)
  const start = Math.min(requestedStart ?? centered, maximum)
  return { start, maximum, visible: chapters.slice(start, start + size) }
}

export type RouteState = 'done' | 'late' | 'todo' | 'none'

export interface RouteStop {
  kind: 'planted' | 'progressing' | 'resolved'
  chapter: number | null
  state: RouteState
}

const lastOf = (thread: NarrativeThreadView, type: NarrativeThreadEventType) =>
  thread.events.filter(event => event.type === type).at(-1)?.chapterNumber

export function threadRoute(thread: NarrativeThreadView): RouteStop[] {
  const planted = lastOf(thread, 'planted')
  const progressing = lastOf(thread, 'progressing')
  const resolved = lastOf(thread, 'resolved')
  const stops: RouteStop[] = [
    { kind: 'planted', chapter: planted ?? thread.targetStartChapter, state: planted !== undefined ? 'done' : 'todo' },
    { kind: 'progressing', chapter: progressing ?? null, state: progressing !== undefined ? 'done' : 'none' },
    { kind: 'resolved', chapter: resolved ?? thread.targetEndChapter, state: resolved !== undefined ? 'done' : 'todo' },
  ]
  if (thread.overdue && thread.status !== 'resolved' && thread.status !== 'abandoned') {
    const next = stops.find(stop => stop.state === 'todo')
    if (next) next.state = 'late'
  }
  return stops
}

/* ---------- D3-4f 移动端线索列表：按下一待写章分组 / 筛选（只做呈现，不改上游数据口径） ---------- */

export type ThreadMobileFilter = 'all' | 'due' | 'overdue' | 'foreshadow'
export type ThreadKind = 'main' | 'sub' | 'foreshadow' | 'other'

export function threadKindOf(thread: Pick<NarrativeThreadView, 'type'>): ThreadKind {
  const type = thread.type.trim()
  if (/foreshadow|伏笔|伏線/i.test(type)) return 'foreshadow'
  if (/\bmain\b|主线|本筋/i.test(type)) return 'main'
  if (/\bsub(?:plot)?\b|支线|サブ/i.test(type)) return 'sub'
  return 'other'
}

export function isThreadOpen(thread: Pick<NarrativeThreadView, 'status'>): boolean {
  return !isTerminalNarrativeThreadStatus(thread.status)
}

export function threadReferenceChapter(
  chapters: readonly { number: number; phase: string }[],
  threads: readonly NarrativeThreadView[],
): number {
  const next = chapters.find(chapter => chapter.phase === 'todo') ?? chapters.find(chapter => chapter.phase !== 'final')
  if (next) return Math.max(1, next.number)
  const openEnds = threads
    .filter(isThreadOpen)
    .map(thread => thread.targetEndChapter)
    .filter(chapter => Number.isSafeInteger(chapter) && chapter >= 1)
  return openEnds.length > 0 ? Math.min(...openEnds) : 1
}

export interface MobileThreadGroups {
  current: NarrativeThreadView[]
  overdue: NarrativeThreadView[]
  later: NarrativeThreadView[]
  done: NarrativeThreadView[]
}

export function mobileThreadGroups(threads: readonly NarrativeThreadView[], referenceChapter: number): MobileThreadGroups {
  const groups: MobileThreadGroups = { current: [], overdue: [], later: [], done: [] }
  for (const thread of threads) {
    if (!isThreadOpen(thread)) {
      groups.done.push(thread)
      continue
    }
    const schedule = narrativeThreadSchedule(thread, referenceChapter)
    if (schedule?.kind === 'overdue' || thread.overdue) groups.overdue.push(thread)
    else if (schedule?.kind === 'due' || schedule?.kind === 'assigned') groups.current.push(thread)
    else groups.later.push(thread)
  }
  return groups
}

export function threadMatchesMobileFilter(thread: NarrativeThreadView, filter: ThreadMobileFilter, referenceChapter: number): boolean {
  if (filter === 'all') return true
  if (filter === 'foreshadow') return threadKindOf(thread) === 'foreshadow'
  if (!isThreadOpen(thread)) return false
  const schedule = narrativeThreadSchedule(thread, referenceChapter)
  if (filter === 'overdue') return schedule?.kind === 'overdue' || thread.overdue
  return schedule?.kind === 'due' || schedule?.kind === 'assigned' || schedule?.kind === 'overdue' || thread.overdue
}

export function mobileThreadFilterCounts(threads: readonly NarrativeThreadView[], referenceChapter: number): Record<ThreadMobileFilter, number> {
  const counts: Record<ThreadMobileFilter, number> = { all: threads.length, due: 0, overdue: 0, foreshadow: 0 }
  for (const thread of threads) {
    if (threadMatchesMobileFilter(thread, 'due', referenceChapter)) counts.due += 1
    if (threadMatchesMobileFilter(thread, 'overdue', referenceChapter)) counts.overdue += 1
    if (threadMatchesMobileFilter(thread, 'foreshadow', referenceChapter)) counts.foreshadow += 1
  }
  return counts
}
