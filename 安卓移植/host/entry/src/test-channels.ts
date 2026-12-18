// Test / adaptation channels for the P2-2 vertical slice.
//
// Every channel in this file is registered through the upstream `electron/ipc/handle.ts` `handle()`
// (so it goes through the same guard + sanitization path as real controllers) and is labelled
// `test-adapter` in the runtime channel catalog. They are NOT upstream controllers; they exist so
// the host entry can drive real upstream repositories (`ProjectCoreRepository`, `DraftRepository`)
// and inspect the real database / shim state through the P1-2 bridge protocol.
import { dialog, safeStorage, getShimWarnings } from 'electron'
import { handle } from '../../../../electron/ipc/handle'
import { getProjectDb, getCurrentProjectPath } from '../../../../electron/database'
import { ProjectCoreRepository } from '../../../../electron/repositories/project-core-repository'
import { DraftRepository } from '../../../../electron/repositories/draft-repository'
import { CURRENT_DESKTOP_SCHEMA_VERSION } from '../../../../electron/migrations/desktop-registry'
import type { NotifyNativeAction, SafNativeAction, TestChannelContext } from './types'

const SAF_ACTIONS: readonly SafNativeAction[] = [
  'pickFiles', 'pickDirectory', 'saveFile', 'writeTreeFile', 'createTreeDirectory', 'writeUriFile', 'getSafState',
]

function readDbInfo() {
  const db = getProjectDb()
  if (!db) throw new Error('PROJECT_NOT_OPEN')
  const userVersion = Number(db.pragma('user_version', { simple: true }))
  const rows = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all() as Array<{ name: string }>
  const tables = rows.map((row) => row.name)
  const viewRows = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'view' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all() as Array<{ name: string }>
  const views = viewRows.map((row) => row.name)
  const journalMode = String(db.pragma('journal_mode', { simple: true }))
  const integrity = String(db.pragma('integrity_check', { simple: true }))
  const foreignKeyCheck = db.pragma('foreign_key_check') as unknown[]
  return {
    schemaVersion: CURRENT_DESKTOP_SCHEMA_VERSION,
    userVersion,
    schemaCurrent: userVersion === CURRENT_DESKTOP_SCHEMA_VERSION,
    tableCount: tables.length,
    tables,
    viewCount: views.length,
    views,
    hasGenerationRuns: tables.includes('generation_runs'),
    hasProjectCore: tables.includes('project_core'),
    hasDrafts: tables.includes('drafts_all') || tables.includes('drafts'),
    hasDraftsView: views.includes('drafts'),
    hasContents: tables.includes('contents'),
    journalMode,
    integrity,
    foreignKeyCheckCount: Array.isArray(foreignKeyCheck) ? foreignKeyCheck.length : -1,
    currentProjectPath: getCurrentProjectPath(),
  }
}

