// Shared helpers for @pagekin/host-archive tests (independent of the bundle under test where it matters:
// fixture DB validation uses host/sqlite dist directly; ZIP reading/writing uses yauzl + a small stored-ZIP writer).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { after } from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
export const archiveRoot = path.resolve(here, '..')
export const pagekinRoot = path.resolve(archiveRoot, '../../..')
export const fixturesDir = path.join(pagekinRoot, 'test', 'fixtures', 'portable')
export const mainBundlePath = path.join(archiveRoot, 'dist', 'pagekin-archive.mjs')
export const fixtureBuilderPath = path.join(archiveRoot, 'artifacts', 'test-fixture-builder.mjs')

const requireFromArchive = createRequire(path.join(archiveRoot, 'package.json'))
export const yauzl = requireFromArchive('yauzl')

export async function loadApi() {
  return import(pathToFileURL(mainBundlePath).href)
}

export async function loadFixtureBuilder() {
  return import(pathToFileURL(fixtureBuilderPath).href)
}

export async function loadHostSqlite() {
  const sqlite = await import(pathToFileURL(path.join(archiveRoot, '..', 'sqlite', 'dist', 'index.mjs')).href)
  return sqlite.default
}

export async function loadKnowledge() {
  return import(pathToFileURL(path.join(archiveRoot, '..', 'knowledge', 'dist', 'index.mjs')).href)
}

const workspaceRoots = []
after(() => {
  for (const root of workspaceRoots.splice(0)) {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    } catch {
      // leave temp dir behind if Windows holds a handle briefly
    }
  }
})

