// P2-12: Android update IPC adapter — implements the 6 upstream `update:*` channels
// (electron/controllers/update-controller.ts + services/update-service.ts contract) on top of the P1-7 native
// updater (PagekinPlatform.checkForUpdate / downloadAndInstallUpdate / installDownloadedUpdate /
// getUpdateState) reached through the WebView bridge (`host:update-request` → bridge-shim → native →
// `update:response`). Reminder/preferences live in the same global `config.json` `updatePreferences` slot via
// the upstream GlobalConfigUpdatePreferencesStore semantics.
import type {
  UpdateAction,
  UpdateActionResponse,
  UpdateCheckResponse,
  UpdateError,
  UpdateErrorCode,
  UpdateErrorPhase,
  UpdateErrorReason,
  UpdatePreferences,
  UpdateReleaseInfo,
  UpdateReminder,
  UpdateReminderDelay,
  UpdateState,
  SafeUpdateTechnicalDetails,
} from '../../../../src/shared/update-types'
import { isHigherStableVersion } from '../../../../electron/services/update-service'
import { updateWireFailure } from '../../../../src/i18n/update-failure'

export const UPDATE_CHANNEL_NAMES = [
  'update:get-state',
  'update:check',
  'update:download',
  'update:open-release',
  'update:defer-reminder',
  'update:quit-and-install',
] as const

export interface NativeUpdateResponse {
  ok: boolean
  result?: unknown
  error?: { code?: string; message?: string }
}

export type NativeUpdateRequest = (
  action: 'get-state' | 'check' | 'download' | 'install' | 'open-release',
  params: Record<string, unknown>,
  timeoutMs: number,
) => Promise<NativeUpdateResponse>

export interface UpdatePreferencesStoreLike {
  read(): UpdatePreferences
  write(preferences: UpdatePreferences): boolean
}

export interface AndroidUpdateAdapterOptions {
  enabled: boolean
  requestNative: NativeUpdateRequest
  publish(state: UpdateState): void
  preferences: UpdatePreferencesStoreLike
  fallbackVersion: string
  now?: () => Date
}

function makeUpdateError(
  code: UpdateErrorCode,
  phase: UpdateErrorPhase,
  reason: UpdateErrorReason,
  retryable: boolean,
  safeTechnicalDetails: SafeUpdateTechnicalDetails,
): UpdateError {
  return { code, phase, reason, retryable, safeTechnicalDetails }
}

