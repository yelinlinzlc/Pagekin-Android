// @pagekin/host-webdav — independent Android host package for Pagekin WebDAV cloud backup / restore (P2-9).
//
// Bundles the real upstream services read-only (electron/services/webdav-backup-service.ts,
// cloud-credential-store.ts, cloud-project-binding-store.ts + their pure-Node deps) together with the P2-8
// archive package (`host/archive/src/index.ts`) and `@pagekin/electron-shim` into one Node ESM file.
// See README.md for API, on-disk formats, upstream protocol summary, channel mapping and limitations.

// Host configuration
export {
  configureWebdavHost,
  getWebdavHostState,
  isWebdavHostConfigured,
  CLOUD_BACKUP_STAGING_DIRECTORY,
} from './host'

// Keystore glue
export {
  createAesGcmKeystore,
  safeStorageFromKeystore,
  safeStorageFromShim,
  AES_GCM_KEYSTORE_PREFIX,
  type HostKeystoreHooks,
} from './keystore'

// Credentials
export {
  connect,
  saveCredential,
  listCredentials,
  resolveCredential,
  clearCredential,
  normalizeWebDavEndpoint,
  CLOUD_CREDENTIAL_SESSION_ONLY_WARNING,
  type ConnectInput,
  type ConnectResult,
  type CloudCredentialMetadata,
  type CloudCredentialSaveInput,
  type CloudCredentialSaveResult,
  type ResolvedCloudCredential,
} from './credentials'

// Bindings
export {
  getBinding,
  listBindings,
  confirmBinding,
  getBackupView,
  removeDeletedProjectBinding,
  markAccountUnconfigured,
  CLOUD_BACKUP_BINDINGS_FILE,
  type BackupView,
  type ConfirmBindingInput,
  type ConfirmBindingResult,
  type CloudProjectBinding,
  type SaveCloudProjectBindingInput,
  type SaveWritableCloudProjectBindingInput,
} from './bindings'

// Backup / list / restore-copy / cancel
export {
  testConnection,
  backupProject,
  listBackups,
  restoreBackupAsCopy,
  cancelBackup,
  getActiveOperations,
} from './backup'

// Channel-ready facade for host/entry (`cloud-backup:*`, 8 channels)
export {
  createCloudBackupChannelHandlers,
  registerCloudBackupHostChannels,
  CLOUD_BACKUP_CHANNEL_NAMES,
  type CloudBackupChannelName,
  type CloudBackupChannelHandler,
  type CloudBackupChannelHandlers,
  type CloudBackupChannelHostOptions,
  type CloudBackupIpcRegistrar,
  type AssertedProjectSession,
} from './channels'

// Errors
export {
  CloudBackupHostError,
  cloudBackupFailure,
  mapCloudBackupError,
  describeCloudBackupError,
  cloudBackupErrorCode,
  webDavFailure,
  type HostErrorCode,
  type CloudBackupErrorInfo,
} from './errors'

// Archive adapter (bundled P2-8) + re-exported archive helpers used by backup/restore
export { bundledArchiveAdapter } from './archive-binding'
export {
  exportProjectArchive,
  restoreProjectArchive,
  inspectArchive,
  verifyArchive,
  ArchiveUsageError,
  ArchiveOperationAbortedError,
  ProjectArchiveServiceError,
  ProjectRestoreServiceError,
  PortableProjectArchiveError,
} from '../../archive/src/index'
export { SchemaMigrationError } from '../../../../electron/migrations/registry'
export type {
  ExportPortableProjectReceipt,
  RestorePortableProjectReceipt,
} from '../../archive/src/index'

// Public host types
export type {
  ArchiveAdapter,
  BackupConfigInput,
  BackupCredentialConfig,
  BackupProjectOptions,
  BackupProjectResult,
  ListBackupsInput,
  RestoreBackupAsCopyOptions,
  RestoreBackupAsCopyResult,
  WebdavHostOptions,
  WebdavHostState,
  WebdavProgressEvent,
  WebdavProgressListener,
  WebdavProgressPhase,
  CloudBackupErrorCode,
  CloudBackupGenerationView,
  CloudBackupProjectSessionContext,
  WebDavGeneration,
} from './types'

// Upstream real services / errors re-exported for embedding hosts and low-level use
export {
  WebDavBackupService,
  WebDavBackupError,
} from '../../../../electron/services/webdav-backup-service'
export type {
  WebDavAccount,
  WebDavBackupErrorCode,
  WebDavBackupServiceOptions,
  AppendWebDavGenerationInput,
  ListWebDavGenerationsInput,
  DownloadWebDavGenerationInput,
} from '../../../../electron/services/webdav-backup-service'
export { CloudCredentialStore, type SafeStorageLike } from '../../../../electron/services/cloud-credential-store'
export { CloudProjectBindingStore, type CloudProjectBindingMode } from '../../../../electron/services/cloud-project-binding-store'
export type {
  CloudBackupAccountView,
  CloudBackupBindingView,
  CloudBackupChannels,
  CloudBackupFailure,
  CloudBackupRestoreCopyRequest,
  CloudBackupRestoreReceiptView,
} from '../../../../src/shared/cloud-backup'

/** On-disk file names under `dataDir` (identical to upstream `getGlobalDataRoot()` layout). */
export const CLOUD_BACKUP_FILES = Object.freeze({
  credentials: 'cloud-backup-credentials.json',
  bindings: 'cloud-backup-bindings.json',
  staging: 'cloud-backup-staging',
} as const)
