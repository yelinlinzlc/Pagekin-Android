// Credential layer: real upstream `CloudCredentialStore` + controller-equivalent connect/clear flows.
//
// Persistence format (upstream `electron/services/cloud-credential-store.ts`, version 1, file
// `<dataDir>/cloud-backup-credentials.json`):
//   { "version": 1, "accounts": [
//       { "accountId": "<uuid>", "endpoint": "https://host/path/", "username": "author",
//         "encryptedSecretBase64": "<base64(keystore.encrypt(secret))>" } ] }
// Only the secret is encrypted (via the injected synchronous keystore hook); no plaintext secret ever hits disk or
// logs. When the keystore is unavailable (or encryption throws), the upstream store degrades to session-only
// (metadata.persistence = 'session-only' + warning CLOUD_CREDENTIAL_SESSION_ONLY) and writes nothing.

import {
  CloudCredentialStore,
  CLOUD_CREDENTIAL_SESSION_ONLY_WARNING,
  normalizeWebDavEndpoint,
  type CloudCredentialMetadata,
  type CloudCredentialSaveInput,
  type CloudCredentialSaveResult,
  type ResolvedCloudCredential,
} from '../../../../electron/services/cloud-credential-store'
import { WebDavBackupService, type WebDavAccount } from '../../../../electron/services/webdav-backup-service'
import { asHostError, fail, webDavInputRejected } from './errors'
import { requireHost, type HostRuntimeState } from './host'
import type { BackupCredentialConfig } from './types'

export { CLOUD_CREDENTIAL_SESSION_ONLY_WARNING }
export type { CloudCredentialMetadata, CloudCredentialSaveInput, CloudCredentialSaveResult, ResolvedCloudCredential }

function containsControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0)
    if (codePoint !== undefined && (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f))) return true
  }
  return false
}

export interface ResolvedRemoteAccount {
  account: WebDavAccount
  /** Present when the account came from (or was attributed to) the persisted credential store. */
  accountId: string | null
}

/**
 * Resolves a credential reference:
 *   - `{ endpoint, username, secret }` → used directly for this call only (never persisted);
 *   - `{ accountId }` → resolved through the upstream `CloudCredentialStore` (decrypts the secret via keystore).
 */
export function resolveRemoteAccount(host: HostRuntimeState, input: BackupCredentialConfig | undefined): ResolvedRemoteAccount {
  if (!input || typeof input !== 'object') fail('CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE')
  const rawRequested = input.endpoint !== undefined || input.username !== undefined || input.secret !== undefined
  if (rawRequested) {
    const { endpoint, username, secret } = input
    if (typeof endpoint !== 'string' || !endpoint.trim() || typeof username !== 'string' || !username
      || typeof secret !== 'string' || !secret
      || containsControlCharacter(username) || containsControlCharacter(secret)) {
      fail('CLOUD_BACKUP_CREDENTIAL_INVALID')
    }
    let normalized: string
    try {
      normalized = normalizeWebDavEndpoint(endpoint)
    } catch {
      fail('CLOUD_BACKUP_ENDPOINT_INVALID')
    }
    return {
      account: { endpoint: normalized, username, secret },
      accountId: typeof input.accountId === 'string' && input.accountId ? input.accountId : null,
    }
  }
  if (typeof input.accountId === 'string' && input.accountId) {
    return resolveStoredAccount(host, input.accountId)
  }
  return fail('CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE')
}

export function resolveStoredAccount(host: HostRuntimeState, accountId: string): ResolvedRemoteAccount {
  const resolved = host.credentialStore.resolveSecret(accountId)
  if (!resolved?.secret || resolved.metadata.accountId !== accountId
    || !resolved.metadata.endpoint || !resolved.metadata.username) {
    fail('CLOUD_BACKUP_CREDENTIAL_UNAVAILABLE')
  }
  return {
    account: { endpoint: resolved.metadata.endpoint, username: resolved.metadata.username, secret: resolved.secret },
    accountId,
  }
}

function requireNonEmptyString(value: unknown): string {
  if (typeof value !== 'string' || !value) fail('CLOUD_BACKUP_INPUT_INVALID')
  return value
}

export interface ConnectInput {
  accountId?: string
  endpoint: string
  username: string
  secret: string
}

