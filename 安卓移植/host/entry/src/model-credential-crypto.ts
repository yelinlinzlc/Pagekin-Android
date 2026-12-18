// P2-14 (P4-11 M-06): at-rest encryption for model API keys in `models.json`.
//
// On-disk format (only the `apiKey` field is transformed):
//   "apiKey": "enc:v1:" + base64( keystore.encrypt(plaintext) )
// where `keystore.encrypt` is the host AES-256-GCM keystore (`pkks1:` || 12B IV || 16B tag || ciphertext),
// the exact same mechanism as `cloud-backup-credentials.json` (host/webdav) and safeStorage host hooks.
//
// - Reads transparently decrypt `enc:v1:` values for upstream controllers (llm-controller / kb-controller /
//   generation runtime / discovery all keep receiving plaintext keys in memory). Legacy plaintext values are
//   returned unchanged so old `models.json` files keep working; startup rewrites them lazily.
// - Writes encrypt every non-empty plaintext `apiKey`. When the keystore is unavailable (P2-12 T1 fail-closed)
//   a write containing a non-empty key throws `KEYSTORE_UNAVAILABLE`; plaintext is never written to disk.
// - Tampered ciphertext / wrong master key / unavailable keystore: fail-soft on read (`apiKey` becomes `''`,
//   diagnostic recorded, ciphertext is never returned or used as a plaintext key).
import type { HostKeystoreHooks } from './keystore'

export const MODEL_CREDENTIAL_CIPHER_PREFIX = 'enc:v1:'
export const MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE = 'KEYSTORE_UNAVAILABLE'
export const MODEL_CREDENTIAL_ENCRYPT_FAILED = 'MODEL_CREDENTIAL_ENCRYPT_FAILED'
export const MODEL_CREDENTIAL_DECRYPT_FAILED = 'MODEL_CREDENTIAL_DECRYPT_FAILED'

export type ModelCredentialDiagnosticKind =
  | 'encrypted'
  | 'migrated'
  | 'legacy_deferred'
  | 'decrypt_failed'
  | 'write_blocked'

export interface ModelCredentialDiagnostic {
  kind: ModelCredentialDiagnosticKind
  count?: number
  modelId?: string | null
  detail?: string
}

type DiagnosticSink = (event: ModelCredentialDiagnostic) => void

interface ActiveCryptoState {
  keystore: HostKeystoreHooks | null
  onDiagnostic?: DiagnosticSink
}

let active: ActiveCryptoState = { keystore: null }

/** Configures the process-wide model credential keystore (one active host runtime per process). */
export function configureModelCredentialCrypto(config: { keystore: HostKeystoreHooks | null; onDiagnostic?: DiagnosticSink }): void {
  active = { keystore: config.keystore ?? null, onDiagnostic: config.onDiagnostic }
}

/** Clears module state (runtime close) so no key/keystore reference lingers after shutdown. */
export function resetModelCredentialCrypto(): void {
  active = { keystore: null }
}

export function recordModelCredentialDiagnostic(event: ModelCredentialDiagnostic): void {
  try { active.onDiagnostic?.(event) } catch { /* diagnostics must never break credential handling */ }
}

function hasUsableKeystore(keystore: HostKeystoreHooks | null): keystore is HostKeystoreHooks {
  return !!keystore && typeof keystore.encrypt === 'function' && typeof keystore.decrypt === 'function'
}

export function modelCredentialKeystoreAvailable(): boolean {
  return hasUsableKeystore(active.keystore)
}

export function isEncryptedModelCredential(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(MODEL_CREDENTIAL_CIPHER_PREFIX)
}

function codedError(code: string): Error & { code: string } {
  const error = new Error(code) as Error & { code: string }
  error.code = code
  return error
}

function normalizeKeystoreOutput(output: unknown): Buffer | null {
  if (Buffer.isBuffer(output)) return output
  if (output instanceof Uint8Array) return Buffer.from(output.buffer, output.byteOffset, output.byteLength)
  if (typeof output === 'string') return Buffer.from(output, 'base64')
  return null
}

/** Encrypts a plaintext API key into `enc:v1:<base64(keystore ciphertext)>`. Empty stays empty. */
export function encryptModelApiKey(plain: string): string {
  if (typeof plain !== 'string' || plain.length === 0) return typeof plain === 'string' ? plain : ''
  if (isEncryptedModelCredential(plain)) return plain
  const keystore = active.keystore
  if (!hasUsableKeystore(keystore)) throw codedError(MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE)
  let output: Buffer | null
  try {
    output = normalizeKeystoreOutput(keystore.encrypt(plain))
  } catch {
    throw codedError(MODEL_CREDENTIAL_ENCRYPT_FAILED)
  }
  if (!output || output.length === 0) throw codedError(MODEL_CREDENTIAL_ENCRYPT_FAILED)
  return MODEL_CREDENTIAL_CIPHER_PREFIX + output.toString('base64')
}

