import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const testDir = path.dirname(fileURLToPath(import.meta.url))
export const projectRoot = path.resolve(testDir, '..')
export const distEsm = path.join(projectRoot, 'dist', 'index.mjs')
export const distCjs = path.join(projectRoot, 'dist', 'index.cjs')
export const pagekinRoot = path.resolve(projectRoot, '../../..')

export function makeTmp(prefix = 'pk-sqlite-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  return {
    dir,
    file(name = 'test.db') { return path.join(dir, name) },
    cleanup() { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } },
  }
}

export function errInfo(fn) {
  try { fn(); return null } catch (e) {
    return { name: e?.name, ctor: e?.constructor?.name, code: e?.code, errcode: e?.errcode, errstr: e?.errstr, message: e?.message }
  }
}
