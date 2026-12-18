// Lightweight benchmark for @pagekin/host-import: synthetic 120-chapter EPUB (~1 MB of Chinese text) and a
// 200-chapter UTF-8 TXT, 3 rounds each (median/min/max). Writes artifacts/bench.json.

import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildLargeEpub } from '../test/helpers.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const api = await import(pathToFileURL(path.join(root, 'dist', 'pagekin-import.mjs')).href)
const upstream = await import(pathToFileURL(path.join(root, 'artifacts', 'upstream-epub-extraction.mjs')).href)

const ROUNDS = 3

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

async function measure(fn) {
  const times = []
  let result
  for (let round = 0; round < ROUNDS; round++) {
    const started = performance.now()
    result = await fn()
    times.push(performance.now() - started)
  }
  return {
    medianMs: Number(median(times).toFixed(3)),
    minMs: Number(Math.min(...times).toFixed(3)),
    maxMs: Number(Math.max(...times).toFixed(3)),
    roundsMs: times.map(t => Number(t.toFixed(3))),
    result,
  }
}

const epubBuffer = buildLargeEpub(120, 8, true)
const txtChapters = []
for (let index = 1; index <= 200; index++) {
  txtChapters.push(`第${index}章 长安夜话${index}`)
  for (let p = 1; p <= 6; p++) {
    txtChapters.push(`第${index}章第${p}段：雨落在长安城的青石板上，灯笼在风里轻轻摇晃，旧镜映出远行人的影子，她说：“这一段路，终究要自己走完。”`)
  }
  txtChapters.push('')
}
const txtText = txtChapters.join('\n')
const txtBuffer = Buffer.from(txtText, 'utf8')

const epubExtract = await measure(() => api.extractEpub({ buffer: epubBuffer, fileName: 'bench.epub' }))
const epubRaw = await measure(() => api.extractEpub({ buffer: epubBuffer, fileName: 'bench.epub', splitEmbeddedHeadings: false, decodeExtraEntities: false }))
const epubInspect = await measure(() => api.inspectFile({ buffer: epubBuffer, fileName: 'bench.epub' }))
const upstreamExtract = await measure(() => upstream.extractEpubChapters(epubBuffer))
const textParse = await measure(() => api.parsePlainText({ text: txtText, fileName: 'bench.txt' }))
const bufferParse = await measure(() => api.parsePlainText({ buffer: txtBuffer, fileName: 'bench.txt' }))
const textInspect = await measure(() => api.inspectFile({ buffer: txtBuffer, fileName: 'bench.txt' }))

const report = {
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: process.platform,
  rounds: ROUNDS,
  fixtures: {
    epub: {
      archiveBytes: epubBuffer.length,
      chapters: epubExtract.result.chapterCount,
      tocEntries: epubExtract.result.toc.length,
      totalWords: epubExtract.result.totalWords,
      contentBytes: epubExtract.result.contentBytes,
      spineCount: epubExtract.result.spineCount,
    },
    txt: {
      sourceBytes: txtBuffer.length,
      chapters: textParse.result.chapterCount,
      totalWords: textParse.result.totalWords,
      contentBytes: textParse.result.contentBytes,
      encoding: textParse.result.encoding.encoding,
    },
  },
  timings: {
    extractEpub: { medianMs: epubExtract.medianMs, minMs: epubExtract.minMs, maxMs: epubExtract.maxMs, roundsMs: epubExtract.roundsMs },
    extractEpubRawParity: { medianMs: epubRaw.medianMs, minMs: epubRaw.minMs, maxMs: epubRaw.maxMs, roundsMs: epubRaw.roundsMs },
    inspectFileEpub: { medianMs: epubInspect.medianMs, minMs: epubInspect.minMs, maxMs: epubInspect.maxMs, roundsMs: epubInspect.roundsMs },
    upstreamExtractEpubChapters: { medianMs: upstreamExtract.medianMs, minMs: upstreamExtract.minMs, maxMs: upstreamExtract.maxMs, roundsMs: upstreamExtract.roundsMs },
    parsePlainTextString: { medianMs: textParse.medianMs, minMs: textParse.minMs, maxMs: textParse.maxMs, roundsMs: textParse.roundsMs },
    parsePlainTextBuffer: { medianMs: bufferParse.medianMs, minMs: bufferParse.minMs, maxMs: bufferParse.maxMs, roundsMs: bufferParse.roundsMs },
    inspectFileText: { medianMs: textInspect.medianMs, minMs: textInspect.minMs, maxMs: textInspect.maxMs, roundsMs: textInspect.roundsMs },
  },
  bundle: {
    bytes: fs.statSync(path.join(root, 'dist', 'pagekin-import.mjs')).size,
    oracleBytes: fs.statSync(path.join(root, 'artifacts', 'upstream-epub-extraction.mjs')).size,
  },
}
fs.writeFileSync(path.join(root, 'artifacts', 'bench.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
console.log(`EPUB fixture: ${epubBuffer.length} B, ${report.fixtures.epub.chapters} chapters, ${report.fixtures.epub.totalWords} words, ${report.fixtures.epub.contentBytes} content bytes`)
console.log(`TXT fixture: ${txtBuffer.length} B, ${report.fixtures.txt.chapters} chapters, ${report.fixtures.txt.totalWords} words`)
for (const [name, t] of Object.entries(report.timings)) {
  console.log(`${name.padEnd(28)} median ${String(t.medianMs).padStart(8)} ms  (min ${t.minMs} / max ${t.maxMs})`)
}
