// Small statistics helpers for the P4-10 host performance benchmark.

export function percentile(sortedOrRaw, p) {
  const values = [...sortedOrRaw].sort((a, b) => a - b)
  if (values.length === 0) return null
  if (values.length === 1) return round(values[0])
  const rank = (p / 100) * (values.length - 1)
  const lo = Math.floor(rank)
  const hi = Math.ceil(rank)
  const value = values[lo] + (values[hi] - values[lo]) * (rank - lo)
  return round(value)
}

export function round(value, digits = 3) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function summarize(samples) {
  const values = samples.filter((value) => typeof value === 'number' && Number.isFinite(value))
  if (values.length === 0) return { n: 0, p50: null, p95: null, max: null, min: null, mean: null, total: 0 }
  const sorted = [...values].sort((a, b) => a - b)
  const total = values.reduce((sum, value) => sum + value, 0)
  return {
    n: values.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: round(sorted[sorted.length - 1]),
    min: round(sorted[0]),
    mean: round(total / values.length),
    total: round(total),
  }
}

export function summarizeMs(samples) {
  return summarize(samples)
}

export function bytesToMB(bytes) {
  return round(bytes / (1024 * 1024), 2)
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return 'n/a'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

export function memorySnapshot() {
  const usage = process.memoryUsage()
  return {
    rssBytes: usage.rss,
    rssMB: bytesToMB(usage.rss),
    heapTotalMB: bytesToMB(usage.heapTotal),
    heapUsedMB: bytesToMB(usage.heapUsed),
    externalMB: bytesToMB(usage.external),
    arrayBuffersMB: bytesToMB(usage.arrayBuffers),
  }
}

/** Samples process.memoryUsage() with a timer; tracks peak RSS/heap. */
export function startMemoryMonitor(intervalMs = 40) {
  const start = memorySnapshot()
  const peak = { rssBytes: start.rssBytes, heapUsedBytes: 0, externalBytes: 0, arrayBuffersBytes: 0 }
  peak.heapUsedBytes = Math.round(start.heapUsedMB * 1024 * 1024)
  peak.externalBytes = Math.round(start.externalMB * 1024 * 1024)
  peak.arrayBuffersBytes = Math.round(start.arrayBuffersMB * 1024 * 1024)
  const usage0 = process.memoryUsage()
  peak.heapUsedBytes = usage0.heapUsed
  peak.externalBytes = usage0.external
  peak.arrayBuffersBytes = usage0.arrayBuffers
  const timer = setInterval(() => {
    const usage = process.memoryUsage()
    if (usage.rss > peak.rssBytes) peak.rssBytes = usage.rss
    if (usage.heapUsed > peak.heapUsedBytes) peak.heapUsedBytes = usage.heapUsed
    if (usage.external > peak.externalBytes) peak.externalBytes = usage.external
    if (usage.arrayBuffers > peak.arrayBuffersBytes) peak.arrayBuffersBytes = usage.arrayBuffers
  }, intervalMs)
  timer.unref?.()
  return {
    start,
    sample() {
      const usage = process.memoryUsage()
      if (usage.rss > peak.rssBytes) peak.rssBytes = usage.rss
      if (usage.heapUsed > peak.heapUsedBytes) peak.heapUsedBytes = usage.heapUsed
      if (usage.external > peak.externalBytes) peak.externalBytes = usage.external
      if (usage.arrayBuffers > peak.arrayBuffersBytes) peak.arrayBuffersBytes = usage.arrayBuffers
      return memorySnapshot()
    },
    stop() {
      clearInterval(timer)
      this.sample()
      return {
        start,
        peak: {
          rssBytes: peak.rssBytes,
          rssMB: bytesToMB(peak.rssBytes),
          heapUsedMB: bytesToMB(peak.heapUsedBytes),
          externalMB: bytesToMB(peak.externalBytes),
          arrayBuffersMB: bytesToMB(peak.arrayBuffersBytes),
        },
        end: memorySnapshot(),
      }
    },
  }
}

/** Runs fn `iterations` times, collecting timing and optional metadata. */
export async function measure(iterations, fn) {
  const samples = []
  const metas = []
  for (let index = 0; index < iterations; index += 1) {
    const started = performance.now()
    const value = await fn(index)
    const elapsed = performance.now() - started
    samples.push(elapsed)
    if (value && typeof value === 'object' && value.__meta !== undefined) metas.push(value.__meta)
  }
  return { ...summarize(samples), samples: samples.map((value) => round(value)), metas }
}

export function nowMs() {
  return performance.now()
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
