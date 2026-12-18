// Binding layer: real upstream `CloudProjectBindingStore` + controller-equivalent confirm-binding / view flows.
//
// Persistence format (upstream `electron/services/cloud-project-binding-store.ts`, version 1, file
// `<dataDir>/cloud-backup-bindings.json`):
//   { "version": 1, "bindings": [
//       { "localProjectId": "<uuid>", "cloudBookId": "cloud-book-a", "localEndpointAccountId": "<id>",
//         "lastSelectedParentGenerationIds": ["<generationId>"], "mode": "writable" | "origin-readonly" | "unconfigured",
//         "revision": 3 } ] }
// `revision` is a monotonic compare-and-swap token for writable bindings; restored copies are saved as
// `origin-readonly` and can never be used as backup upload sources unless explicitly rebound.

import {
  CloudProjectBindingStore,
  CLOUD_BACKUP_BINDINGS_FILE,
  type CloudProjectBinding,
  type SaveCloudProjectBindingInput,
  type SaveWritableCloudProjectBindingInput,
} from '../../../../electron/services/cloud-project-binding-store'
import type { CloudCredentialMetadata } from '../../../../electron/services/cloud-credential-store'
import { fail } from './errors'
import { requireHost } from './host'
import { resolveStoredAccount } from './credentials'

export { CloudProjectBindingStore, CLOUD_BACKUP_BINDINGS_FILE }
export type { CloudProjectBinding, SaveCloudProjectBindingInput, SaveWritableCloudProjectBindingInput }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

function requireProjectId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) fail('CLOUD_BACKUP_INPUT_INVALID')
  return value
}

export function mapBindingError(error: unknown): never {
  const message = error instanceof Error ? error.message : ''
  if (message === 'CLOUD_BINDING_INPUT_INVALID') fail('CLOUD_BACKUP_BOOK_ID_INVALID')
  if (message === 'CLOUD_BINDING_REVISION_CONFLICT') fail('CLOUD_BACKUP_BINDING_CONFLICT')
  throw error
}

export interface BackupView {
  state: 'configured' | 'unconfigured'
  binding: CloudProjectBinding | null
  account: CloudCredentialMetadata | null
}

/** Controller-equivalent `cloud-backup:view` (without the project-session check, done by the channel layer). */
export function getBackupView(localProjectId: string): BackupView {
  const host = requireHost()
  const id = requireProjectId(localProjectId)
  let binding: CloudProjectBinding | null
  try {
    binding = host.bindingStore.get(id)
  } catch (error) {
    throw mapBindingError(error)
  }
  const resolved = binding ? host.credentialStore.resolveSecret(binding.localEndpointAccountId) : null
  const metadata = binding
    ? resolved?.metadata.accountId === binding.localEndpointAccountId
      ? resolved.metadata
      : host.credentialStore.list().find(candidate => candidate.accountId === binding.localEndpointAccountId) ?? null
    : null
  const configured = Boolean(binding && binding.mode !== 'unconfigured'
    && resolved?.metadata.accountId === binding.localEndpointAccountId && resolved.secret)
  return { state: configured ? 'configured' : 'unconfigured', binding, account: metadata }
}

export function getBinding(localProjectId: string): CloudProjectBinding | null {
  const host = requireHost()
  const id = requireProjectId(localProjectId)
  try {
    return host.bindingStore.get(id)
  } catch (error) {
    throw mapBindingError(error)
  }
}

export function listBindings(): CloudProjectBinding[] {
  const host = requireHost()
  try {
    return host.bindingStore.list()
  } catch (error) {
    throw mapBindingError(error)
  }
}

export function removeDeletedProjectBinding(localProjectId: string): boolean {
  const host = requireHost()
  const id = requireProjectId(localProjectId)
  try {
    return host.bindingStore.removeDeletedProject(id)
  } catch (error) {
    throw mapBindingError(error)
  }
}

export function markAccountUnconfigured(accountId: string): number {
  const host = requireHost()
  if (typeof accountId !== 'string' || !accountId) fail('CLOUD_BACKUP_INPUT_INVALID')
  try {
    return host.bindingStore.markAccountUnconfigured(accountId)
  } catch {
    fail('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED')
  }
}

export interface ConfirmBindingInput {
  localProjectId: string
  localEndpointAccountId: string
  cloudBookId?: string
  lastSelectedParentGenerationIds: unknown
  expectedRevision: unknown
}

export interface ConfirmBindingResult {
  binding: CloudProjectBinding
  staleCredentialRetained?: true
}

/**
 * Controller-equivalent `cloud-backup:confirm-binding`:
 *   1. require that `localEndpointAccountId` resolves to an available credential (else CREDENTIAL_UNAVAILABLE);
 *   2. validate parents / expectedRevision / cloudBookId (omitted cloudBookId gets a generated UUID);
 *   3. save the writable binding with revision CAS (revision conflict -> CLOUD_BACKUP_BINDING_CONFLICT;
 *      invalid book id / inputs -> CLOUD_BACKUP_BOOK_ID_INVALID);
 *   4. after a successful account rotation, clear the previous account credential only when no remaining binding
 *      references it (failure keeps it and reports `staleCredentialRetained: true`).
 */
export function confirmBinding(input: ConfirmBindingInput): ConfirmBindingResult {
  const host = requireHost()
  if (!input || typeof input !== 'object') fail('CLOUD_BACKUP_INPUT_INVALID')
  const localProjectId = requireProjectId(input.localProjectId)
  const accountId = input.localEndpointAccountId
  if (typeof accountId !== 'string' || !accountId) fail('CLOUD_BACKUP_INPUT_INVALID')
  resolveStoredAccount(host, accountId)
  if (!Array.isArray(input.lastSelectedParentGenerationIds)) fail('CLOUD_BACKUP_INPUT_INVALID')
  const parents = input.lastSelectedParentGenerationIds.map(item => {
    if (typeof item !== 'string' || !item) fail('CLOUD_BACKUP_INPUT_INVALID')
    return item
  })
  const expectedRevision = input.expectedRevision === null
    ? null
    : typeof input.expectedRevision === 'number' ? input.expectedRevision : fail('CLOUD_BACKUP_INPUT_INVALID')
  let cloudBookId: string
  if (input.cloudBookId === undefined) {
    cloudBookId = host.idFactory()
  } else if (typeof input.cloudBookId === 'string' && input.cloudBookId) {
    cloudBookId = input.cloudBookId
  } else {
    fail('CLOUD_BACKUP_INPUT_INVALID')
  }

  let previousAccountId: string | undefined
  try {
    previousAccountId = host.bindingStore.get(localProjectId)?.localEndpointAccountId
  } catch (error) {
    throw mapBindingError(error)
  }
  let binding: CloudProjectBinding
  try {
    binding = host.bindingStore.saveWritable({
      localProjectId,
      cloudBookId,
      localEndpointAccountId: accountId,
      lastSelectedParentGenerationIds: parents,
      expectedRevision,
    })
  } catch (error) {
    throw mapBindingError(error)
  }

  let staleCredentialRetained = false
  if (previousAccountId && previousAccountId !== accountId) {
    try {
      if (!host.bindingStore.list().some(candidate => candidate.localEndpointAccountId === previousAccountId)) {
        host.credentialStore.clear(previousAccountId)
      }
    } catch {
      staleCredentialRetained = true
    }
  }
  return { binding, ...(staleCredentialRetained ? { staleCredentialRetained: true as const } : {}) }
}
