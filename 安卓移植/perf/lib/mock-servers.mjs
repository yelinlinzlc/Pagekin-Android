// Deterministic loopback mock server (127.0.0.1, random port, no external network):
//   POST /v1/embeddings        deterministic hashed bag-of-Han-character vectors (configurable dimension)
//   POST /v1/chat/completions  OpenAI-compatible JSON + SSE streaming (configurable chunks/delays)
//   GET  /v1/models            model list
// Mirrors the mock endpoints used by P2-6b/P2-7b tests + device e2e (same protocol shapes).
import http from 'node:http'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function tokenize(text) {
  const tokens = []
  for (const match of String(text).toLowerCase().matchAll(/\p{Script=Han}|[a-z0-9]+/gu)) tokens.push(match[0])
  return tokens
}

function fnv1a(text) {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

export function embedText(text, dim) {
  const vec = new Array(dim).fill(0)
  for (const token of tokenize(text)) {
    const h = fnv1a(token)
    vec[h % dim] += 1
    vec[(h >>> 11) % dim] += 0.5
  }
  let norm = Math.sqrt(vec.reduce((sum, value) => sum + value * value, 0))
  if (norm === 0) norm = 1
  return vec.map((value) => value / norm)
}

function sse(payload) {
  return `data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`
}

export function splitChunks(text, parts) {
  const chars = Array.from(text)
  const chunks = []
  for (let i = 0; i < parts; i += 1) {
    const start = Math.floor((chars.length * i) / parts)
    const end = Math.floor((chars.length * (i + 1)) / parts)
    chunks.push(chars.slice(start, end).join(''))
  }
  return chunks
}

export async function startMockServers(options = {}) {
  let embedDim = options.embedDim ?? 64
  let streamConfig = { kind: 'complete', chunks: ['测试'], delayMs: 5, text: '测试' }
  const stats = {
    chatRequests: 0,
    embeddingRequests: 0,
    embedInputs: 0,
    embedRecords: [],
    chatRecords: [],
  }
  let lastChatRecord = null

  const server = http.createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      let body = null
      try { body = raw ? JSON.parse(raw) : null } catch { body = null }
      const pathname = String(req.url ?? '/').split('?')[0]
      void (async () => {
        try {
          if (req.method === 'GET' && /\/models$/.test(pathname)) {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({
              object: 'list',
              data: [
                { id: 'mock-writer', object: 'model', created: 1766000000, owned_by: 'mock' },
                { id: 'mock-embed', object: 'model', created: 1766000000, owned_by: 'mock' },
              ],
            }))
            return
          }
          if (req.method === 'POST' && /\/embeddings$/.test(pathname)) {
            const embedStartedAt = performance.now()
            const inputs = Array.isArray(body?.input) ? body.input : (typeof body?.input === 'string' ? [body.input] : [])
            stats.embeddingRequests += 1
            stats.embedInputs += inputs.length
            const dim = embedDim
            const model = String(body?.model || 'mock-embed')
            const data = inputs.map((text, index) => ({ object: 'embedding', index, embedding: embedText(text, dim) }))
            const payload = JSON.stringify({ object: 'list', data, model, usage: { prompt_tokens: inputs.length * 4, total_tokens: inputs.length * 4 } })
            stats.embedRecords.push({ count: inputs.length, dim, latencyMs: performance.now() - embedStartedAt })
            if (stats.embedRecords.length > 5000) stats.embedRecords.shift()
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(payload)
            return
          }
          if (req.method === 'POST' && /\/chat\/completions$/.test(pathname)) {
            const record = {
              index: stats.chatRequests,
              stream: body?.stream === true,
              model: body?.model ?? null,
              messages: body?.messages ?? [],
              chunksWritten: 0,
              bytesWritten: 0,
              clientClosedEarly: false,
              finished: false,
            }
            stats.chatRequests += 1
            stats.chatRecords.push(record)
            if (stats.chatRecords.length > 500) stats.chatRecords.shift()
            lastChatRecord = record
            const startedAt = Date.now()
            const config = streamConfig
            if (record.stream !== true) {
              record.finished = true
              record.latencyMs = Date.now() - startedAt
              res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({
                id: 'chatcmpl-mock', object: 'chat.completion', created: 1766000000, model: 'mock-writer',
                choices: [{ index: 0, message: { role: 'assistant', content: config.text }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 120, completion_tokens: 200, total_tokens: 320 },
              }))
              return
            }
            res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' })
            res.flushHeaders?.()
            const base = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 1766000000, model: 'mock-writer' }
            const frames = []
            frames.push({ delayMs: 0, data: sse({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }) })
            config.chunks.forEach((chunk, index) => {
              frames.push({ delayMs: index === 0 ? 0 : config.delayMs, data: sse({ ...base, choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }] }) })
            })
            frames.push({ delayMs: Math.min(5, config.delayMs), data: sse({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) })
            frames.push({ delayMs: 1, data: sse({ ...base, choices: [], usage: { prompt_tokens: 120, completion_tokens: 200, total_tokens: 320 } }) })
            frames.push({ delayMs: 0, data: 'data: [DONE]\n\n' })
            const onClose = () => {
              if (!record.finished && !res.writableEnded) record.clientClosedEarly = true
            }
            res.once('close', onClose)
            for (const frame of frames) {
              if (frame.delayMs) await sleep(frame.delayMs)
              if (res.destroyed || res.writableEnded) { record.clientClosedEarly = !record.finished; break }
              const buffer = Buffer.from(frame.data, 'utf8')
              res.write(buffer)
              record.chunksWritten += 1
              record.bytesWritten += buffer.length
            }
            if (!res.destroyed && !res.writableEnded) {
              record.finished = true
              res.end()
            }
            record.latencyMs = Date.now() - startedAt
            return
          }
          res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: { message: 'not found' } }))
        } catch (error) {
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ error: { message: String(error) } }))
          } else {
            try { res.end() } catch { /* ignore */ }
          }
        }
      })()
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    stats,
    get embedDim() { return embedDim },
    setEmbedDim(dim) { embedDim = dim },
    setStream({ chunks, delayMs, text }) {
      streamConfig = { kind: 'complete', chunks, delayMs, text: text ?? chunks.join('') }
    },
    get lastChatRecord() { return lastChatRecord },
    resetStats() {
      stats.chatRequests = 0
      stats.embeddingRequests = 0
      stats.embedInputs = 0
      stats.embedRecords.length = 0
      stats.chatRecords.length = 0
      lastChatRecord = null
    },
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}
