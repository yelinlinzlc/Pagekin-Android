import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  safeStorage, configureHost, resetHostForTests, getShimWarnings, clearShimWarnings, INSECURE_SAFE_STORAGE_PREFIX,
} from '../dist/index.mjs'
import { withEnv } from '../support/helpers.mjs'

const SECRET = '书童·云备份口令 p@ssw0rd 🔐 𠮷'

function fakeKeystore(overrides = {}) {
  return {
    keystoreEncrypt: (plain) => Buffer.from('KS1:' + Buffer.from(plain, 'utf8').toString('base64'), 'utf8'),
    keystoreDecrypt: (encrypted) => {
      assert.equal(Buffer.isBuffer(encrypted), true, 'keystoreDecrypt receives a Buffer')
      const text = encrypted.toString('utf8')
      if (!text.startsWith('KS1:')) throw new Error('DECRYPT_AUTH_FAILED')
      return Buffer.from(text.slice(4), 'base64').toString('utf8')
    },
    ...overrides,
  }
}

beforeEach(() => { resetHostForTests() })
afterEach(() => { resetHostForTests() })

test('with injected host keystore: sync encryptString/decryptString round-trip, backend reports android_keystore', () => {
  configureHost({ platform: 'android', ...fakeKeystore() })
  assert.equal(safeStorage.isEncryptionAvailable(), true)
  assert.equal(safeStorage.getSelectedStorageBackend(), 'android_keystore')

  const cipher = safeStorage.encryptString(SECRET)
  assert.equal(Buffer.isBuffer(cipher), true)
  assert.equal(cipher.toString('utf8').includes('书童'), false, 'ciphertext must not contain plaintext')
  // upstream pattern: encryptedSecretBase64 = safeStorage.encryptString(secret).toString('base64')
  const base64 = cipher.toString('base64')
  assert.equal(safeStorage.decryptString(Buffer.from(base64, 'base64')), SECRET)
  // repeated encryptions are deterministic for the fake keystore; real Keystore returns random IVs
  assert.equal(safeStorage.decryptString(safeStorage.encryptString('')), '')
})

test('keystoreEncrypt may return base64 string or Uint8Array; keystoreDecrypt always receives Buffer', () => {
  let received
  configureHost({
    platform: 'android',
    keystoreEncrypt: (plain) => Buffer.from('KS1:' + Buffer.from(plain, 'utf8').toString('base64'), 'utf8').toString('base64'),
    keystoreDecrypt: (encrypted) => {
      received = encrypted
      return Buffer.from(encrypted.toString('utf8').slice(4), 'base64').toString('utf8')
    },
  })
  const cipher = safeStorage.encryptString('base64-return')
  assert.equal(Buffer.isBuffer(cipher), true)
  assert.equal(cipher.toString('utf8').startsWith('KS1:'), true)
  assert.equal(safeStorage.decryptString(cipher), 'base64-return')
  assert.equal(Buffer.isBuffer(received), true)

  configureHost({
    platform: 'android',
    keystoreEncrypt: (plain) => new TextEncoder().encode('KS1:' + Buffer.from(plain, 'utf8').toString('base64')),
    keystoreDecrypt: (encrypted) => Buffer.from(encrypted.toString('utf8').slice(4), 'base64').toString('utf8'),
  })
  const cipher2 = safeStorage.encryptString('u8-return')
  assert.equal(Buffer.isBuffer(cipher2), true)
  assert.equal(safeStorage.decryptString(cipher2), 'u8-return')
})

test('host keystore overrides backend name, propagates errors, validates return types', () => {
  configureHost({ platform: 'android', keystoreBackend: 'android_keystore_aes256_gcm', ...fakeKeystore() })
  assert.equal(safeStorage.getSelectedStorageBackend(), 'android_keystore_aes256_gcm')
  configureHost({ platform: 'win32', keystoreBackend: undefined, ...fakeKeystore() })
  assert.equal(safeStorage.getSelectedStorageBackend(), 'host_keystore')

  configureHost({ keystoreEncrypt: () => { throw new Error('KEYSTORE_LOCKED') }, keystoreDecrypt: (b) => b.toString() })
  assert.throws(() => safeStorage.encryptString('x'), /KEYSTORE_LOCKED/)

  configureHost({
    keystoreEncrypt: () => 12345,
    keystoreDecrypt: () => Buffer.from('not-a-string'),
  })
  assert.throws(() => safeStorage.encryptString('x'), TypeError)
  assert.throws(() => safeStorage.decryptString(Buffer.from('x')), TypeError)
})

test('keystoreAvailable=false forces isEncryptionAvailable() false even when encrypt/decrypt functions exist', () => {
  configureHost({ allowInsecureSafeStorageFallback: false, keystoreAvailable: false, ...fakeKeystore() })
  assert.equal(safeStorage.isEncryptionAvailable(), false)
  assert.equal(safeStorage.getSelectedStorageBackend(), 'unknown')
  assert.throws(() => safeStorage.encryptString('x'), /未注入宿主机 Keystore/)
  assert.throws(() => safeStorage.decryptString(Buffer.from('x')), /未注入宿主机 Keystore/)
})

