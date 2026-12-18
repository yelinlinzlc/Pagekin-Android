// P2-14 (P4-11 M-06): esbuild-redirected adapter for upstream `electron/utils/config-utils.ts`.
//
// Every upstream module that reads/writes JSON through config-utils (llm-controller `models.json`,
// kb-controller embedding/rerank models, usage-stats samples) transparently goes through this wrapper:
//   - `models.json` reads decrypt `enc:v1:` apiKey values (fail-soft on tamper/wrong key → apiKey '' + diagnostic)
//   - `models.json` writes encrypt plaintext apiKey values (keystore unavailable → throws KEYSTORE_UNAVAILABLE,
//     nothing is written in plaintext)
//   - all other files (`config.json`, `recent-projects.json`, mcp, etc.) delegate unchanged to upstream.
//
// scripts/build.mjs redirects upstream imports of `electron/utils/config-utils` here; host/entry itself imports
// this adapter directly for the startup lazy migration + version-gate reads.
import path from 'node:path'
import * as upstream from '../../../../../electron/utils/config-utils'
import { MODELS_CONFIG_PATH } from '../../../../../electron/services/app-data-locator'
import {
  decryptModelsForRead,
  encryptModelsForWrite,
  hasPlaintextModelCredential,
  recordModelCredentialDiagnostic,
} from '../model-credential-crypto'

export {
  ensureVelaHome,
  removeInterruptedJsonWrites,
  DEFAULT_GLOBAL_CONFIG,
  isGlobalConfigRecord,
  updateGlobalConfig,
  VELA_HOME,
  GLOBAL_CONFIG_PATH,
  MODELS_CONFIG_PATH,
  RECENT_PROJECTS_PATH,
} from '../../../../../electron/utils/config-utils'
export type { JsonFileReadResult } from '../../../../../electron/utils/config-utils'

function isModelsConfigPath(filePath: unknown): boolean {
  if (typeof filePath !== 'string' || filePath.length === 0) return false
  try {
    return path.resolve(filePath) === path.resolve(MODELS_CONFIG_PATH)
  } catch {
    return false
  }
}

export function tryReadJsonFile<T>(filePath: string): upstream.JsonFileReadResult<T> {
  const result = upstream.tryReadJsonFile<T>(filePath)
  if (!isModelsConfigPath(filePath) || result.status !== 'ok') return result
  const transformed = decryptModelsForRead(result.value)
  for (const failure of transformed.decryptFailures) {
    recordModelCredentialDiagnostic({
      kind: 'decrypt_failed',
      modelId: failure.modelId,
      detail: failure.code,
    })
  }
  if (!transformed.changed) return result
  return { status: 'ok', value: transformed.value as T }
}

export function readJsonFile<T>(filePath: string, fallback: T): T {
  if (!isModelsConfigPath(filePath)) return upstream.readJsonFile<T>(filePath, fallback)
  const result = tryReadJsonFile<T>(filePath)
  if (result.status === 'ok') return result.value
  if (result.status === 'error') console.warn('[App Data] 配置不可安全读取，已保留原文件。')
  return fallback
}

export function writeJsonFile(filePath: string, data: unknown): void {
  if (!isModelsConfigPath(filePath)) {
    upstream.writeJsonFile(filePath, data)
    return
  }
  let encrypted: unknown
  let encryptedCount = 0
  try {
    const transformed = encryptModelsForWrite(data)
    encrypted = transformed.value
    encryptedCount = transformed.encryptedCount
  } catch (error) {
    recordModelCredentialDiagnostic({
      kind: 'write_blocked',
      detail: (error as { code?: string } | null)?.code ?? 'MODEL_CREDENTIAL_ENCRYPT_FAILED',
    })
    throw error
  }
  upstream.writeJsonFile(filePath, encrypted)
  if (encryptedCount > 0) recordModelCredentialDiagnostic({ kind: 'encrypted', count: encryptedCount })
}

/**
 * Inspects raw `models.json` (no decryption) and reports whether any non-empty plaintext apiKey remains.
 * Used by the startup lazy migration so encrypted ciphertext is never re-read/rewritten needlessly.
 */
export function modelsFileHasLegacyPlaintext(filePath: string = MODELS_CONFIG_PATH): boolean {
  try {
    const result = upstream.tryReadJsonFile<unknown>(filePath)
    return result.status === 'ok' && hasPlaintextModelCredential(result.value)
  } catch {
    return false
  }
}