export function workspace(prefix = 'pk-archive-test-') {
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

export function listTree(root) {
  const out = []
  const visit = (directory, prefix) => {
    for (const name of fs.readdirSync(directory).sort()) {
      const full = path.join(directory, name)
      const relative = prefix ? `${prefix}/${name}` : name
      const info = fs.lstatSync(full)
      if (info.isDirectory()) {
        out.push(`${relative}/`)
        visit(full, relative)
      } else {
        out.push(relative)
      }
    }
  }
  visit(root, '')
  return out
}

export function openReadonlyDb(Database, file) {
  const db = new Database(file, { readonly: true, fileMustExist: true })
  return {
    db,
    all(sql, ...params) { return db.prepare(sql).all(...params) },
    get(sql, ...params) { return db.prepare(sql).get(...params) },
    pragma(sql, options) { return db.pragma(sql, options) },
    close() { db.close() },
  }
}

export function dbObjectCounts(db) {
  return db.get(`SELECT
      SUM(CASE WHEN type = 'table' AND name NOT LIKE 'sqlite_%' THEN 1 ELSE 0 END) AS tables,
      SUM(CASE WHEN type = 'view' THEN 1 ELSE 0 END) AS views
    FROM sqlite_master`)
}

export function assertDbHealthy(assert, db) {
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok')
  assert.deepEqual(db.pragma('foreign_key_check'), [])
  assert.equal(db.pragma('user_version', { simple: true }), 13)
  assert.deepEqual({ ...dbObjectCounts(db) }, { tables: 55, views: 4 })
}

// ---------------------------------------------------------------------------------------------------------------
// Independent ZIP helpers (stored + deflate writer; reader via yauzl)
// ---------------------------------------------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256)
for (let index = 0; index < 256; index += 1) {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  CRC_TABLE[index] = value >>> 0
}

export function crc32(bytes) {
  let value = 0xffffffff
  for (const byte of bytes) value = (value >>> 8) ^ CRC_TABLE[(value ^ byte) & 0xff]
  return (value ^ 0xffffffff) >>> 0
}

const UTF8_FLAG = 0x0800
const DATA_DESCRIPTOR_FLAG = 0x0008

/**
 * Minimal ZIP writer used to craft valid and invalid archives for tests.
 * entries: Array<{ name: string | Buffer, data?: Buffer | string, method?: 0 | 8, flags?: number,
 *                  unixMode?: number | null, externalFileAttributes?: number, comment?: string }>
 */
export function writeZip(entries, options = {}) {
  const localParts = []
  const centralParts = []
  let offset = 0
  const records = []
  for (const entry of entries) {
    const nameBytes = Buffer.isBuffer(entry.name) ? entry.name : Buffer.from(String(entry.name), 'utf8')
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8')
    const method = entry.method ?? 0
    if (method !== 0 && method !== 8) throw new Error('writeZip only supports stored (0) and deflate (8)')
    const flags = entry.flags ?? UTF8_FLAG
    const usesDescriptor = (flags & DATA_DESCRIPTOR_FLAG) !== 0
    const compressed = method === 0 ? data : requireFromArchive('node:zlib').deflateRawSync(data)
    const checksum = crc32(data)
    records.push({ nameBytes, data, compressed, method, flags, checksum, usesDescriptor, entry })
  }
  let localOffset = 0
  for (const record of records) {
    const { nameBytes, compressed, method, flags, checksum, usesDescriptor, data, entry } = record
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(usesDescriptor ? 0 : checksum, 14)
    local.writeUInt32LE(usesDescriptor ? 0 : compressed.length, 18)
    local.writeUInt32LE(usesDescriptor ? 0 : data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, nameBytes, compressed)
    if (usesDescriptor) {
      const descriptor = Buffer.alloc(16)
      descriptor.writeUInt32LE(0x08074b50, 0)
      descriptor.writeUInt32LE(checksum, 4)
      descriptor.writeUInt32LE(compressed.length, 8)
      descriptor.writeUInt32LE(data.length, 12)
      localParts.push(descriptor)
    }
    record.localOffset = localOffset
    localOffset += local.length + nameBytes.length + compressed.length + (usesDescriptor ? 16 : 0)
  }
  let centralOffset = localOffset
  let centralSize = 0
  for (const record of records) {
    const { nameBytes, compressed, method, flags, checksum, data, entry, localOffset: recordOffset } = record
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE((3 << 8) | 20, 4) // version made by: UNIX + 2.0
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(entry.comment ? Buffer.byteLength(entry.comment) : 0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    const external = entry.externalFileAttributes ?? ((entry.unixMode === null ? 0 : (entry.unixMode ?? 0o100600)) << 16) >>> 0
    central.writeUInt32LE(external >>> 0, 38)
    central.writeUInt32LE(recordOffset, 42)
    const commentBytes = entry.comment ? Buffer.from(entry.comment, 'utf8') : Buffer.alloc(0)
    centralParts.push(central, nameBytes, commentBytes)
    centralSize += central.length + nameBytes.length + commentBytes.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(records.length, 8)
  end.writeUInt16LE(records.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(centralOffset, 16)
  const commentBytes = options.comment ? Buffer.from(options.comment, 'utf8') : Buffer.alloc(0)
  end.writeUInt16LE(commentBytes.length, 20)
  return Buffer.concat([...localParts, ...centralParts, end, commentBytes])
}

export function readZipEntries(archivePath) {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error)
      const out = []
      zip.on('entry', entry => {
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError)
          const chunks = []
          stream.on('data', chunk => chunks.push(chunk))
          stream.on('error', reject)
          stream.on('end', () => {
            out.push({
              name: entry.fileName,
              data: Buffer.concat(chunks),
              entry: {
                compressionMethod: entry.compressionMethod,
                generalPurposeBitFlag: entry.generalPurposeBitFlag,
                uncompressedSize: entry.uncompressedSize,
                compressedSize: entry.compressedSize,
                crc32: entry.crc32,
                externalFileAttributes: entry.externalFileAttributes,
                versionMadeBy: entry.versionMadeBy,
                versionNeededToExtract: entry.versionNeededToExtract,
              },
            })
            zip.readEntry()
          })
        })
      })
      zip.on('end', () => resolve(out))
      zip.on('error', reject)
      zip.readEntry()
    })
  })
}

export async function rewriteZip(archivePath, mutator) {
  const entries = await readZipEntries(archivePath)
  const next = await mutator(entries.map(item => ({ name: item.name, data: item.data })))
  return writeZip(next)
}