test('only one of keystoreEncrypt/keystoreDecrypt is not enough to count as available', () => {
  configureHost({ allowInsecureSafeStorageFallback: false, keystoreEncrypt: () => Buffer.from('x') })
  assert.equal(safeStorage.isEncryptionAvailable(), false)
  assert.throws(() => safeStorage.encryptString('x'), /未注入宿主机 Keystore/)
})

test('no host keystore + NODE_ENV=test: insecure base64 fallback is clearly marked and round-trips', () => {
  assert.equal(process.env.NODE_ENV, 'test', 'run-tests.mjs runs node --test with NODE_ENV=test')
  assert.equal(safeStorage.isEncryptionAvailable(), true)
  assert.equal(safeStorage.getSelectedStorageBackend(), 'insecure_fallback')

  const cipher = safeStorage.encryptString(SECRET)
  assert.equal(Buffer.isBuffer(cipher), true)
  const text = cipher.toString('utf8')
  assert.ok(text.startsWith(INSECURE_SAFE_STORAGE_PREFIX), 'fallback ciphertext carries the shim-insecure-v1: marker')
  assert.equal(text.includes('书童'), false, 'fallback is base64, not plaintext')
  assert.equal(Buffer.from(text.slice(INSECURE_SAFE_STORAGE_PREFIX.length), 'base64').toString('utf8'), SECRET)
  assert.equal(safeStorage.decryptString(cipher), SECRET)
  assert.equal(safeStorage.decryptString(Buffer.from(cipher.toString('base64'), 'base64')), SECRET)

  const warnings = getShimWarnings().filter((w) => w.code === 'safeStorage.insecure-fallback')
  assert.ok(warnings.length >= 1)
  assert.match(warnings[0].message, /不安全/)

  // a non-fallback ciphertext cannot be decrypted without a keystore
  assert.throws(() => safeStorage.decryptString(Buffer.from('KS1:AAAA')), /不是不安全开发回退格式/)
  assert.throws(() => safeStorage.encryptString(123), TypeError)
  assert.throws(() => safeStorage.decryptString('not-a-buffer'), TypeError)
})

test('no host keystore + production env (NODE_ENV unset): unavailable, encryptString throws explicit error', () => {
  const restore = withEnv({ NODE_ENV: undefined })
  try {
    assert.equal(safeStorage.isEncryptionAvailable(), false)
    assert.equal(safeStorage.getSelectedStorageBackend(), 'unknown')
    assert.throws(() => safeStorage.encryptString(SECRET), /未注入宿主机 Keystore.*未启用不安全开发回退/s)
    assert.throws(() => safeStorage.decryptString(Buffer.from('anything')), /未注入宿主机 Keystore.*未启用不安全开发回退/s)
    assert.equal(getShimWarnings().some((w) => w.code === 'safeStorage.insecure-fallback'), false, 'no fallback warning when disabled')
  } finally {
    restore()
  }
})

test('allowInsecureSafeStorageFallback explicitly toggles the fallback in both directions', () => {
  configureHost({ allowInsecureSafeStorageFallback: false })
  assert.equal(safeStorage.isEncryptionAvailable(), false)
  assert.throws(() => safeStorage.encryptString('x'), /未注入宿主机 Keystore/)

  const restore = withEnv({ NODE_ENV: 'production' })
  try {
    configureHost({ allowInsecureSafeStorageFallback: true })
    assert.equal(safeStorage.isEncryptionAvailable(), true)
    assert.equal(safeStorage.getSelectedStorageBackend(), 'insecure_fallback')
    const cipher = safeStorage.encryptString('显式开启回退')
    assert.equal(safeStorage.decryptString(cipher), '显式开启回退')
    // a ciphertext produced by the fallback is rejected once the fallback is switched off
    configureHost({ allowInsecureSafeStorageFallback: false })
    assert.throws(() => safeStorage.decryptString(cipher), /拒绝解密|未注入宿主机 Keystore/)
  } finally {
    restore()
  }
})

test('injected keystore takes priority over the insecure fallback even under NODE_ENV=test', () => {
  configureHost({ platform: 'android', ...fakeKeystore() })
  const cipher = safeStorage.encryptString('real path')
  assert.equal(cipher.toString('utf8').startsWith('KS1:'), true)
  assert.equal(cipher.toString('utf8').startsWith(INSECURE_SAFE_STORAGE_PREFIX), false)
  assert.equal(safeStorage.getSelectedStorageBackend(), 'android_keystore')
  assert.equal(getShimWarnings().some((w) => w.code === 'safeStorage.insecure-fallback'), false)
})
