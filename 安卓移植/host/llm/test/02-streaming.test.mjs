// P2-6a: four-protocol streaming + non-streaming against the local loopback mock server.
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { LLMFactory } from '../dist/llm.mjs'
import { startMockServer, SLOW_CHUNKS, SLOW_TEXT, REASONING_CHUNKS, REASONING_TEXT } from '../support/mock-server.mjs'
import { API_KEY, GEMINI_KEY, EXPECTED_USAGE, PROTOCOLS, USER_MESSAGES, collectStream, makeProfile, writeArtifact, round1 } from '../support/helpers.mjs'

const EXPECTED_EVIDENCE = {
  openai: { usage: EXPECTED_USAGE, reasoningTokens: 2, accounting: 'included-in-completion', totalIncludesReasoning: true, protocol: 'openai' },
  'openai-responses': { usage: EXPECTED_USAGE, reasoningTokens: 2, accounting: 'included-in-completion', totalIncludesReasoning: true, protocol: 'openai-responses' },
  anthropic: { usage: EXPECTED_USAGE, reasoningTokens: null, accounting: 'included-in-completion', totalIncludesReasoning: true, protocol: 'anthropic' },
  gemini: { usage: { promptTokens: 11, completionTokens: 17, totalTokens: 30 }, reasoningTokens: 2, accounting: 'separately-billed', totalIncludesReasoning: true, protocol: 'gemini' },
}

const EXPECTED_STREAM_BODY = {
  openai: (model) => ({ model: model.modelName, messages: USER_MESSAGES, max_tokens: 256, stream: true, temperature: 0.7, stream_options: { include_usage: true } }),
  'openai-responses': (model) => ({ model: model.modelName, input: [{ role: 'user', content: '写正文' }], max_output_tokens: 256, store: false, stream: true, instructions: '你是小说作者', temperature: 0.7 }),
  anthropic: (model) => ({ model: model.modelName, max_tokens: 256, messages: [{ role: 'user', content: '写正文' }], stream: true, temperature: 0.7, system: '你是小说作者' }),
  gemini: (model) => ({ contents: [{ role: 'user', parts: [{ text: '写正文' }] }], generationConfig: { maxOutputTokens: 256, temperature: 0.7 }, systemInstruction: { parts: [{ text: '你是小说作者' }] } }),
}

const EXPECTED_JSON_BODY = {
  openai: (model) => ({ model: model.modelName, messages: USER_MESSAGES, max_tokens: 256, stream: false, temperature: 0.7 }),
  'openai-responses': (model) => ({ model: model.modelName, input: [{ role: 'user', content: '写正文' }], max_output_tokens: 256, store: false, stream: false, instructions: '你是小说作者', temperature: 0.7 }),
  anthropic: (model) => ({ model: model.modelName, max_tokens: 256, messages: [{ role: 'user', content: '写正文' }], stream: false, temperature: 0.7, system: '你是小说作者' }),
  gemini: (model) => ({ contents: [{ role: 'user', parts: [{ text: '写正文' }] }], generationConfig: { maxOutputTokens: 256, temperature: 0.7 }, systemInstruction: { parts: [{ text: '你是小说作者' }] } }),
}

function assertRequestHeaders(meta, headers) {
  assert.equal(headers['content-type'], 'application/json')
  if (meta.key === 'openai' || meta.key === 'openai-responses') {
    assert.equal(headers.authorization, `Bearer ${API_KEY}`)
    assert.equal(headers['x-api-key'], undefined)
    assert.equal(headers['x-goog-api-key'], undefined)
  } else if (meta.key === 'anthropic') {
    assert.equal(headers['x-api-key'], API_KEY)
    assert.equal(headers.authorization, `Bearer ${API_KEY}`)
    assert.equal(headers['anthropic-version'], '2023-06-01')
    assert.equal(headers['x-goog-api-key'], undefined)
  } else {
    assert.equal(headers['x-goog-api-key'], GEMINI_KEY)
    assert.equal(headers.authorization, undefined)
    assert.equal(headers['x-api-key'], undefined)
  }
}

