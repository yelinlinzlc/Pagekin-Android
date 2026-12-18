// P2-13 F-02: stage notification payload normalization + route inference.
//
// Upstream today (`src/services/workflows/stage-notice.ts`) sends only `{ title, body }` through
// `window:notify-stage`; `electron/controllers/stage-notification-controller.ts` only focuses the window on click
// and there is no upstream click/route IPC event. Until D3 extends `StageNotice` with optional structured fields
// (documented contract below), this module:
//   - validates an explicit `route` / `runId` / `chapterNumber` / `severity` / `actions` when present;
//   - otherwise infers a safe NavigationIntent-shaped route from the localized zh/en title (marked `inferred`);
//   - infers the Android channel (`generation_failed` high importance vs `generation_done` default).
//
// Upstream `NavigationIntent` kinds (`src/stores/navigation/navigation-intents.ts`):
//   { kind:'chapter', chapterNumber, write?, postProcess? }
//   { kind:'run', facet:'output'|'tasks'|'log'|'models', runId? }
//   { kind:'stage', stage?:'setup'|'architecture'|'blueprint'|'manuscript' }
//   { kind:'resource', page:'plot'|'knowledge'|'history' }
//   { kind:'settings', section, addModel? }

export type NotificationRoute =
  | { kind: 'chapter'; chapterNumber: number; postProcess?: true; view?: string; write?: unknown }
  | { kind: 'run'; facet: 'output' | 'tasks' | 'log' | 'models'; runId?: string }
  | { kind: 'stage'; stage?: 'setup' | 'architecture' | 'blueprint' | 'manuscript' }
  | { kind: 'resource'; page: 'plot' | 'knowledge' | 'history' }
  | { kind: 'settings'; section: string; addModel?: boolean }

export type NotificationChannelId = 'generation_done' | 'generation_failed' | 'background_task'

export interface NotificationActionSpec {
  id: 'stop' | 'open'
  label?: string
}

export interface StageNoticeInput {
  title?: unknown
  body?: unknown
  id?: unknown
  runId?: unknown
  chapterNumber?: unknown
  route?: unknown
  channel?: unknown
  severity?: unknown
  kind?: unknown
  status?: unknown
  actions?: unknown
  ongoing?: unknown
}

