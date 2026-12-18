import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/**
 * Synchronous keystore hooks consumed by `@pagekin/electron-shim`'s `safeStorage`.
 * The shim requires synchronous encrypt/decrypt, while Android Keystore IPC is asynchronous.
 */
export interface HostKeystoreHooks {
  encrypt(plain: string): Buffer | Uint8Array | string
  decrypt(encrypted: Buffer): string
  /** Reported by `safeStorage.getSelectedStorageBackend()`. */
  backend?: string
}

/** Backend name of the local deterministic test keystore (NOT real Keystore security). */
export const TEST_KEYSTORE_BACKEND = 'test_keystore_aes256gcm_deterministic_v1'

const CIPHER_PREFIX = 'pkks1:'
const IV_BYTES = 12
const TAG_BYTES = 16
const HEADER_BYTES = Buffer.byteLength(CIPHER_PREFIX, 'utf8') + IV_BYTES + TAG_BYTES

/**
 * Deterministic-key AES-256-GCM keystore for local tests / smoke runs ONLY.
 *
 * The 32-byte key is `sha256(seed)` (fixed default seed), so ciphertexts are decryptable across
 * processes on the same machine and reproducible in tests. This is deliberately NOT secure for
 * production: the key is public. On Android the host must fetch/create a 32-byte master key from
 * Android Keystore asynchronously at boot, cache it in memory, and pass a keystore built with
 * `createAesGcmKeystore(masterKey)` (or a native synchronous bridge) into `createHostRuntime`.
 */
export function createDeterministicTestKeystore(seed = 'pagekin-host-entry-local-test-keystore-v1'): HostKeystoreHooks {
  const key = createHash('sha256').update(seed, 'utf8').digest()
  const hooks = createAesGcmKeystore(key)
  return { ...hooks, backend: TEST_KEYSTORE_BACKEND }
}

/** AES-256-GCM with a caller-provided cached 32-byte key (format: `pkks1:` || 12B IV || 16B tag || ciphertext). */
export function createAesGcmKeystore(key: Buffer, backend = 'host_keystore_cached_aes256gcm'): HostKeystoreHooks {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('PAGEKIN_KEYSTORE_KEY_MUST_BE_32_BYTES')
  return {
    backend,
    encrypt(plain: string): Buffer {
      if (typeof plain !== 'string') throw new TypeError('keystore.encrypt expects a string')
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      return Buffer.concat([Buffer.from(CIPHER_PREFIX, 'utf8'), iv, tag, ciphertext])
    },
    decrypt(encrypted: Buffer): string {
      const buf = Buffer.isBuffer(encrypted) ? encrypted : Buffer.from(encrypted)
      if (buf.length < HEADER_BYTES || buf.subarray(0, CIPHER_PREFIX.length).toString('utf8') !== CIPHER_PREFIX) {
        throw new Error('PAGEKIN_KEYSTORE_CIPHERTEXT_INVALID')
      }
      const iv = buf.subarray(CIPHER_PREFIX.length, CIPHER_PREFIX.length + IV_BYTES)
      const tag = buf.subarray(CIPHER_PREFIX.length + IV_BYTES, HEADER_BYTES)
      const ciphertext = buf.subarray(HEADER_BYTES)
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    },
  }
}
