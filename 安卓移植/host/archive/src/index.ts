// @pagekin/host-archive — independent Android host package for Pagekin portable project archive export /
// inspection / restore-as-new-copy. See README.md for API, format notes and limitations.
//
// High-level wrapper API (this package):
export {
  exportProjectArchive,
  exportProjectArchiveInteractive,
  resolveExportArchiveTarget,
  readCanonicalProjectName,
  type ExportProjectArchiveOptions,
  type ExportProjectArchiveResult,
  type ExportProjectArchiveInteractiveOptions,
  type ExportProjectArchiveInteractiveResult,
} from './export'
export {
  restoreProjectArchive,
  restoreProjectArchiveInteractive,
  type RestoreProjectArchiveOptions,
  type RestoreProjectArchiveResult,
  type RestoreProjectArchiveInteractiveOptions,
  type RestoreProjectArchiveInteractiveResult,
  type RestoreProgressEvent,
  type RestoreProgressPhase,
} from './restore'
export {
  inspectArchive,
  verifyArchive,
  readArchiveProjectName,
  type InspectArchiveOptions,
  type InspectedArchiveEntry,
  type ArchiveKnowledgeInspection,
  type ArchiveInspection,
} from './inspect'
export {
  parsePortableKnowledgeSnapshot,
  serializePortableKnowledgeSnapshot,
  parseHostPortableKnowledgeVectors,
  serializeHostPortableKnowledgeVectors,
  type PortableKnowledgeSnapshot,
  type HostPortableKnowledgeVectors,
  type ExpectedEmbeddingSpace,
} from '@pagekin/host-knowledge'
export {
  PORTABLE_KNOWLEDGE_VECTORS_PATH,
  KNOWLEDGE_DATABASE_FILE,
  type RestoredKnowledgeOutcome,
} from './knowledge-adapter'
export {
  configureArchiveHost,
  ensureArchiveHost,
  getArchiveHostState,
  setArchiveDialogHooks,
  getArchiveDialogHooks,
  notifyArchiveHost,
  pickArchiveSavePath,
  pickArchiveOpenPath,
  pickArchiveDirectory,
  type ArchiveDialogHooks,
  type ArchiveHostOptions,
  type ArchiveHostState,
  type ArchiveHostNotification,
  type ArchiveSavePathRequest,
  type ArchiveOpenPathRequest,
  type ArchiveDirectoryRequest,
} from './host'
export {
  ArchiveUsageError,
  ArchiveOperationAbortedError,
  describeArchiveError,
  archiveErrorCode,
  type ArchiveErrorInfo,
} from './errors'
export {
  ARCHIVE_EXTENSION,
  sanitizeFileStem,
  formatArchiveTimestamp,
  suggestArchiveFileName,
  findAvailableRestoreTarget,
} from './names'

// Upstream real core (read-only reuse, bundled by scripts/build.mjs):
export {
  writePortableProjectArchive,
  extractPortableProjectArchive,
  PortableProjectArchiveError,
  type PortableProjectArchiveErrorCode,
  type PortableArchiveSource,
  type PortableArchiveReceipt,
  type WritePortableProjectArchiveInput,
  type ExtractPortableProjectArchiveInput,
  type ExtractPortableProjectArchiveResult,
} from '../../../../electron/services/portable-project-archive'
export {
  DEFAULT_PORTABLE_ARCHIVE_LIMITS,
  PORTABLE_PROJECT_FORMAT_VERSION,
  PORTABLE_SOURCE_SCHEMA_VERSION,
  PORTABLE_READABLE_SOURCE_SCHEMA_VERSIONS,
  PORTABLE_ENTRY_DISPOSITIONS,
  PORTABLE_OMISSION_REASONS,
  assertManuscriptFileName,
  portablePathKey,
  parsePortableProjectManifest,
  getPortableFieldPolicy,
  listPortableFieldPolicyKeys,
  assertPortableSourceSchema,
  assertPortableExportSource,
  type PortableArchiveLimits,
  type PortableSourceSchemaVersion,
  type PortableEntryDisposition,
  type PortableOmissionReason,
  type PortableProjectManifest,
  type PortableProjectManifestEntry,
  type PortableFieldDisposition,
  type PortableFieldPolicy,
} from '../../../../electron/services/portable-project-format'
export {
  exportPortableProject,
  assertPortableExportPaths,
  sanitizePortableDatabase,
  ProjectArchiveServiceError,
  PORTABLE_CLEARED_TABLES,
  portableRedactionFor,
  type ProjectArchiveServiceErrorCode,
  type ExportPortableProjectInput,
  type ExportPortableProjectReceipt,
  type PortableAssetProvider,
  type PortableAssetSnapshot,
  type PortableProvidedFile,
  type PortableSourceDigest,
  type PortableRedaction,
} from '../../../../electron/services/project-archive-service'
export {
  restorePortableProject,
  ProjectRestoreServiceError,
  type ProjectRestoreServiceErrorCode,
  type RestorePortableProjectInput,
  type RestorePortableProjectReceipt,
} from '../../../../electron/services/project-restore-service'
export {
  createPortableProjectAssetProvider,
  PORTABLE_KNOWLEDGE_SOURCE_PATH,
} from '../../../../electron/services/portable-project-assets'
export {
  PORTABLE_TRANSFER_AUTHORITY_PATH,
  parsePortableTransferAuthority,
  serializePortableTransferAuthority,
  mapPortableTransferAuthority,
  verifyPortableTransferAuthority,
  verifyPortableTransferAuthorityHistory,
  type PortableTransferAuthority,
} from '../../../../electron/services/portable-transfer-authority'
export {
  readPortableRuntimeFreeze,
  parsePortableRuntimeFreeze,
  PortableRuntimeFreezeError,
  PORTABLE_RUNTIME_HISTORY_MAX_BYTES,
  type PortableRuntimeFreezeGuard,
  type PortableRuntimeFreezeTable,
} from '../../../../electron/services/portable-runtime-freeze'
export {
  CANONICAL_PROJECT_DIRECTORY,
  CANONICAL_PROJECT_DATABASE,
  parseCanonicalProjectManifest,
  createCanonicalProjectManifest,
  type CanonicalProjectManifest,
} from '../../../../src/shared/project-format'
