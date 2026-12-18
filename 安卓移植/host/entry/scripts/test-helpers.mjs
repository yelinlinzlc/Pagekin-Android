// Shared helpers for host/entry node --test files (kept outside test/ so `node --test test/` only runs *.test.mjs).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// P2-12/P2-13: local node --test suites are an explicit test environment: enable the 23 host:* test/adaptation
// channels and the deterministic test keystore (production defaults are fail-closed: 0 test channels, no keystore).
process.env.PAGEKIN_TEST_CHANNELS = process.env.PAGEKIN_TEST_CHANNELS ?? '1'
process.env.PAGEKIN_ALLOW_TEST_KEYSTORE = process.env.PAGEKIN_ALLOW_TEST_KEYSTORE ?? '1'

export const entryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const distBundle = path.join(entryRoot, 'dist', 'pagekin-host.mjs')
export { createHostRuntime, createRendererClient } from '../dist/pagekin-host.mjs'

export function makeTempDataDir(prefix = 'pagekin-host-entry-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

export function rmDir(dir) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 })
      return
    } catch {
      // Windows can briefly hold WAL/SQLite handles; retry once more.
    }
  }
}

export function createRecordingTransport() {
  const events = []
  const results = []
  const rawPosts = []
  const transport = {
    sendToRenderer(channel, payload) { events.push({ channel, payload }) },
    sendResult(result) { results.push(result) },
    postMessage(eventName, payload) { rawPosts.push({ eventName, payload }) },
  }
  return { transport, events, results, rawPosts }
}

export async function loadBundle() {
  return await import('../dist/pagekin-host.mjs')
}
