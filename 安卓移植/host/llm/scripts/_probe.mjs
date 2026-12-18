import { LLMFactory, ModelDiscoveryService, testModelConnection } from '../dist/llm.mjs'
import { startMockServer } from '../support/mock-server.mjs'
import { USER_MESSAGES, collectStream, makeProfile } from '../support/helpers.mjs'
const server = await startMockServer()
const out = {}
// connection test success
server.reset(); server.setScenario('slow')
try { out.connOk = await testModelConnection(makeProfile(server.origin, 'openai'), 'auto', { timeoutMs: 5000 }) } catch (e) { out.connOkErr = String(e) }
// connection test 401
server.reset(); server.setScenario('http-401')
try { out.conn401 = await testModelConnection(makeProfile(server.origin, 'openai'), 'auto', { timeoutMs: 5000 }) } catch (e) { out.conn401Err = String(e) }
// discovery openai-compatible
server.reset(); server.setScenario('slow')
try { out.discovery = await new ModelDiscoveryService({ timeoutMs: 1500 }).discoverModels(makeProfile(server.origin, 'openai')) } catch (e) { out.discoveryErr = String(e) }
server.reset(); server.setScenario('models-401')
try { out.discovery401 = await new ModelDiscoveryService({ timeoutMs: 1500 }).discoverModels(makeProfile(server.origin, 'openai')) } catch (e) { out.discovery401Err = String(e) }
// error mapping openai
for (const sc of ['http-401','http-429','http-404','http-500','context-length','content-filter-http','finish-content-filter','destroy','truncate','stream-error']) {
  server.reset(); server.setScenario(sc, { status: 400 })
  try {
    const model = makeProfile(server.origin, 'openai')
    const r = await collectStream(LLMFactory.getProvider(model), model, USER_MESSAGES)
    out['err_' + sc] = { error: r.error && { code: r.error.code, content: String(r.error.content || '').slice(0, 80) }, done: r.done ? { finishReason: r.done.finishReason, len: r.done.fullText.length } : null, chunks: r.chunks.length }
  } catch (e) { out['err_' + sc] = { threw: String(e).slice(0, 160) } }
}
// abort openai
server.reset(); server.setScenario('slow')
{
  const ac = new AbortController()
  const model = makeProfile(server.origin, 'openai')
  const r = await collectStream(LLMFactory.getProvider(model), model, USER_MESSAGES, { signal: ac.signal, onChunk: () => { if (!ac.signal.aborted) ac.abort() } })
  out.abortOpenai = { chunks: r.chunks.length, error: r.error && { code: r.error.code }, done: !!r.done }
  try { await server.waitForClose(0, 1500); out.abortClosed = true } catch (e) { out.abortClosed = String(e).slice(0, 80) }
}
console.log(JSON.stringify(out, null, 1))
await server.close()
