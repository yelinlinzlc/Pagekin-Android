// Shared public types for @pagekin/host-webdav (P2-9).
// Cloud-backup wire types are re-used (type-only) from upstream `src/shared/cloud-backup.ts` so channel responses
// stay structurally identical to the desktop `cloud-backup-controller.ts`.

import type {
  CloudBackupErrorCode,
  CloudBackupGenerationView,
  CloudBackupProjectSessionContext,
} from '../../../../src/shared/cloud-backup'
import type { ExportPortableProjectReceipt, RestorePortableProjectReceipt } from '../../archive/src/index'
import type { WebDavGeneration } from '../../../../electron/services/webdav-backup-service'

export type { CloudBackupErrorCode, CloudBackupGenerationView, CloudBackupProjectSessionContext }
export type { WebDavGeneration }

/** Synchronous keystore hooks (Android Keystore IPC is async; the app fetches/caches a master key at boot). */
export interface HostKeystoreHooks {
  encrypt(plain: string): Buffer | Uint8Array | string
  decrypt(encrypted: Buffer): string
  /** Reported as safeStorage.getSelectedStorageBackend(); defaults to `host_keystore` / `android_keystore`. */
  backend?: string
  /** When false the credential store falls back to session-only (never writes plaintext). Default true. */
  available?: boolean
}

/** Adapter over P2-8 `@pagekin/host-archive` (bundled by default; injectable for tests or embedding hosts). */
export interface ArchiveAdapter {
  exportProjectArchive(options: {
    projectPath: string
    outFile?: string
    signal?: AbortSignal
    attemptParentPath?: string
    snapshotGeneration?: string
    now?: Date | string | (() => Date)
    onProgress?: (phase: string, round: number) => void
  }): Promise<{ archivePath: string; archiveByteSize: number; receipt: ExportPortableProjectReceipt; elapsedMs?: number }>
  restoreProjectArchive(options: {
    archivePath: string
    targetRoot?: string
    targetParentDir?: string
    suggestedName?: string
    newProjectId?: string
    signal?: AbortSignal
    now?: Date | string | (() => Date)
    onProgress?: (event: { phase: string; archivePath: string; targetRoot?: string }) => void
  }): Promise<{ archivePath: string; projectPath: string; receipt: RestorePortableProjectReceipt; elapsedMs?: number }>
}

export type WebdavProgressPhase =
  | 'staging'
  | 'export'
  | 'upload'
  | 'download'
  | 'restore'
  | 'binding'
  | 'cleanup'
  | 'done'

export interface WebdavProgressEvent {
  scope: 'backup' | 'restore'
  operationId: string
  phase: WebdavProgressPhase
  at: string
  /** backup export phase: snapshot | check | tidy | package */
  exportPhase?: string
  round?: number
  /** archive restore phase: start | extracted | installing | reserved | committed | done */
  restorePhase?: string
  generationId?: string
  bindingSaved?: boolean
  state?: string
  elapsedMs?: number
}

export type WebdavProgressListener = (event: WebdavProgressEvent) => void

export interface WebdavHostOptions {
  /** Root directory holding cloud-backup-credentials.json, cloud-backup-bindings.json and cloud-backup-staging/. */
  dataDir: string
  /** Injected synchronous keystore. Omit to consume electron-shim `safeStorage` host hooks; null detaches. */
  keystore?: HostKeystoreHooks | null
  platform?: string
  /** Overrides the bundled P2-8 archive adapter (testing / embedding). */
  archive?: ArchiveAdapter
  onProgress?: WebdavProgressListener | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  transferTimeoutMs?: number
  maxXmlBytes?: number
  maxJsonBytes?: number
  maxArchiveBytes?: number
  idFactory?: () => string
  now?: () => Date
}

export interface WebdavHostState {
  configured: boolean
  dataDir: string | null
  platform: string | null
  keystoreSource: 'injected' | 'electron-shim' | null
  keystoreBackend: string | null
  archiveSource: 'bundled' | 'injected' | null
  hasProgressHook: boolean
  activeOperationIds: string[]
}

/** Credential reference: stored account id, or raw endpoint/username/secret (used directly, never persisted). */
export interface BackupCredentialConfig {
  accountId?: string
  endpoint?: string
  username?: string
  secret?: string
}

export interface BackupConfigInput extends BackupCredentialConfig {
  cloudBookId?: string
  parentGenerationIds?: string[]
}

export interface BackupProjectOptions {
  projectPath: string
  /** Binding mode (controller-equivalent): advance this project's writable binding after a successful upload. */
  localProjectId?: string
  /** Direct mode: explicit account + cloud book (no binding read/write). Mutually exclusive with localProjectId. */
  config?: BackupConfigInput
  cloudBookId?: string
  parentGenerationIds?: string[]
  operationId?: string
  /** Must be explicitly true (upstream `cloud-backup:backup` requires disclosure confirmation). */
  disclosureConfirmed?: boolean
  signal?: AbortSignal
  onProgress?: WebdavProgressListener
  generationIdFactory?: () => string
  now?: () => Date
  /** Host revalidation callback (called before export and after export). May return the canonical project root. */
  assertProject?: () => void | { rootPath?: string } | Promise<void | { rootPath?: string }>
}

export interface BackupProjectResult {
  state: 'backup-complete' | 'binding-not-saved'
  mode: 'binding' | 'direct'
  operationId: string
  generation: WebDavGeneration
  backupPoint: string
  bindingSaved: boolean
  binding: import('../../../../electron/services/cloud-project-binding-store').CloudProjectBinding | null
  omittedReviewCycles?: ExportPortableProjectReceipt['omittedReviewCycles']
  archiveSha256: string
  archiveByteSize: number
  elapsedMs: number
}

export interface ListBackupsInput extends BackupCredentialConfig {
  config?: BackupCredentialConfig
  cloudBookId?: string
  signal?: AbortSignal
}

export interface RestoreBackupAsCopyOptions extends BackupCredentialConfig {
  config?: BackupCredentialConfig
  cloudBookId: string
  generationId: string
  /** Parent folder; an available `<suggestedName>[-N]` copy folder is chosen (never overwrites). */
  targetParentDir?: string
  /** Exact destination folder (must not exist / idempotent for the same archive). */
  targetRoot?: string
  suggestedName?: string
  newProjectId?: string
  operationId?: string
  signal?: AbortSignal
  onProgress?: WebdavProgressListener
  now?: Date | string | (() => Date)
  /** Default true: save an origin-readonly binding when the accountId resolves from the credential store. */
  saveBinding?: boolean
}

export interface RestoreBackupAsCopyResult {
  state: 'restore-complete' | 'binding-not-saved'
  operationId: string
  receipt: RestorePortableProjectReceipt
  bindingSaved: boolean
  binding: import('../../../../electron/services/cloud-project-binding-store').CloudProjectBinding | null
  generationId: string
  cloudBookId: string
  download: { archiveSha256: string; archiveByteSize: number; elapsedMs: number }
  elapsedMs: number
}

export type CloudBackupErrorCodeValue = CloudBackupErrorCode
