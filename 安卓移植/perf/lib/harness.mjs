// Host snapshot harness: loads the frozen snapshot bundle, starts real host runtimes, exposes a
// JSON-envelope client identical to the P1-2 bridge (JSON.stringify inbound → handleMessage → JSON outbound).
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const here = path.dirname(fileURLToPath(import.meta.url))
export const perfRoot = path.resolve(here, '..')
export const androidRoot = path.resolve(perfRoot, '..')
export const pagekinRoot = path.resolve(androidRoot, '..')

export const snapshotEntryDir = path.join(perfRoot, 'snapshot', 'host-entry')
export const snapshotHostBundle = path.join(snapshotEntryDir, 'dist', 'pagekin-host.mjs')
export const snapshotEntryMeta = path.join(snapshotEntryDir, 'SNAPSHOT.json')
export const snapshotArchiveMeta = path.join(perfRoot, 'snapshot', 'host-archive', 'SNAPSHOT.json')
// The archive bundle lives in host/archive (with its own node_modules better-sqlite3/electron shims
// relative to that directory). We import the original path and assert its SHA-256 equals the frozen snapshot.
export const archiveBundle = path.join(androidRoot, 'host', 'archive', 'dist', 'pagekin-archive.mjs')
export const tempRoot = path.join('D:\\Temp\\opencode\\perf')

export function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

export function verifySnapshots() {
  const entryMeta = readJson(snapshotEntryMeta)
  const entrySha = sha256File(snapshotHostBundle)
  if (entrySha !== entryMeta.bundleSha256) {
    throw new Error(`host-entry snapshot SHA mismatch: ${entrySha} != ${entryMeta.bundleSha256}`)
  }
  const archiveMeta = readJson(snapshotArchiveMeta)
  const archiveSha = sha256File(archiveBundle)
  if (archiveSha !== archiveMeta.bundleSha256) {
    throw new Error(`host-archive bundle SHA mismatch vs snapshot: ${archiveSha} != ${archiveMeta.bundleSha256}`)
  }
  return {
    hostEntry: {
      ...entryMeta,
      snapshotPath: snapshotHostBundle,
      verifiedSha256: entrySha,
      verifiedBytes: fs.statSync(snapshotHostBundle).size,
    },
    hostArchive: {
      ...archiveMeta,
      importedPath: archiveBundle,
      verifiedSha256: archiveSha,
      verifiedBytes: fs.statSync(archiveBundle).size,
    },
  }
}

let cachedBundle = null
export async function loadHostBundle() {
  if (!cachedBundle) cachedBundle = await import(pathToFileURL(snapshotHostBundle).href)
  return cachedBundle
}

export async function loadArchiveBundle() {
  return await import(pathToFileURL(archiveBundle).href)
}

export function runModuleLoadProbe() {
  const probeScript = path.join(perfRoot, 'module-probe.mjs')
  const out = execFileSync(process.execPath, [probeScript, snapshotHostBundle], { encoding: 'utf8', windowsHide: true })
  const line = out.trim().split(/\r?\n/).pop()
  return JSON.parse(line)
}

/**
 * JSON-envelope client mirroring host-entry's createRendererClient (same P1-2 bridge protocol the WebView uses):
 *   JSON.parse(JSON.stringify({ eventName: 'ipc:invoke', args: [id, channel, args] })) -> runtime.handleMessage
 */
export function createBridgeClient(runtime, events) {
  let nextId = 1
  const transport = {
    sendToRenderer(channel, payload) { events.push({ channel, payload, at: Date.now() }) },
    sendResult(result) { /* results are returned directly by handleMessage */ },
    postMessage(eventName, payload) { if (eventName === 'ipc:event') events.push({ channel: payload?.channel, payload: payload?.payload, at: Date.now() }) },
  }
  async function invokeEnvelope(channel, ...args) {
    const id = nextId++
    let message
    try {
      message = JSON.parse(JSON.stringify({ eventName: 'ipc:invoke', args: [id, channel, args] }))
    } catch (error) {
      throw new Error(`IPC arg serialization failed for ${channel}: ${error.message}`)
    }
    const envelope = await runtime.handleMessage(message)
    return envelope
  }
  async function invoke(channel, ...args) {
    const envelope = await invokeEnvelope(channel, ...args)
    if (envelope && envelope.error) {
      const error = new Error(`${channel}: ${envelope.error.message || 'HANDLER_ERROR'}`)
      error.code = envelope.error.code
      error.wire = envelope.error
      throw error
    }
    return envelope?.value
  }
  function handshake(clientInfo = null) {
    return runtime.handleMessage({ eventName: 'ipc:handshake', args: [clientInfo] })
  }
  function send(channel, ...args) {
    return runtime.handleMessage({ eventName: 'ipc:send', args: [channel, args] })
  }
  return { invokeEnvelope, invoke, handshake, send, transport, get nextId() { return nextId } }
}

export async function startRuntime(options = {}) {
  const { createHostRuntime } = await loadHostBundle()
  const events = []
  const runtime = createHostRuntime({
    dataDir: options.dataDir,
    projectsDir: options.projectsDir,
    consoleWarnings: false,
    ...options.runtimeOptions,
    transport: {
      sendToRenderer(channel, payload) { events.push({ channel, payload, at: Date.now() }) },
      postMessage(eventName, payload) { if (eventName === 'ipc:event') events.push({ channel: payload?.channel, payload: payload?.payload, at: Date.now() }) },
    },
  })
  const bridge = createBridgeClient(runtime, events)
  return { runtime, client: bridge, events, invoke: bridge.invoke, invokeEnvelope: bridge.invokeEnvelope }
}

export function fileSizes(dir) {
  const result = {}
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    try {
      const info = fs.statSync(full)
      if (!info.isFile()) continue
      result[name] = info.size
    } catch { /* ignore */ }
  }
  return result
}

export function dbSizeReport(projectPath) {
  const root = path.join(projectPath, '.ai-novel')
  const files = {}
  for (const base of ['project.db', 'knowledge.db']) {
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const name = `${base}${suffix}`
      const full = path.join(root, name)
      try {
        const info = fs.statSync(full)
        if (info.isFile()) files[name] = info.size
      } catch { /* absent */ }
    }
  }
  const projectDb = files['project.db'] ?? 0
  const knowledgeDb = files['knowledge.db'] ?? 0
  const wal = (files['project.db-wal'] ?? 0) + (files['knowledge.db-wal'] ?? 0)
  return {
    files,
    projectDbBytes: projectDb,
    projectDbWalBytes: files['project.db-wal'] ?? 0,
    projectDbShmBytes: files['project.db-shm'] ?? 0,
    knowledgeDbBytes: knowledgeDb,
    knowledgeDbWalBytes: files['knowledge.db-wal'] ?? 0,
    knowledgeDbShmBytes: files['knowledge.db-shm'] ?? 0,
    walBytes: wal,
    totalBytes: Object.values(files).reduce((sum, value) => sum + value, 0),
  }
}

export function removeDirSafe(dir) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
      return true
    } catch {
      // Windows can hold SQLite handles briefly
    }
  }
  return false
}
