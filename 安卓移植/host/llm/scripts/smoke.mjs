// P2-6a smoke：只用打包产物 dist/llm.mjs（不依赖 TS 源）对本地 mock 跑四协议流式 + 发现 + 连接测试。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LLMFactory, ModelDiscoveryService, testModelConnection } from '../dist/llm.mjs'
import { startMockServer, SLOW_TEXT, SLOW_CHUNKS } from '../support/mock-server.mjs'
import { USER_MESSAGES, collectStream, makeProfile } from '../support/helpers.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const checks = []
const server = await startMockServer()
const summary = { node: process.version, ranAt: new Date().toISOString(), protocols: {}, checks }

async function main() {
  for (const key of ['openai', 'openai-responses', 'anthropic', 'gemini']) {
    server.reset()
    server.setScenario('slow')
    const model = makeProfile(server.origin, key)
    const r = await collectStream(LLMFactory.getProvider(model), model, USER_MESSAGES)
    const ok = r.error === undefined && r.done && r.done.fullText === SLOW_TEXT && r.chunks.join('') === SLOW_TEXT && r.done.finishReason === 'stop'
    checks.push({ name: `stream:${key}`, ok })
    summary.protocols[key] = {
      chunks: r.chunks.length, expectedChunks: SLOW_CHUNKS.length,
      firstChunkMs: Math.round(r.chunkTimes[0] * 10) / 10, totalMs: Math.round(r.totalMs * 10) / 10,
      finishReason: r.done?.finishReason ?? null, error: r.error?.code ?? null,
    }
  }
  server.reset(); server.setScenario('slow')
  const conn = await testModelConnection(makeProfile(server.origin, 'openai'), 'auto', { timeoutMs: 5000 })
  checks.push({ name: 'connection:ok', ok: conn.success === true })
  server.reset(); server.setScenario('slow')
  const disc = await new ModelDiscoveryService({ timeoutMs: 2000 }).discoverModels(makeProfile(server.origin, 'openai'))
  checks.push({ name: 'discovery:ok', ok: disc.success === true && disc.models.length === 2 })
  server.reset(); server.setScenario('http-401')
  const err = await collectStream(LLMFactory.getProvider(makeProfile(server.origin, 'openai')), makeProfile(server.origin, 'openai'), USER_MESSAGES)
  checks.push({ name: 'error:401', ok: err.error?.code === 'LLM_AUTH_FAILED' })
  server.reset(); server.setScenario('slow')
  const ac = new AbortController()
  const cm = makeProfile(server.origin, 'gemini')
  const ab = await collectStream(LLMFactory.getProvider(cm), cm, USER_MESSAGES, { signal: ac.signal, onChunk: () => { if (!ac.signal.aborted) ac.abort() } })
  checks.push({ name: 'cancel:gemini', ok: ab.error?.code === 'LLM_CANCELLED' && !ab.done })
}

try {
  await main()
} catch (e) {
  checks.push({ name: 'smoke-exception', ok: false, error: String(e && e.stack || e) })
} finally {
  await server.close()
}
const passed = checks.filter((c) => c.ok).length
summary.passed = passed
summary.total = checks.length
summary.allPassed = passed === checks.length
fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true })
fs.writeFileSync(path.join(root, 'artifacts', 'smoke-result.json'), JSON.stringify(summary, null, 2) + '\n')
for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.error ? ' ' + c.error : ''}`)
for (const [k, v] of Object.entries(summary.protocols)) console.log(`  ${k}: chunks=${v.chunks} first=${v.firstChunkMs}ms total=${v.totalMs}ms finish=${v.finishReason} err=${v.error}`)
console.log(`smoke ${passed}/${checks.length}`)
if (!summary.allPassed) process.exit(1)