export function registerTestChannels(ctx: TestChannelContext): void {
  handle('host:ping', () => ({
    ok: true,
    node: process.version,
    platform: process.platform,
    sqlite: process.versions.sqlite ?? null,
    dataDir: ctx.info().dataDir,
    pid: process.pid,
    at: Date.now(),
  }))

  handle('host:runtime-info', () => ctx.info())
  handle('host:diagnostics', () => ctx.diagnostics())
  handle('host:shim-warnings', () => getShimWarnings())

  handle('host:create-project', (_event, input: unknown) => ctx.createProject(
    input && typeof input === 'object' && !Array.isArray(input) ? input as never : {},
  ))
  handle('host:open-project', (_event, projectPath: unknown) => {
    if (typeof projectPath !== 'string' || !projectPath) throw new Error('HOST_PROJECT_PATH_REQUIRED')
    return ctx.openProject(projectPath)
  })
  handle('host:close-project', () => {
    ctx.closeProject()
    return { success: true }
  })

  handle('host:db-info', () => readDbInfo())

  handle('host:project-core-get', () => ProjectCoreRepository.get())
  handle('host:project-core-update', (_event, data: unknown) => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('HOST_PROJECT_CORE_INPUT_INVALID')
    ProjectCoreRepository.update(data as never)
    return ProjectCoreRepository.get()
  })

  handle('host:draft-create', (_event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('HOST_DRAFT_INPUT_INVALID')
    const p = input as Record<string, unknown>
    const chapterNumber = Number(p.chapterNumber)
    if (!Number.isSafeInteger(chapterNumber) || chapterNumber < 1) throw new Error('HOST_DRAFT_CHAPTER_INVALID')
    const content = typeof p.content === 'string' ? p.content : ''
    const wordCount = typeof p.wordCount === 'number' && Number.isFinite(p.wordCount)
      ? Math.trunc(p.wordCount)
      : Array.from(content).length
    const source = p.source === 'rewrite' ? 'rewrite' : 'write'
    const sourceDependencies = Array.isArray(p.sourceDependencies) ? p.sourceDependencies : undefined
    const id = DraftRepository.create({
      chapterNumber,
      source,
      content,
      wordCount,
      ...(sourceDependencies ? { sourceDependencies: sourceDependencies as never } : {}),
    })
    return { id, draft: DraftRepository.getFull(id) }
  })
  handle('host:draft-get', (_event, id: unknown) => {
    const draft = DraftRepository.getFull(Number(id))
    if (!draft) throw new Error('HOST_DRAFT_NOT_FOUND')
    return draft
  })
  handle('host:draft-list', () => DraftRepository.listAll())
  handle('host:draft-update-content', (_event, id: unknown, content: unknown, wordCount: unknown) => {
    const draftId = Number(id)
    if (!Number.isSafeInteger(draftId) || draftId < 1) throw new Error('HOST_DRAFT_ID_INVALID')
    if (typeof content !== 'string') throw new Error('HOST_DRAFT_CONTENT_INVALID')
    const count = typeof wordCount === 'number' && Number.isFinite(wordCount) ? Math.trunc(wordCount) : Array.from(content).length
    DraftRepository.updateContent(draftId, content, count)
    return DraftRepository.getFull(draftId)
  })

  handle('host:keystore-roundtrip', (_event, text: unknown) => {
    if (typeof text !== 'string') throw new Error('HOST_KEYSTORE_INPUT_INVALID')
    const available = safeStorage.isEncryptionAvailable()
    const encrypted = safeStorage.encryptString(text)
    const encryptedAgain = safeStorage.encryptString(text)
    const decrypted = safeStorage.decryptString(encrypted)
    const backend = typeof (safeStorage as unknown as { getSelectedStorageBackend?: () => string }).getSelectedStorageBackend === 'function'
      ? (safeStorage as unknown as { getSelectedStorageBackend: () => string }).getSelectedStorageBackend()
      : null
    return {
      available,
      backend,
      decrypted,
      roundtripOk: decrypted === text,
      encryptedBytes: encrypted.length,
      randomizedIv: !encrypted.equals(encryptedAgain),
      containsPlaintext: encrypted.includes(Buffer.from(text, 'utf8')),
      formatPrefix: encrypted.subarray(0, 6).toString('utf8'),
    }
  })

  // P2-5a: queue a dialog preset from the renderer side (same effect as runtime.queueDialogResult) so device
  // e2e can drive upstream dialog-based flows (dialog:select-folder → project:create / project:open) before a
  // real Android SAF picker is wired.
  handle('host:dialog-queue', (_event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('HOST_DIALOG_PRESET_INVALID')
    const p = input as Record<string, unknown>
    const kind = String(p.kind ?? '')
    if (!['open', 'save', 'messageBox', 'pickFiles', 'pickDirectory', 'saveFile'].includes(kind)) {
      throw new Error('HOST_DIALOG_PRESET_KIND_INVALID')
    }
    ctx.queueDialogResult(kind as never, p.value)
    return { success: true, kind }
  })

  // Exercises the shim dialog + host preset queues (pickFiles / pickDirectory / saveFile / showMessageBox).
  handle('host:dialog-probe', async (_event, input: unknown) => {
    const p = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
    const kind = p.kind
    const options = (p.options && typeof p.options === 'object' && !Array.isArray(p.options) ? p.options : {}) as Record<string, unknown>
    if (kind === 'open' || kind === 'directory') {
      const opts = kind === 'directory'
        ? { ...options, properties: Array.isArray(options.properties) ? options.properties : ['openDirectory'] }
        : options
      return await dialog.showOpenDialog(opts as never)
    }
    if (kind === 'save') return await dialog.showSaveDialog(options as never)
    if (kind === 'messageBox') return await dialog.showMessageBox(options as never)
    throw new Error('HOST_DIALOG_KIND_INVALID')
  })

  // P2-11: raw SAF bridge probe (host → WebView `host:saf-request` → native PagekinPlatform → `saf:response`).
  // Used by saf-e2e to exercise native pickFiles/pickDirectory/saveFile/writeTreeFile directly and by local tests
  // to drive the broker with synthetic responses. Never used by the upstream React renderer.
  handle('host:saf-probe', async (_event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('HOST_SAF_PROBE_INPUT_INVALID')
    const p = input as Record<string, unknown>
    const action = String(p.action ?? '') as SafNativeAction
    if (!SAF_ACTIONS.includes(action)) throw new Error('HOST_SAF_PROBE_ACTION_INVALID')
    const params = p.params && typeof p.params === 'object' && !Array.isArray(p.params) ? p.params as Record<string, unknown> : {}
    const timeoutMs = typeof p.timeoutMs === 'number' && p.timeoutMs > 0 ? p.timeoutMs : undefined
    return await ctx.safRequest(action, params, timeoutMs ? { timeoutMs } : undefined)
  })

  // P2-13: raw notification bridge probe (host → WebView `host:notify-request` → native PagekinPlatform
  // .showStageNotification/.cancelStageNotification/.getNotificationStatus → `notify:response`).
  // Used by notify-e2e to trigger/verify native notifications and by local tests with synthetic responses.
  handle('host:notify-probe', async (_event, input: unknown) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('HOST_NOTIFY_PROBE_INPUT_INVALID')
    const p = input as Record<string, unknown>
    const action = String(p.action ?? 'show') as NotifyNativeAction
    if (action !== 'show' && action !== 'cancel' && action !== 'get-status') throw new Error('HOST_NOTIFY_PROBE_ACTION_INVALID')
    let params: Record<string, unknown> = {}
    if (p.params && typeof p.params === 'object' && !Array.isArray(p.params)) {
      params = p.params as Record<string, unknown>
    } else {
      for (const [key, value] of Object.entries(p)) {
        if (key === 'action' || key === 'timeoutMs') continue
        params[key] = value
      }
    }
    const timeoutMs = typeof p.timeoutMs === 'number' && p.timeoutMs > 0 ? p.timeoutMs : undefined
    return await ctx.notifyRequest(action, params, timeoutMs ? { timeoutMs } : undefined)
  })

  // P1-2 echo semantics: 0 args -> null, 1 arg -> value, >1 -> array.
  handle('host:echo', (...args: unknown[]) => {
    const values = args.slice(1) // first arg is the IpcMainInvokeEvent
    if (values.length === 0) return null
    if (values.length === 1) return values[0]
    return values
  })

  handle('host:throw', () => {
    throw new Error('HOST_TEST_THROW_SECRET_DETAIL')
  })
  handle('host:throw-registered', () => {
    throw new Error('PROJECT_NOT_OPEN')
  })
  handle('host:throw-coded', () => {
    throw Object.assign(new Error('PROJECT_NOT_OPEN'), { code: 'PROJECT_NOT_OPEN' })
  })
}