export type ModelApiKeyDecryptResult =
  | { ok: true; value: string; legacyPlaintext: boolean; encrypted: boolean }
  | { ok: false; value: ''; code: string }

/** Decrypts a stored API key. Plaintext values pass through (legacy); failures return `ok:false` + empty key. */
export function decryptModelApiKey(value: unknown): ModelApiKeyDecryptResult {
  if (value === undefined || value === null) return { ok: true, value: '', legacyPlaintext: false, encrypted: false }
  if (typeof value !== 'string') return { ok: true, value: '', legacyPlaintext: false, encrypted: false }
  if (!isEncryptedModelCredential(value)) {
    return { ok: true, value, legacyPlaintext: value.length > 0, encrypted: false }
  }
  const keystore = active.keystore
  if (!hasUsableKeystore(keystore)) return { ok: false, value: '', code: MODEL_CREDENTIAL_KEYSTORE_UNAVAILABLE }
  try {
    const encoded = value.slice(MODEL_CREDENTIAL_CIPHER_PREFIX.length)
    if (!encoded) return { ok: false, value: '', code: MODEL_CREDENTIAL_DECRYPT_FAILED }
    const ciphertext = Buffer.from(encoded, 'base64')
    if (ciphertext.length === 0) return { ok: false, value: '', code: MODEL_CREDENTIAL_DECRYPT_FAILED }
    const plain = keystore.decrypt(ciphertext)
    if (typeof plain !== 'string') return { ok: false, value: '', code: MODEL_CREDENTIAL_DECRYPT_FAILED }
    return { ok: true, value: plain, legacyPlaintext: false, encrypted: true }
  } catch {
    return { ok: false, value: '', code: MODEL_CREDENTIAL_DECRYPT_FAILED }
  }
}

export interface ModelsReadTransformResult {
  value: unknown
  changed: boolean
  encryptedCount: number
  legacyPlaintextCount: number
  decryptFailures: Array<{ modelId: string | null; code: string }>
}

/** Plaintext-array transform applied when `models.json` is read. Never mutates the input value. */
export function decryptModelsForRead(value: unknown): ModelsReadTransformResult {
  const result: ModelsReadTransformResult = {
    value,
    changed: false,
    encryptedCount: 0,
    legacyPlaintextCount: 0,
    decryptFailures: [],
  }
  if (!Array.isArray(value)) return result
  let changed = false
  const next = value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
    const model = entry as Record<string, unknown>
    const apiKey = model.apiKey
    if (typeof apiKey !== 'string' || apiKey.length === 0) return entry
    if (!isEncryptedModelCredential(apiKey)) {
      result.legacyPlaintextCount++
      return entry
    }
    const modelId = typeof model.id === 'string' ? model.id : null
    const decrypted = decryptModelApiKey(apiKey)
    if (!decrypted.ok) {
      result.decryptFailures.push({ modelId, code: decrypted.code })
      changed = true
      return { ...model, apiKey: '' }
    }
    result.encryptedCount++
    changed = true
    return { ...model, apiKey: decrypted.value }
  })
  if (changed) {
    result.changed = true
    result.value = next
  }
  return result
}

export interface ModelsWriteTransformResult {
  value: unknown
  encryptedCount: number
}

/** Encrypts every non-empty plaintext `apiKey` before `models.json` is written. Throws `KEYSTORE_UNAVAILABLE`. */
export function encryptModelsForWrite(value: unknown): ModelsWriteTransformResult {
  if (!Array.isArray(value)) return { value, encryptedCount: 0 }
  let encryptedCount = 0
  const next = value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
    const model = entry as Record<string, unknown>
    const apiKey = model.apiKey
    if (typeof apiKey !== 'string' || apiKey.length === 0) return entry
    if (isEncryptedModelCredential(apiKey)) return entry
    const sealed = encryptModelApiKey(apiKey)
    encryptedCount++
    return { ...model, apiKey: sealed }
  })
  return { value: next, encryptedCount }
}

/** True when the parsed `models.json` value still contains at least one non-empty plaintext API key. */
export function hasPlaintextModelCredential(value: unknown): boolean {
  if (!Array.isArray(value)) return false
  return value.some((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
    const apiKey = (entry as Record<string, unknown>).apiKey
    return typeof apiKey === 'string' && apiKey.length > 0 && !isEncryptedModelCredential(apiKey)
  })
}
