// Shared helpers for @pagekin/host-webdav tests.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { after } from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
export const webdavRoot = path.resolve(here, '..')
export const hostRoot = path.resolve(webdavRoot, '..')
export const pagekinRoot = path.resolve(webdavRoot, '../../..')
export const archiveRoot = path.join(hostRoot, 'archive')
export const bundlePath = path.join(webdavRoot, 'dist', 'pagekin-webdav.mjs')
export const fixtureBuilderPath = path.join(archiveRoot, 'artifacts', 'test-fixture-builder.mjs')
export const sqliteEntry = path.join(hostRoot, 'sqlite', 'dist', 'index.mjs')
export const electronShimEntry = path.join(hostRoot, 'electron-shim', 'dist', 'index.mjs')

export const UUID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const UUID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
export const UUID_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
export const UUID_D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
export const OP_A = '11111111-1111-4111-8111-111111111111'
export const OP_B = '22222222-2222-4222-8222-222222222222'
export const OP_C = '33333333-3333-4333-8333-333333333333'
export const BOOK = 'cloud-book-a'
export const PARENT_A = 'parent-generation-a'
export const PARENT_B = 'parent-generation-b'

const workspaceRoots = []
after(() => {
  for (const dir of workspaceRoots.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }) } catch { /* leave temp dir */ }
  }
})

export async function loadApi() {
  return import(pathToFileURL(bundlePath).href)
}

export async function loadFixtureBuilder() {
  return import(pathToFileURL(fixtureBuilderPath).href)
}

export async function loadHostSqlite() {
  return (await import(pathToFileURL(sqliteEntry).href)).default
}

export async function loadElectronShim() {
  return import(pathToFileURL(electronShimEntry).href)
}

export function workspace(prefix = 'pk-webdav-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  workspaceRoots.push(dir)
  return dir
}

export function trackWorkspace(dir) {
  workspaceRoots.push(dir)
  return dir
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function sha256File(file) {
  return sha256(fs.readFileSync(file))
}

export function randomKey() {
  return randomBytes(32)
}

export function testKeystore(api, key = randomKey()) {
  return { key, hooks: api.createAesGcmKeystore(key, 'test_keystore_aes256gcm_random_key') }
}

/** Creates a real canonical Pagekin project through P2-8's bundled fixture builder (read-only reuse). */
export async function createFixtureProject(parentDir, name = '铜钥匙', extra = {}) {
  const fixtures = await loadFixtureBuilder()
  return fixtures.createFixtureProject({ parentDir, name, ...extra })
}

/** Snapshot of a directory tree: relative path -> sha256 (or '<dir>'). Used to prove a project was untouched. */
export function treeFingerprint(root) {
  const out = {}
  const visit = (directory, prefix = '') => {
    for (const name of fs.readdirSync(directory).sort()) {
      const full = path.join(directory, name)
      const relative = prefix ? `${prefix}/${name}` : name
      const info = fs.lstatSync(full)
      if (info.isDirectory()) {
        out[`${relative}/`] = '<dir>'
        visit(full, relative)
      } else {
        out[relative] = sha256File(full)
      }
    }
  }
  visit(root)
  return out
}

/** Lists all files under root (relative paths only). */
export function listFiles(root, prefix = '') {
  if (!fs.existsSync(root)) return []
  const out = []
  for (const name of fs.readdirSync(root).sort()) {
    const full = path.join(root, name)
    const relative = prefix ? `${prefix}/${name}` : name
    const info = fs.lstatSync(full)
    if (info.isDirectory()) out.push(...listFiles(full, relative))
    else out.push(relative)
  }
  return out
}

/** True if any file under root contains the needle bytes/text. */
export function anyFileContains(root, needle) {
  const needleBuffer = Buffer.isBuffer(needle) ? needle : Buffer.from(String(needle), 'utf8')
  const hits = []
  for (const relative of listFiles(root)) {
    const bytes = fs.readFileSync(path.join(root, relative))
    if (bytes.includes(needleBuffer)) hits.push(relative)
  }
  return hits
}

export function accountOf(server, overrides = {}) {
  return {
    endpoint: server.baseUrl,
    username: server.username,
    secret: server.password,
    ...overrides,
  }
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

export function expectCode(code) {
  return (error) => {
    if (error && (error.code === code || error.message === code)) return true
    throw new Error(`expected code ${code}, got ${error?.code ?? error?.message ?? error}`)
  }
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export { randomUUID }
