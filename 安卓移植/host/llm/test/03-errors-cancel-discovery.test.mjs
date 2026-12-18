// P2-6a: 错误映射、取消、连接测试与模型发现（全部走本地回环 mock，不访问外网）。
import { describe, it, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { LLMFactory, ModelDiscoveryService, testModelConnection } from '../dist/llm.mjs'
import { startMockServer, SLOW_CHUNKS } from '../support/mock-server.mjs'
import { USER_MESSAGES, collectStream, makeProfile, writeArtifact } from '../support/helpers.mjs'

const results = { ranAt: new Date().toISOString(), node: process.version, cases: {} }

describe('P2-6a error mapping / cancel / connection test / model discovery', () => {
  let server
  before(async () => { server = await startMockServer() })
  beforeEach(() => { server.reset() })
  after(async () => { await server.close(); writeArtifact('errors-cancel-discovery-results.json', results) })

  describe('error mapping (openai protocol, mock scenarios)', () => {
    const cases = [
      ['http-401', 'LLM_AUTH_FAILED', null],
      ['http-429', 'LLM_REQUEST_FAILED', null],
      ['http-404', 'LLM_REQUEST_FAILED', null],
      ['http-500', 'LLM_REQUEST_FAILED', null],
      ['context-length', 'LLM_CONTEXT_LENGTH_EXCEEDED', null],
      ['content-filter-http', 'LLM_CONTENT_FILTERED', null],
      ['finish-content-filter', null, 'content_filter'],
      ['destroy', 'LLM_STREAM_INCOMPLETE', null],
      ['truncate', 'LLM_STREAM_INCOMPLETE', null],
      ['stream-error', 'LLM_STREAM_INCOMPLETE', null],
    ]
    for (const [scenario, expectedCode, expectedFinish] of cases) {
      it(`${scenario} -> ${expectedCode ?? 'finishReason=' + expectedFinish}`, async () => {
        server.setScenario(scenario, { status: 400 })
        const model = makeProfile(server.origin, 'openai')
        const r = await collectStream(LLMFactory.getProvider(model), model, USER_MESSAGES)
        if (expectedCode) {
          assert.ok(r.error, `${scenario} should call onError`)
          assert.equal(r.error.code, expectedCode)
          assert.equal(r.done, undefined)
        } else {
          assert.ok(r.done, `${scenario} should call onDone`)
          assert.equal(r.done.finishReason, expectedFinish)
        }
        results.cases[`error:${scenario}`] = {
          errorCode: r.error?.code ?? null,
          finishReason: r.done?.finishReason ?? null,
          chunks: r.chunks.length,
          passed: true,
        }
      })
    }
  })

  describe('cancellation via AbortSignal', () => {
    for (const key of ['openai', 'openai-responses', 'anthropic', 'gemini']) {
      it(`${key}: abort after first visible chunk stops stream and closes mock connection`, async () => {
        server.setScenario('slow')
        const model = makeProfile(server.origin, key)
        const controller = new AbortController()
        const r = await collectStream(LLMFactory.getProvider(model), model, USER_MESSAGES, {
          signal: controller.signal,
          onChunk: () => { if (!controller.signal.aborted) controller.abort() },
        })
        assert.ok(r.chunks.length >= 1 && r.chunks.length < SLOW_CHUNKS.length, `unexpected chunk count ${r.chunks.length}`)
        assert.equal(r.done, undefined)
        assert.ok(r.error, 'abort should call onError')
        assert.equal(r.error.code, 'LLM_CANCELLED')
        await server.waitForClose(0, 2000)
        results.cases[`cancel:${key}`] = { chunks: r.chunks.length, errorCode: r.error.code, closed: true, passed: true }
      })
    }
  })

  describe('connection test (host wrapper testModelConnection)', () => {
    it('success on slow mock', async () => {
      server.setScenario('slow')
      const res = await testModelConnection(makeProfile(server.origin, 'openai'), 'auto', { timeoutMs: 5000 })
      assert.equal(res.success, true)
      assert.ok(res.request && res.request.url.includes('/v1/chat/completions'))
      results.cases['connection:ok'] = { success: res.success, elapsedMs: res.elapsedMs, passed: true }
    })
    it('401 maps to LLM_CONNECTION_TEST_FAILED with keyRejected note', async () => {
      server.setScenario('http-401')
      const res = await testModelConnection(makeProfile(server.origin, 'openai'), 'auto', { timeoutMs: 5000 })
      assert.equal(res.success, false)
      assert.equal(res.failure.code, 'LLM_CONNECTION_TEST_FAILED')
      assert.equal(res.failure.note?.key, 'error.connectionTestKeyRejected')
      assert.equal(res.request?.status, 401)
      results.cases['connection:401'] = { success: res.success, failureCode: res.failure.code, note: res.failure.note?.key, status: res.request?.status, passed: true }
    })
  })

  describe('model discovery (ModelDiscoveryService)', () => {
    it('discovers models from OpenAI-compatible /v1/models', async () => {
      server.setScenario('slow')
      const res = await new ModelDiscoveryService({ timeoutMs: 2000 }).discoverModels(makeProfile(server.origin, 'openai'))
      assert.equal(res.success, true)
      const ids = res.models.map((m) => m.id)
      assert.ok(ids.includes('mock-gpt'))
      assert.ok(ids.includes('qwen3:14b'))
      results.cases['discovery:openai-compatible'] = { success: true, models: ids, passed: true }
    })
    it('401 maps to auth failure', async () => {
      server.setScenario('models-401')
      const res = await new ModelDiscoveryService({ timeoutMs: 2000 }).discoverModels(makeProfile(server.origin, 'openai'))
      assert.equal(res.success, false)
      assert.equal(res.reason, 'auth')
      results.cases['discovery:401'] = { success: false, reason: res.reason, passed: true }
    })
    it('empty list maps to no_models failure', async () => {
      server.setScenario('models-empty')
      const res = await new ModelDiscoveryService({ timeoutMs: 2000 }).discoverModels(makeProfile(server.origin, 'openai'))
      assert.equal(res.success, false)
      assert.equal(res.reason, 'no_models')
      results.cases['discovery:empty'] = { success: false, reason: res.reason, passed: true }
    })
  })
})