export interface StageNotificationParams {
  id: string
  channel: NotificationChannelId
  title: string
  text: string
  route?: NotificationRoute
  runId?: string
  chapterNumber?: number
  actions: NotificationActionSpec[]
  ongoing: boolean
  routeInferred: boolean
  kind: 'completed' | 'failed' | 'running'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function positiveInt(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10)
  return Number.isSafeInteger(n) && n >= 1 ? n : null
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Validates an explicit route from a (future) structured StageNotice. Unknown/invalid routes are dropped. */
export function validateNotificationRoute(value: unknown): NotificationRoute | null {
  if (!isRecord(value)) return null
  const kind = value.kind
  if (kind === 'chapter') {
    const chapterNumber = positiveInt(value.chapterNumber)
    if (chapterNumber === null) return null
    const route: NotificationRoute = { kind: 'chapter', chapterNumber }
    if (value.postProcess === true) route.postProcess = true
    const view = nonEmptyString(value.view)
    if (view) route.view = view
    if (isRecord(value.write)) route.write = value.write
    return route
  }
  if (kind === 'run') {
    const facet = value.facet
    if (facet !== 'output' && facet !== 'tasks' && facet !== 'log' && facet !== 'models') return null
    const route: NotificationRoute = { kind: 'run', facet }
    const runId = nonEmptyString(value.runId)
    if (runId) route.runId = runId
    return route
  }
  if (kind === 'stage') {
    const stage = value.stage
    if (stage === undefined || stage === null) return { kind: 'stage' }
    if (stage === 'setup' || stage === 'architecture' || stage === 'blueprint' || stage === 'manuscript') return { kind: 'stage', stage }
    return null
  }
  if (kind === 'resource') {
    const page = value.page
    if (page === 'plot' || page === 'knowledge' || page === 'history') return { kind: 'resource', page }
    return null
  }
  if (kind === 'settings') {
    const section = nonEmptyString(value.section)
    if (!section) return null
    const route: NotificationRoute = { kind: 'settings', section }
    if (value.addModel === true) route.addModel = true
    return route
  }
  return null
}

export function normalizeNotificationActions(value: unknown): NotificationActionSpec[] {
  if (!Array.isArray(value)) return []
  const out: NotificationActionSpec[] = []
  for (const raw of value) {
    const id = typeof raw === 'string' ? raw : (isRecord(raw) ? raw.id : null)
    if (id !== 'stop' && id !== 'open') continue
    if (out.some((item) => item.id === id)) continue
    const label = isRecord(raw) ? nonEmptyString(raw.label) ?? undefined : undefined
    out.push(label ? { id, label } : { id })
    if (out.length >= 3) break
  }
  return out
}

export interface RouteInference {
  route: NotificationRoute | null
  kind: 'completed' | 'failed' | 'running'
  chapterNumber: number | null
  startChapter: number | null
  endChapter: number | null
  reason: string
}

const STAGE_VIEW: Record<string, string> = {
  '写作': 'draft',
  '审稿': 'review',
  '修稿': 'merge',
  '定稿': 'finalize',
  draft: 'draft',
  review: 'review',
  revision: 'merge',
  finalization: 'finalize',
}

/** Infers route/severity from the localized zh/en titles produced by upstream `stageNotice()`. */
export function inferNotificationRoute(title: string, body = ''): RouteInference {
  const text = `${title}\n${body}`
  const base = { chapterNumber: null as number | null, startChapter: null as number | null, endChapter: null as number | null }

  // ── Finalization gap (completed with unfinished post-process steps) ──
  let m = /^第\s*(\d+)\s*章已定稿[，,]\s*/.exec(title)
  if (m) {
    const chapterNumber = Number(m[1])
    return {
      route: { kind: 'chapter', chapterNumber, postProcess: true, view: 'finalize-gap' },
      kind: 'failed', chapterNumber, startChapter: null, endChapter: null, reason: 'finalize-gap-zh',
    }
  }
  m = /^Chapter\s+(\d+)\s+finalized,\s*but\s+/i.exec(title)
  if (m) {
    const chapterNumber = Number(m[1])
    return {
      route: { kind: 'chapter', chapterNumber, postProcess: true, view: 'finalize-gap' },
      kind: 'failed', chapterNumber, startChapter: null, endChapter: null, reason: 'finalize-gap-en',
    }
  }

  // ── Batch (whole-batch single notification) ──
  m = /^第\s*(\d+)\s*至\s*(\d+)\s*章批量创作完成$/.exec(title)
  if (m) {
    return {
      route: { kind: 'run', facet: 'tasks' },
      kind: 'completed', chapterNumber: null, startChapter: Number(m[1]), endChapter: Number(m[2]), reason: 'batch-completed-zh-range',
    }
  }
  m = /^第\s*(\d+)\s*章批量创作完成$/.exec(title)
  if (m) {
    const n = Number(m[1])
    return {
      route: { kind: 'run', facet: 'tasks' },
      kind: 'completed', chapterNumber: n, startChapter: n, endChapter: n, reason: 'batch-completed-zh-single',
    }
  }
  m = /^Batch writing finished for chapters?\s+(\d+)(?:\s*[–—~-]\s*(\d+))?$/i.exec(title)
  if (m) {
    const start = Number(m[1])
    const end = m[2] ? Number(m[2]) : start
    return {
      route: { kind: 'run', facet: 'tasks' },
      kind: 'completed', chapterNumber: start === end ? start : null, startChapter: start, endChapter: end, reason: 'batch-completed-en',
    }
  }
  m = /^批量创作停在第\s*(\d+)\s*章$/.exec(title)
  if (m) {
    return {
      route: { kind: 'run', facet: 'tasks' },
      kind: 'failed', chapterNumber: null, startChapter: null, endChapter: Number(m[1]), reason: 'batch-stopped-zh',
    }
  }
  m = /^Batch writing stopped at chapter\s+(\d+)$/i.exec(title)
  if (m) {
    return {
      route: { kind: 'run', facet: 'tasks' },
      kind: 'failed', chapterNumber: null, startChapter: null, endChapter: Number(m[1]), reason: 'batch-stopped-en',
    }
  }

  // ── Single chapter stage completed / failed ──
  m = /^第\s*(\d+)\s*章(写作|审稿|修稿|定稿)(完成|没完成)$/.exec(title)
  if (m) {
    const chapterNumber = Number(m[1])
    const view = STAGE_VIEW[m[2]] ?? undefined
    const failed = m[3] === '没完成'
    if (failed) {
      return {
        route: { kind: 'run', facet: 'output' },
        kind: 'failed', chapterNumber, startChapter: null, endChapter: null, reason: 'stage-failed-zh',
      }
    }
    return {
      route: { kind: 'chapter', chapterNumber, view },
      kind: 'completed', chapterNumber, startChapter: null, endChapter: null, reason: 'stage-completed-zh',
    }
  }
  m = /^Chapter\s+(\d+)\s+(draft|review|revision|finalization)\s+(finished|didn't finish)$/i.exec(title)
  if (m) {
    const chapterNumber = Number(m[1])
    const view = STAGE_VIEW[m[2].toLowerCase()] ?? undefined
    const failed = /didn't/i.test(m[3])
    if (failed) {
      return {
        route: { kind: 'run', facet: 'output' },
        kind: 'failed', chapterNumber, startChapter: null, endChapter: null, reason: 'stage-failed-en',
      }
    }
    return {
      route: { kind: 'chapter', chapterNumber, view },
      kind: 'completed', chapterNumber, startChapter: null, endChapter: null, reason: 'stage-completed-en',
    }
  }

  // Fallback: no route; severity inferred from generic failure wording.
  const failedWording = /没完成|未完成|停在第|失败|didn't finish|not finished|stopped at|failed/i.test(text)
  return {
    route: null,
    kind: failedWording ? 'failed' : 'completed',
    chapterNumber: null, startChapter: null, endChapter: null,
    reason: failedWording ? 'fallback-failed-wording' : 'fallback-generic',
  }
}

const FAILED_TITLE_RE = /没完成|未完成|停在第|失败|didn't finish|not finished|stopped at|failed/i

export function normalizeChannel(value: unknown, kind: 'completed' | 'failed' | 'running'): NotificationChannelId {
  const raw = nonEmptyString(value)?.toLowerCase() ?? ''
  if (raw === 'generation_failed' || raw === 'failed' || raw === 'error' || raw === 'high') return 'generation_failed'
  if (raw === 'background_task' || raw === 'background' || raw === 'running' || raw === 'progress') return 'background_task'
  if (raw === 'generation_done' || raw === 'done' || raw === 'default') return 'generation_done'
  if (kind === 'failed') return 'generation_failed'
  if (kind === 'running') return 'background_task'
  return 'generation_done'
}

/** Builds the native `showStageNotification` params from an upstream `StageNotice` (+ optional D3 extensions). */
export function buildStageNotificationParams(notice: StageNoticeInput, fallbackId: number | string): StageNotificationParams {
  const title = typeof notice?.title === 'string' ? notice.title : String(notice?.title ?? '')
  const body = typeof notice?.body === 'string' ? notice.body : String(notice?.body ?? '')
  const explicitRoute = validateNotificationRoute(notice?.route)
  const inference = inferNotificationRoute(title, body)

  const explicitStatus = nonEmptyString(notice?.status)?.toLowerCase()
  const explicitKind = nonEmptyString(notice?.kind)?.toLowerCase()
  let kind: 'completed' | 'failed' | 'running' = inference.kind
  if (explicitStatus === 'failed' || explicitKind === 'failed' || explicitKind === 'error') kind = 'failed'
  else if (explicitStatus === 'completed' || explicitKind === 'completed' || explicitKind === 'done') kind = 'completed'
  else if (explicitStatus === 'running' || explicitKind === 'running') kind = 'running'
  else if (notice?.ongoing === true) kind = 'running'
  else if (explicitStatus === undefined && explicitKind === undefined && FAILED_TITLE_RE.test(title)) kind = 'failed'

  const channel = normalizeChannel(notice?.channel ?? notice?.severity, kind)
  const explicitRunId = nonEmptyString(notice?.runId)
  const explicitChapter = positiveInt(notice?.chapterNumber)
  let route: NotificationRoute | undefined = explicitRoute ?? undefined
  let routeInferred = false
  if (!route) {
    if (explicitChapter !== null && explicitRunId) {
      route = { kind: 'run', facet: 'output', runId: explicitRunId }
      routeInferred = true
    } else if (inference.route) {
      route = inference.route
      routeInferred = true
    }
    if (route && route.kind === 'run' && explicitRunId && !route.runId) route = { ...route, runId: explicitRunId }
  }
  const chapterNumber = explicitChapter ?? (route && route.kind === 'chapter' ? route.chapterNumber : null) ?? inference.chapterNumber ?? undefined
  const key = nonEmptyString(notice?.id) ?? explicitRunId ?? `stage-${fallbackId}`
  const params: StageNotificationParams = {
    id: key,
    channel,
    title,
    text: body,
    actions: normalizeNotificationActions(notice?.actions),
    ongoing: notice?.ongoing === true || channel === 'background_task',
    routeInferred,
    kind,
  }
  if (route) params.route = route
  if (explicitRunId) params.runId = explicitRunId
  if (chapterNumber !== null && chapterNumber !== undefined) params.chapterNumber = chapterNumber
  return params
}
