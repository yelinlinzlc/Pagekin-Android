// Fresh-process module load probe: measures import time + post-import RSS/heap for the snapshot bundle.
// Usage: node module-probe.mjs <bundle-path>
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import fs from 'node:fs'

const bundlePath = process.argv[2]
if (!bundlePath) {
  console.error('usage: node module-probe.mjs <bundle-path>')
  process.exit(2)
}
const before = process.memoryUsage()
const t0 = performance.now()
const mod = await import(pathToFileURL(bundlePath).href)
const importMs = performance.now() - t0
const after = process.memoryUsage()
const bytes = fs.readFileSync(bundlePath)
const sha256 = createHash('sha256').update(bytes).digest('hex')
const exportsList = Object.keys(mod).sort()
process.stdout.write(JSON.stringify({
  bundlePath,
  bundleBytes: bytes.length,
  bundleSha256: sha256,
  node: process.version,
  sqlite: process.versions.sqlite ?? null,
  importMs: Math.round(importMs * 1000) / 1000,
  rssBeforeMB: Math.round((before.rss / 1048576) * 100) / 100,
  rssAfterMB: Math.round((after.rss / 1048576) * 100) / 100,
  heapUsedAfterMB: Math.round((after.heapUsed / 1048576) * 100) / 100,
  externalAfterMB: Math.round((after.external / 1048576) * 100) / 100,
  exportCount: exportsList.length,
  exports: exportsList,
}) + '\n')