function cloneState(state: UpdateState): UpdateState {
  return {
    ...state,
    ...(state.error ? { error: { ...state.error } } : {}),
    ...(state.downloadProgress ? { downloadProgress: { ...state.downloadProgress } } : {}),
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** Android versionName is usually "1.0" / "1.5.6-android.1"; upstream isHigherStableVersion needs x.y.z. */
function padSemver(version: string): string {
  const raw = String(version ?? '').trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.exec(raw)
  return match ? `${match[1]}.${match[2]}.0${match[3] ?? ''}${match[4] ?? ''}` : raw
}

function isNewerStable(candidate: string, current: string): boolean {
  if (!candidate) return false
  return isHigherStableVersion(candidate, current)
    || isHigherStableVersion(candidate, padSemver(current))
    || isHigherStableVersion(padSemver(candidate), padSemver(current))
}

function classifyFailure(phase: 'check' | 'download', error: { code?: string; message?: string } | undefined): UpdateError {
  const code: UpdateErrorCode = phase === 'download' ? 'DOWNLOAD_FAILED' : 'CHECK_FAILED'
  const nativeCode = String(error?.code ?? '').toUpperCase()
  const text = `${nativeCode} ${error?.message ?? ''}`.toLowerCase()
  if (nativeCode === 'HTTP_403') return makeUpdateError(code, phase, 'http-forbidden', false, 'HTTP_403')
  if (nativeCode === 'HTTP_404') return makeUpdateError(code, phase, 'http-not-found', false, 'HTTP_404')
  if (nativeCode === 'HTTP_429') return makeUpdateError(code, phase, 'http-rate-limited', true, 'HTTP_429')
  if (/proxy|tunnel/.test(text)) return makeUpdateError(code, phase, 'proxy', true, 'PROXY_CONNECT_FAILED')
  if (/cert|tls|ssl/.test(text)) return makeUpdateError(code, phase, 'tls', true, 'TLS_HANDSHAKE_FAILED')
  if (/network_error|timeout|enotfound|eai_again|econn|offline|timed out|socket/.test(text)) {
    return makeUpdateError(code, phase, 'network', true, 'DNS_OR_OFFLINE')
  }
  if (/invalid_release|json_parse_error|feed_too_large|metadata/.test(text)) {
    return makeUpdateError(code, phase, 'metadata-invalid', false, 'UPDATE_METADATA_INVALID')
  }
  if (/package_mismatch|signature_mismatch|apk_unreadable|apk_verify|no_downloaded_update/.test(text)) {
    return makeUpdateError(code, phase, 'asset-missing', false, 'UPDATE_ASSET_MISSING')
  }
  return makeUpdateError(code, phase, 'unknown', true, 'UPDATE_OPERATION_FAILED')
}

interface CachedNativeCheck {
  url: string
  fileName: string
  sha256?: string
  sha256Url?: string
}

export class AndroidUpdateAdapter {
  private readonly now: () => Date
  private state: UpdateState
  private reminder?: UpdateReminder
  private downloadedVersion?: string
  private checkedAvailableVersion?: string
  private cachedCheck: CachedNativeCheck | null = null
  private releaseUrl: string | null = null
  private configuredChannel = 'github'
  private initialized = false
  private initPromise: Promise<void> | null = null
  private readonly enabled: boolean

  constructor(private readonly options: AndroidUpdateAdapterOptions) {
    this.now = options.now ?? (() => new Date())
    this.enabled = options.enabled === true
    this.state = {
      status: this.enabled ? 'idle' : 'disabled',
      currentVersion: options.fallbackVersion,
      isReminderDeferred: false,
    }
  }

  private disabledState(): UpdateState {
    return { status: 'disabled', currentVersion: this.state.currentVersion, isReminderDeferred: false }
  }

  private readPreferences(): UpdatePreferences {
    try { return this.options.preferences.read() ?? {} } catch { return {} }
  }

  private writePreferences(preferences: UpdatePreferences): boolean {
    try { return this.options.preferences.write(preferences) } catch { return false }
  }

  private reminderFor(version: string): UpdateReminder | undefined {
    if (!this.reminder || this.reminder.version !== version) return undefined
    const until = Date.parse(this.reminder.until)
    if (!Number.isFinite(until) || until <= this.now().getTime()) return undefined
    return this.reminder
  }

  private reminderStateFor(version: string): Pick<UpdateState, 'reminderUntil' | 'isReminderDeferred'> {
    const reminder = this.reminderFor(version)
    return { reminderUntil: reminder?.until, isReminderDeferred: Boolean(reminder) }
  }

  private snapshot(): UpdateState {
    const base = cloneState(this.state)
    if (!base.availableVersion) return base
    return { ...base, ...this.reminderStateFor(base.availableVersion) }
  }

  private setState(next: UpdateState): void {
    this.state = next
    const snapshot = this.snapshot()
    try { this.options.publish(snapshot) } catch { /* publish must never break update actions */ }
  }

  private ensureInitialized(): Promise<void> {
    if (this.initialized) return Promise.resolve()
    if (this.initPromise) return this.initPromise
    this.initialized = true
    if (!this.enabled) return Promise.resolve()
    this.initPromise = this.initialize().catch(() => { /* keep fallback state */ })
    return this.initPromise
  }

  private async initialize(): Promise<void> {
    const response = await this.options.requestNative('get-state', {}, 2500)
    if (!response.ok) return
    const result = record(response.result)
    if (!result) return
    const versionName = typeof result.versionName === 'string' && result.versionName.trim() ? result.versionName.trim() : this.options.fallbackVersion
    this.configuredChannel = typeof result.configuredChannel === 'string' && result.configuredChannel ? result.configuredChannel : 'github'
    if (this.configuredChannel === 'play') {
      this.state = this.disabledState()
      return
    }
    const preferences = this.readPreferences()
    this.reminder = preferences.reminder
    const available = preferences.availableUpdate && isNewerStable(preferences.availableUpdate.version, versionName)
      ? preferences.availableUpdate : undefined
    this.state = {
      status: available ? 'available' : 'idle',
      currentVersion: versionName,
      ...(available ? {
        availableVersion: available.version,
        updateAction: 'download' as UpdateAction,
        ...(available.releaseName !== undefined ? { releaseName: available.releaseName } : {}),
        ...(available.releaseNotes !== undefined ? { releaseNotes: available.releaseNotes } : {}),
        ...(available.releaseDate !== undefined ? { releaseDate: available.releaseDate } : {}),
      } : {}),
      ...(preferences.lastCheckedAt ? { lastCheckedAt: preferences.lastCheckedAt } : {}),
      isReminderDeferred: false,
      ...(available ? this.reminderStateFor(available.version) : {}),
    }
  }

  private forgetAvailableUpdate(): void {
    const preferences = this.readPreferences()
    if (!preferences.availableUpdate) return
    const next = { ...preferences }
    delete next.availableUpdate
    this.writePreferences(next)
  }

  private responseBody(
    input: Pick<UpdateCheckResponse, 'success' | 'checked'> & Partial<Pick<UpdateCheckResponse, 'updateAvailable' | 'error'>>,
  ) {
    const body: Record<string, unknown> = {
      success: input.success,
      checked: input.checked,
      updateAvailable: input.updateAvailable ?? Boolean(this.state.availableVersion),
      state: this.snapshot(),
      ...(input.error ? { failure: updateWireFailure(input.error), retryable: input.error.retryable } : {}),
    }
    return body as unknown as UpdateCheckResponse
  }

  private actionResponse(success: boolean, error?: UpdateError): UpdateActionResponse {
    const body: Record<string, unknown> = {
      success,
      state: this.snapshot(),
      ...(error ? { failure: updateWireFailure(error), retryable: error.retryable } : {}),
    }
    return body as unknown as UpdateActionResponse
  }

  async getState(): Promise<UpdateState> {
    await this.ensureInitialized()
    return this.snapshot()
  }

  async check(): Promise<UpdateCheckResponse> {
    await this.ensureInitialized()
    if (this.state.status === 'disabled') {
      return this.responseBody({
        success: false,
        checked: false,
        error: makeUpdateError('UPDATES_DISABLED', 'configuration', 'not-installed', false, 'UPDATES_DISABLED'),
      })
    }
    if (this.downloadedVersion || this.state.status === 'downloading') {
      return this.responseBody({ success: true, checked: false, updateAvailable: true })
    }
    const now = this.now()
    const preferences = this.readPreferences() ?? {}
    this.writePreferences({ ...preferences, lastCheckedAt: now.toISOString() })
    this.setState({ ...this.state, status: 'checking', lastCheckedAt: now.toISOString(), error: undefined })
    return await this.performCheck()
  }

  private async performCheck(): Promise<UpdateCheckResponse> {
    let response: NativeUpdateResponse
    try {
      response = await this.options.requestNative('check', {}, 25000)
    } catch {
      response = { ok: false, error: { code: 'NETWORK_ERROR', message: 'native update bridge unavailable' } }
    }
    const result = response.ok ? record(response.result) : null
    if (!response.ok || !result || typeof result.error === 'string') {
      const nativeError = !response.ok
        ? response.error
        : { code: typeof result?.code === 'string' ? result.code : 'CHECK_FAILED', message: typeof result?.error === 'string' ? result.error : undefined }
      const error = classifyFailure('check', nativeError)
      this.setState({ ...this.state, status: 'error', error })
      return this.responseBody({ success: false, checked: true, error })
    }
    if (typeof result.currentVersion === 'string' && result.currentVersion.trim()) {
      this.state.currentVersion = result.currentVersion.trim()
    }
    const latestVersion = typeof result.latestVersion === 'string' ? result.latestVersion.trim() : ''
    if (typeof result.configuredChannel === 'string') this.configuredChannel = result.configuredChannel
    const isNewer = result.updateAvailable === true && latestVersion.length > 0 && isNewerStable(latestVersion, this.state.currentVersion)
    if (!isNewer) {
      this.checkedAvailableVersion = undefined
      this.cachedCheck = null
      this.releaseUrl = null
      this.forgetAvailableUpdate()
      this.setState({
        ...this.state,
        status: 'not-available',
        availableVersion: undefined,
        updateAction: undefined,
        releaseName: undefined,
        releaseNotes: undefined,
        releaseDate: undefined,
        downloadProgress: undefined,
        reminderUntil: undefined,
        isReminderDeferred: false,
      })
      return this.responseBody({ success: true, checked: true })
    }
    const release: UpdateReleaseInfo = {
      version: latestVersion,
      ...(typeof result.releaseName === 'string' && result.releaseName ? { releaseName: result.releaseName } : {}),
      ...(typeof result.notes === 'string' && result.notes ? { releaseNotes: result.notes } : {}),
      ...(typeof result.publishedAt === 'string' && result.publishedAt ? { releaseDate: result.publishedAt } : {}),
    }
    const assetUrl = typeof result.assetUrl === 'string' ? result.assetUrl : ''
    const assetName = typeof result.assetName === 'string' && result.assetName ? result.assetName : 'pagekin-update.apk'
    if (!assetUrl) {
      const error = makeUpdateError('CHECK_FAILED', 'check', 'asset-missing', false, 'UPDATE_ASSET_MISSING')
      this.setState({
        ...this.state,
        status: 'error',
        availableVersion: release.version,
        updateAction: 'download',
        ...(release.releaseName ? { releaseName: release.releaseName } : {}),
        ...(release.releaseNotes ? { releaseNotes: release.releaseNotes } : {}),
        ...(release.releaseDate ? { releaseDate: release.releaseDate } : {}),
        error,
      })
      return this.responseBody({ success: false, checked: true, updateAvailable: true, error })
    }
    this.cachedCheck = {
      url: assetUrl,
      fileName: assetName,
      ...(typeof result.sha256 === 'string' && result.sha256 ? { sha256: result.sha256 } : {}),
      ...(typeof result.sha256Url === 'string' && result.sha256Url ? { sha256Url: result.sha256Url } : {}),
    }
    this.checkedAvailableVersion = release.version
    this.releaseUrl = typeof result.releaseUrl === 'string' && result.releaseUrl ? result.releaseUrl : null
    const preferences = this.readPreferences() ?? {}
    this.writePreferences({ ...preferences, availableUpdate: release })
    this.setState({
      ...this.state,
      status: 'available',
      availableVersion: release.version,
      updateAction: 'download',
      ...(release.releaseName ? { releaseName: release.releaseName } : {}),
      ...(release.releaseNotes ? { releaseNotes: release.releaseNotes } : {}),
      ...(release.releaseDate ? { releaseDate: release.releaseDate } : {}),
      ...this.reminderStateFor(release.version),
      downloadProgress: undefined,
      error: undefined,
    })
    return this.responseBody({ success: true, checked: true, updateAvailable: true })
  }

  async download(): Promise<UpdateActionResponse> {
    await this.ensureInitialized()
    if (
      this.state.status === 'disabled'
      || this.state.updateAction !== 'download'
      || !this.state.availableVersion
    ) {
      return this.actionResponse(false, makeUpdateError('DOWNLOAD_NOT_READY', 'download', 'not-ready', true, 'DOWNLOAD_NOT_READY'))
    }
    if (this.downloadedVersion === this.state.availableVersion) return this.actionResponse(true)
    if (this.state.status !== 'available') {
      return this.actionResponse(false, makeUpdateError('DOWNLOAD_NOT_READY', 'download', 'not-ready', true, 'DOWNLOAD_NOT_READY'))
    }
    const displayedVersion = this.state.availableVersion
    if (this.checkedAvailableVersion !== displayedVersion || !this.cachedCheck) {
      this.setState({ ...this.state, status: 'checking', error: undefined })
      const checked = await this.performCheck()
      const checkedError = (checked as unknown as { failure?: unknown }).failure ? this.state.error : undefined
      if (!checked.success || this.checkedAvailableVersion !== displayedVersion) {
        return this.actionResponse(false, checkedError
          ?? makeUpdateError('DOWNLOAD_NOT_READY', 'download', 'not-ready', true, 'DOWNLOAD_NOT_READY'))
      }
    }
    if (this.state.status !== 'available' || !this.state.availableVersion || !this.cachedCheck) {
      return this.actionResponse(false, makeUpdateError('DOWNLOAD_NOT_READY', 'download', 'not-ready', true, 'DOWNLOAD_NOT_READY'))
    }
    const version = this.state.availableVersion
    this.setState({ ...this.state, status: 'downloading', downloadProgress: undefined, error: undefined })
    let response: NativeUpdateResponse
    try {
      response = await this.options.requestNative('download', { ...this.cachedCheck }, 10 * 60 * 1000)
    } catch (error) {
      response = { ok: false, error: { code: 'DOWNLOAD_FAILED', message: error instanceof Error ? error.message : String(error) } }
    }
    const result = response.ok ? record(response.result) : null
    const successFlags = result
      ? (result.installing === true || result.needsInstallPermission === true || result.sha256Verified === true || result.storeManaged === true || result.installed === true)
      : false
    const nativeFailed = !response.ok || !result || typeof result.error === 'string' || (typeof result.code === 'string' && !successFlags)
    if (nativeFailed) {
      const nativeError = !response.ok
        ? response.error
        : { code: typeof result?.code === 'string' ? result.code : 'DOWNLOAD_FAILED', message: typeof result?.error === 'string' ? result.error : undefined }
      const failure = classifyFailure('download', nativeError)
      this.setState({ ...this.state, status: 'available', error: undefined })
      return this.actionResponse(false, failure)
    }
    this.downloadedVersion = version
    this.setState({ ...this.state, status: 'downloaded', error: undefined })
    return this.actionResponse(true)
  }

  async openRelease(): Promise<UpdateActionResponse> {
    await this.ensureInitialized()
    if (this.state.status === 'disabled' || !this.state.availableVersion || !this.releaseUrl) {
      return this.actionResponse(false, makeUpdateError('OPEN_RELEASE_FAILED', 'navigation', 'not-ready', false, 'OPEN_RELEASE_FAILED'))
    }
    let response: NativeUpdateResponse
    try {
      response = await this.options.requestNative('open-release', { url: this.releaseUrl }, 8000)
    } catch {
      response = { ok: false, error: { code: 'OPEN_RELEASE_FAILED' } }
    }
    if (!response.ok) {
      return this.actionResponse(false, makeUpdateError('OPEN_RELEASE_FAILED', 'navigation', 'open-release-failed', true, 'OPEN_RELEASE_FAILED'))
    }
    return this.actionResponse(true)
  }

  async deferReminder(days: unknown): Promise<UpdateActionResponse> {
    await this.ensureInitialized()
    if (this.state.status === 'disabled') {
      return this.actionResponse(false, makeUpdateError('UPDATES_DISABLED', 'configuration', 'not-installed', false, 'UPDATES_DISABLED'))
    }
    const delay = typeof days === 'number' ? days : Number.NaN
    if (delay !== 7 && delay !== 30) {
      return this.actionResponse(false, makeUpdateError('INVALID_REMINDER_DELAY', 'reminder', 'invalid-reminder-delay', false, 'INVALID_REMINDER_DELAY'))
    }
    if (!this.state.availableVersion) {
      return this.actionResponse(false, makeUpdateError('REMINDER_NOT_AVAILABLE', 'reminder', 'reminder-unavailable', false, 'REMINDER_NOT_AVAILABLE'))
    }
    const until = new Date(this.now().getTime() + delay * 24 * 60 * 60 * 1000).toISOString()
    const reminder: UpdateReminder = { version: this.state.availableVersion, until }
    const preferences = this.readPreferences() ?? {}
    if (!this.writePreferences({ ...preferences, reminder })) {
      return this.actionResponse(false, makeUpdateError('REMINDER_SAVE_FAILED', 'reminder', 'reminder-save-failed', true, 'REMINDER_SAVE_FAILED'))
    }
    this.reminder = reminder
    this.setState({ ...this.state, reminderUntil: until, isReminderDeferred: true })
    return this.actionResponse(true)
  }

  async requestInstall(): Promise<UpdateActionResponse> {
    await this.ensureInitialized()
    if (this.state.status === 'disabled') {
      return this.actionResponse(false, makeUpdateError('UPDATES_DISABLED', 'configuration', 'not-installed', false, 'UPDATES_DISABLED'))
    }
    if (!this.downloadedVersion || this.state.availableVersion !== this.downloadedVersion) {
      return this.actionResponse(false, makeUpdateError('INSTALL_NOT_READY', 'install', 'not-ready', true, 'INSTALL_NOT_READY'))
    }
    let response: NativeUpdateResponse
    try {
      response = await this.options.requestNative('install', {}, 10 * 60 * 1000)
    } catch (error) {
      response = { ok: false, error: { code: 'INSTALL_FAILED', message: error instanceof Error ? error.message : String(error) } }
    }
    const result = response.ok ? record(response.result) : null
    if (!response.ok || !result || typeof result.error === 'string' || (typeof result.code === 'string' && result.installing !== true && result.needsInstallPermission !== true)) {
      return this.actionResponse(false, makeUpdateError('INSTALL_FAILED', 'install', 'install-failed', true, 'INSTALL_FAILED'))
    }
    return this.actionResponse(true)
  }
}

export function createAndroidUpdateAdapter(options: AndroidUpdateAdapterOptions): AndroidUpdateAdapter {
  return new AndroidUpdateAdapter(options)
}

export const updateAdapterInternals = { classifyFailure, makeUpdateError }
