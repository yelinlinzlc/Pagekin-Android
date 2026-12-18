// Synchronous keystore glue for @pagekin/host-webdav.
//
// Credentials are persisted by the REAL upstream `CloudCredentialStore` (electron/services/cloud-credential-store.ts)
// as `cloud-backup-credentials.json` where only `encryptedSecretBase64` holds the secret — produced by a
// `SafeStorageLike`. This module adapts:
//   - injected synchronous host keystore hooks (`HostKeystoreHooks`, e.g. Android Keystore master key cached at
//     boot + AES-256-GCM, same ciphertext format as host/entry: `pkks1:` || 12B IV || 16B tag || ciphertext), and
//   - `@pagekin/electron-shim` `safeStorage` host hooks (`configureHost({ keystoreEncrypt, keystoreDecrypt })`),
//     explicitly refusing the shim's insecure development fallback (`insecure_fallback`, plain base64) so a
//     password is never written unencrypted even when NODE_ENV=test.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { safeStorage } from 'electron'
import type { SafeStorageLike } from '../../../../electron/services/cloud-credential-store'
import type { HostKeystoreHooks } from './types'

export type { HostKeystoreHooks }

/** Ciphertext prefix of the cached-master-key AES-256-GCM keystore (identical to host/entry/src/keystore.ts). */
export const AES_GCM_KEYSTORE_PREFIX = 'pkks1:'
const IV_BYTES = 12
const TAG_BYTES = 16
const HEADER_BYTES = Buffer.byteLength(AES_GCM_KEYSTORE_PREFIX, 'utf8') + IV_BYTES + TAG_BYTES

/**
 * AES-256-GCM keystore with a caller-provided cached 32-byte master key.
 * On Android the master key is fetched/created asynchronously from Android Keystore at boot (wrapped by a
 * non-exportable Keystore key), cached in memory, and passed here as a synchronous hook.
 * Format: `pkks1:` || 12B random IV || 16B auth tag || ciphertext.
 */
export function createAesGcmKeystore(key: Buffer, backend = 'host_keystore_cached_aes256gcm'): HostKeystoreHooks {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('PAGEKIN_KEYSTORE_KEY_MUST_BE_32_BYTES')
  return {
    backend,
    available: true,
    encrypt(plain: string): Buffer {
      if (typeof plain !== 'string') throw new TypeError('keystore.encrypt expects a string')
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      return Buffer.concat([Buffer.from(AES_GCM_KEYSTORE_PREFIX, 'utf8'), iv, tag, ciphertext])
    },
    decrypt(encrypted: Buffer): string {
      const buf = Buffer.isBuffer(encrypted) ? encrypted : Buffer.from(encrypted)
      if (buf.length < HEADER_BYTES || buf.subarray(0, AES_GCM_KEYSTORE_PREFIX.length).toString('utf8') !== AES_GCM_KEYSTORE_PREFIX) {
        throw new Error('PAGEKIN_KEYSTORE_CIPHERTEXT_INVALID')
      }
      const iv = buf.subarray(AES_GCM_KEYSTORE_PREFIX.length, AES_GCM_KEYSTORE_PREFIX.length + IV_BYTES)
      const tag = buf.subarray(AES_GCM_KEYSTORE_PREFIX.length + IV_BYTES, HEADER_BYTES)
      const ciphertext = buf.subarray(HEADER_BYTES)
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    },
  }
}

function normalizeEncryptedOutput(output: unknown): Buffer {
  if (Buffer.isBuffer(output)) return Buffer.from(output)
  if (output instanceof Uint8Array) return Buffer.from(output.buffer, output.byteOffset, output.byteLength)
  if (typeof output === 'string') return Buffer.from(output, 'base64')
  throw new TypeError('keystore.encrypt must return Buffer, Uint8Array or base64 string')
}

/** Adapts injected synchronous keystore hooks into the upstream `SafeStorageLike` shape. */
export function safeStorageFromKeystore(hooks: HostKeystoreHooks, defaultBackend = 'host_keystore'): SafeStorageLike {
  const available = (): boolean => hooks.available !== false
    && typeof hooks.encrypt === 'function' && typeof hooks.decrypt === 'function'
  const backend = (): string => hooks.backend ?? defaultBackend
  const adapter: SafeStorageLike = {
    isEncryptionAvailable: available,
    encryptString(plainText: string): Buffer {
      if (!available()) throw new Error('HOST_KEYSTORE_UNAVAILABLE')
      return normalizeEncryptedOutput(hooks.encrypt(plainText))
    },
    decryptString(encrypted: Buffer): string {
      if (!available()) throw new Error('HOST_KEYSTORE_UNAVAILABLE')
      const input = Buffer.isBuffer(encrypted) ? encrypted : Buffer.from(encrypted)
      return hooks.decrypt(input)
    },
    getSelectedStorageBackend: backend,
  }
  return adapter
}

const INSECURE_SHIM_BACKENDS = new Set(['insecure_fallback', 'unknown'])

/**
 * Adapter over `@pagekin/electron-shim`'s `safeStorage`. The shim's insecure development fallback is deliberately
 * reported as unavailable: without real host keystore hooks the upstream store degrades to session-only instead
 * of writing reversible base64 into cloud-backup-credentials.json.
 */
export function safeStorageFromShim(): SafeStorageLike {
  const backend = (): string => {
    try { return safeStorage.getSelectedStorageBackend?.() ?? 'unknown' } catch { return 'unknown' }
  }
  const available = (): boolean => {
    try {
      if (INSECURE_SHIM_BACKENDS.has(backend())) return false
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  }
  const adapter: SafeStorageLike = {
    isEncryptionAvailable: available,
    encryptString(plainText: string): Buffer {
      if (!available()) throw new Error('HOST_KEYSTORE_UNAVAILABLE')
      return safeStorage.encryptString(plainText)
    },
    decryptString(encrypted: Buffer): string {
      if (!available()) throw new Error('HOST_KEYSTORE_UNAVAILABLE')
      return safeStorage.decryptString(encrypted)
    },
    getSelectedStorageBackend: backend,
  }
  return adapter
}