describe('P2-6a four-protocol streaming', () => {
  let server
  const metrics = { ranAt: new Date().toISOString(), node: process.version, protocols: {} }

  before(async () => { server = await startMockServer() })
  beforeEach(() => { server.reset() })
  after(async () => {
    await server.close()
    writeArtifact('stream-metrics.json', metrics)
  })

  for (const meta of PROTOCOLS) {
    describe(`${meta.key} (${meta.providerClass})`, () => {
      it('slow SSE stream: ordered Chinese chunks, timing, usage, finishReason and diagnostics', async () => {
        server.setScenario('slow')
        const model = makeProfile(server.origin, meta.key)
        const provider = LLMFactory.getProvider(model)
        const r = await collectStream(provider, model, USER_MESSAGES)

        assert.equal(r.error, undefined)
        assert.ok(r.done, 'onDone must be called')
        assert.deepEqual(r.chunks, SLOW_CHUNKS)
        assert.equal(r.chunks.join(''), SLOW_TEXT)
        assert.equal(r.done.fullText, SLOW_TEXT)
        assert.equal(r.done.finishReason, 'stop')
        assert.deepEqual(r.done.usage, EXPECTED_USAGE)
        assert.ok(r.usageEvidence.length >= 1)
        assert.deepEqual(r.usageEvidence.at(-1), EXPECTED_EVIDENCE[meta.key])
        assert.equal(r.reasoning.length, 0)

        // Incremental delivery timing (server delays: 110/150/230/120/180 ms).
        assert.equal(r.chunkTimes.length, SLOW_CHUNKS.length)
        assert.ok(r.chunkTimes[0] >= 60, `first chunk too early: ${r.chunkTimes[0]}ms`)
        for (let i = 1; i < r.chunkTimes.length; i += 1) {
          const gap = r.chunkTimes[i] - r.chunkTimes[i - 1]
          assert.ok(gap >= 50, `gap ${i} too small: ${round1(gap)}ms`)
        }
        assert.ok(r.done.atMs >= 600, `total too fast: ${r.done.atMs}ms`)
        assert.ok(r.done.atMs - r.chunkTimes[0] >= 450, 'chunks were not spaced out')
        assert.ok(r.done.atMs < 6000, `total too slow: ${r.done.atMs}ms`)

        // Transport diagnostics.
        assert.equal(r.diagnostics[0].phase, 'request')
        const d = r.finalDiagnostics
        assert.equal(d.phase, 'complete')
        assert.equal(d.endReason, 'completed')
        assert.equal(d.httpStatus, 200)
        assert.equal(d.errorCode, undefined)
        assert.ok(d.firstResponseMs !== null && d.lastResponseMs !== null && d.lastOutputMs !== null)
        assert.ok(d.visibleEvents >= SLOW_CHUNKS.length)
        assert.equal(d.reasoningEvents, 0)

        // Request line: URL, headers, JSON body.
        assert.equal(server.requests.length, 1)
        const record = server.requests[0]
        assert.equal(record.method, 'POST')
        assert.equal(record.path, meta.streamPath)
        assert.deepEqual(record.query, meta.key === 'gemini' ? { alt: 'sse' } : {})
        assertRequestHeaders(meta, record.headers)
        assert.deepEqual(record.body, EXPECTED_STREAM_BODY[meta.key](model))

        metrics.protocols[meta.key] = {
          ...(metrics.protocols[meta.key] ?? {}),
          stream: {
            firstChunkMs: round1(r.chunkTimes[0]),
            lastChunkMs: round1(r.chunkTimes.at(-1)),
            totalMs: round1(r.done.atMs),
            chunkTimesMs: r.chunkTimes.map((t) => round1(t)),
            chunkGapsMs: r.chunkTimes.slice(1).map((t, i) => round1(t - r.chunkTimes[i])),
            chunks: r.chunks,
            finishReason: r.done.finishReason,
            usage: r.done.usage,
            diagnostics: {
              firstResponseMs: d.firstResponseMs,
              lastResponseMs: d.lastResponseMs,
              lastOutputMs: d.lastOutputMs,
              elapsedMs: d.elapsedMs,
              visibleEvents: d.visibleEvents,
            },
            request: { method: record.method, path: record.path, query: record.query, bodyBytes: Buffer.byteLength(record.rawBody, 'utf8') },
          },
        }
      })

      it('non-streaming generate(): content, finishReason, usage and JSON request shape', async () => {
        server.setScenario('slow')
        const model = makeProfile(server.origin, meta.key)
        const provider = LLMFactory.getProvider(model)
        const started = performance.now()
        const res = await provider.generate(model, USER_MESSAGES, { temperature: 0.7, maxTokens: 256 })
        const elapsed = performance.now() - started
        assert.deepEqual(res, { success: true, content: SLOW_TEXT, finishReason: 'stop', usage: EXPECTED_USAGE })
        assert.equal(server.requests.length, 1)
        const record = server.requests[0]
        assert.equal(record.method, 'POST')
        assert.equal(record.path, meta.jsonPath)
        assert.deepEqual(record.query, {})
        assertRequestHeaders(meta, record.headers)
        assert.deepEqual(record.body, EXPECTED_JSON_BODY[meta.key](model))
        metrics.protocols[meta.key] = { ...(metrics.protocols[meta.key] ?? {}), generateMs: round1(elapsed) }
      })

      it('reasoning channel: think tags wrapped in chunks, onReasoning populated, done.fullText stripped', async () => {
        server.setScenario('reasoning')
        const model = makeProfile(server.origin, meta.key)
        const r = await collectStream(LLMFactory.getProvider(model), model, USER_MESSAGES)
        assert.equal(r.error, undefined)
        assert.equal(r.done.finishReason, 'stop')
        assert.equal(r.done.fullText, SLOW_TEXT)
        assert.deepEqual(r.done.usage, EXPECTED_USAGE)
        if (meta.key === 'anthropic') {
          // 上游 anthropic-provider 行为：非 visibleOnly 时 thinking_delta 直接包进 <think> 文本块（onChunk），不触发 onReasoning。
          assert.deepEqual(r.reasoning, [])
          assert.equal(r.finalDiagnostics.reasoningEvents, 0)
        } else {
          assert.deepEqual(r.reasoning, REASONING_CHUNKS)
          assert.equal(r.reasoning.join(''), REASONING_TEXT)
          assert.equal(r.finalDiagnostics.reasoningEvents, 2)
        }
        if (meta.key === 'gemini') {
          // Gemini delivers thought parts only through onReasoning; visible chunks never include think tags.
          assert.deepEqual(r.chunks, SLOW_CHUNKS)
        } else {
          assert.equal(r.chunks.join(''), `<think>\n${REASONING_TEXT}\n</think>\n\n${SLOW_TEXT}`)
        }
        assert.equal(r.finalDiagnostics.visibleEvents, SLOW_CHUNKS.length)
      })

      it('visibleOnly: no think tags or reasoning in chunks, onReasoning still fires, finalStarts stays empty', async () => {
        server.setScenario('reasoning')
        const model = makeProfile(server.origin, meta.key)
        const r = await collectStream(LLMFactory.getProvider(model), model, USER_MESSAGES, { visibleOnly: true })
        assert.equal(r.error, undefined)
        assert.deepEqual(r.chunks, SLOW_CHUNKS)
        assert.equal(r.chunks.join(''), SLOW_TEXT)
        assert.equal(r.done.fullText, SLOW_TEXT)
        assert.deepEqual(r.reasoning, REASONING_CHUNKS)
        assert.deepEqual(r.finalStarts, [])
        assert.deepEqual(r.done.usage, EXPECTED_USAGE)
      })
    })
  }
})
