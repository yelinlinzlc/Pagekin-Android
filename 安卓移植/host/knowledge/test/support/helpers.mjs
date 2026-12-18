import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const knowledgeRoot = path.resolve(here, '..', '..')
export const pagekinRoot = path.resolve(knowledgeRoot, '..', '..', '..')
export const sqliteDist = path.join(knowledgeRoot, '..', 'sqlite', 'dist', 'index.mjs')
export const distEntry = path.join(knowledgeRoot, 'dist', 'index.mjs')
export const compatBundle = path.join(knowledgeRoot, 'artifacts', 'upstream-compat.mjs')
export const tmpRoot = path.join(knowledgeRoot, 'artifacts', 'tmp')

export const loadDatabase = async () => (await import(pathToFileURL(sqliteDist).href)).default
export const loadKnowledge = async () => import(pathToFileURL(distEntry).href)

let counter = 0
export function tempDbPath(prefix = 'kb') {
  fs.mkdirSync(tmpRoot, { recursive: true })
  const dir = fs.mkdtempSync(path.join(tmpRoot, `${prefix}-${process.pid}-${counter++}-`))
  return { dir, file: path.join(dir, 'project.db') }
}

export function removeDir(dir) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try { fs.rmSync(dir, { recursive: true, force: true }); return } catch (error) {
      if (attempt === 4) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    }
  }
}

/** Deterministic keyword-axis embedder (same shape as upstream knowledge-chapter-lanes tests). */
export function axisEmbedder({ fingerprint = 'test|fake|axis', axes = [['灯塔', '夜航照明'], ['茶馆', '歇脚饮水'], ['铁匠', '锻造兵刃']], tail = 0.1, async: isAsync = true, ...rest } = {}) {
  const dimension = axes.length + 1
  const vectorFor = (text) => {
    const axis = axes.findIndex(words => words.some(word => text.includes(word)))
    return Array.from({ length: dimension }, (_, index) => (index === (axis < 0 ? axes.length : axis) ? 1 : tail))
  }
  return {
    modelFingerprint: fingerprint,
    modelName: 'axis-fake',
    distanceMetric: 'l2',
    dimension,
    ...rest,
    embed(texts) {
      const vectors = texts.map(vectorFor)
      return isAsync ? Promise.resolve(vectors) : vectors
    },
  }
}

/** Deterministic hash-seeded embedder for benchmark/large corpora (unit-ish vectors). */
export function hashEmbedder({ fingerprint = 'test|fake|hash', dim = 384, modelName = 'hash-fake', ...rest } = {}) {
  const vectorFor = (text) => {
    const out = new Array(dim)
    let state = 2166136261
    for (let index = 0; index < text.length; index += 1) state = Math.imul(state ^ text.charCodeAt(index), 16777619) >>> 0
    for (let index = 0; index < dim; index += 1) {
      state = Math.imul(state ^ (index + 1), 16777619) >>> 0
      out[index] = Math.fround(((state / 0xffffffff) * 2 - 1))
    }
    return out
  }
  return {
    modelFingerprint: fingerprint,
    modelName,
    distanceMetric: 'l2',
    dimension: dim,
    ...rest,
    embed(texts) {
      return Promise.resolve(texts.map(vectorFor))
    },
  }
}

/** Hash-based embedder whose vectors are L2-normalised Float32 (cosine friendly). */
export function normalizedHashEmbedder(dim = 384) {
  const base = hashEmbedder({ dim })
  return {
    ...base,
    async embed(texts) {
      const vectors = await base.embed(texts)
      return vectors.map((vector) => {
        let norm = 0
        for (const value of vector) norm += value * value
        norm = Math.sqrt(norm) || 1
        return vector.map(value => Math.fround(value / norm))
      })
    },
  }
}

/** Creates a temp DB path and registers DB/store cleanup on the node:test context. */
export function useTempDb(t, prefix = 'kb') {
  const { dir, file } = tempDbPath(prefix)
  const ctx = { dir, file, db: null, store: null }
  t.after(() => {
    try { ctx.store?.close() } catch { /* ignore */ }
    try { ctx.db?.close() } catch { /* ignore */ }
    try { removeDir(dir) } catch (error) { console.warn('[test cleanup] could not remove', dir, error.message) }
  })
  return ctx
}

export function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

export const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

export function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(row => String(row.name))
}