export interface ConnectResult {
  state: 'connected'
  account: CloudCredentialMetadata
  warning?: typeof CLOUD_CREDENTIAL_SESSION_ONLY_WARNING
}

/**
 * Controller-equivalent `cloud-backup:connect`: validates the endpoint, checks the connection against the server
 * (PROPFIND Depth:0) BEFORE saving, then persists the credential through the keystore-backed store. Never returns
 * the secret. A failed connection check never persists anything.
 */
export async function connect(input: ConnectInput): Promise<ConnectResult> {
  const host = requireHost()
  if (!input || typeof input !== 'object') fail('CLOUD_BACKUP_INPUT_INVALID')
  const endpoint = requireNonEmptyString(input.endpoint)
  const username = requireNonEmptyString(input.username)
  const secret = requireNonEmptyString(input.secret)
  const accountId = typeof input.accountId === 'string' ? input.accountId : undefined
  try {
    normalizeWebDavEndpoint(endpoint)
  } catch {
    fail('CLOUD_BACKUP_ENDPOINT_INVALID')
  }
  try {
    await host.baseService.checkConnection({ endpoint, username, secret })
  } catch (error) {
    if (webDavInputRejected(error)) fail('CLOUD_BACKUP_CREDENTIAL_INVALID')
    throw asHostError(error)
  }
  let saved: CloudCredentialSaveResult
  try {
    saved = host.credentialStore.save({ accountId, endpoint, username, secret })
  } catch {
    fail('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED')
  }
  return {
    state: 'connected',
    account: saved.metadata,
    ...(saved.warning ? { warning: saved.warning } : {}),
  }
}

/**
 * Low-level connection test: PROPFIND Depth:0 on the configured root with Basic auth.
 * Throws upstream `WebDavBackupError` codes: WEBDAV_AUTH (401/403), WEBDAV_NOT_FOUND (404), WEBDAV_NETWORK
 * (unreachable/timeout/5xx/other), WEBDAV_INPUT_INVALID (malformed endpoint/credentials).
 * Works even before `configureWebdavHost()` (uses host service/options when configured).
 */
export async function testConnection(
  config: { endpoint: string; username: string; secret: string },
  options: { signal?: AbortSignal; service?: WebDavBackupService } = {},
): Promise<{ connected: true }> {
  const service = options.service ?? (hostOrNull()?.baseService ?? new WebDavBackupService())
  return service.checkConnection(config as WebDavAccount, options.signal)
}

function hostOrNull(): HostRuntimeState | null {
  try { return requireHost() } catch { return null }
}

/** Saves a credential via the real upstream store (keystore-encrypted at rest; session-only fallback). */
export function saveCredential(input: CloudCredentialSaveInput): CloudCredentialSaveResult {
  return requireHost().credentialStore.save(input)
}

/** Lists persisted + session credential metadata (never secrets, never ciphertext). */
export function listCredentials(): CloudCredentialMetadata[] {
  return requireHost().credentialStore.list()
}

/** Resolves metadata + decrypted secret (or `secret: null` + warning when decryption fails / session-only). */
export function resolveCredential(accountId: string): ResolvedCloudCredential | null {
  if (typeof accountId !== 'string' || !accountId) return fail('CLOUD_BACKUP_INPUT_INVALID')
  return requireHost().credentialStore.resolveSecret(accountId)
}

/**
 * Controller-equivalent `cloud-backup:clear-credential`: marks every binding using the account `unconfigured`
 * FIRST (so a binding-store failure leaves the credential intact), then removes the credential from disk and
 * memory.
 */
export function clearCredential(accountId: string): { state: 'unconfigured'; cleared: boolean; affectedBindings: number } {
  const host = requireHost()
  if (typeof accountId !== 'string' || !accountId) fail('CLOUD_BACKUP_INPUT_INVALID')
  let affectedBindings: number
  try {
    affectedBindings = host.bindingStore.markAccountUnconfigured(accountId)
  } catch {
    fail('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED')
  }
  let cleared: boolean
  try {
    cleared = host.credentialStore.clear(accountId)
  } catch {
    fail('CLOUD_BACKUP_LOCAL_STATE_NOT_SAVED')
  }
  return { state: 'unconfigured', cleared, affectedBindings }
}

export { CloudCredentialStore, normalizeWebDavEndpoint }
