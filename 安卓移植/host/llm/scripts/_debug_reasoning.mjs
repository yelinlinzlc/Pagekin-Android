import { LLMFactory } from '../dist/llm.mjs'
import { startMockServer } from '../support/mock-server.mjs'
import { USER_MESSAGES, collectStream, makeProfile } from '../support/helpers.mjs'
const server = await startMockServer()
server.setScenario('reasoning')
const model = makeProfile(server.origin, 'anthropic')
const r = await collectStream(LLMFactory.getProvider(model), model, USER_MESSAGES)
console.log(JSON.stringify({ reasoning: r.reasoning, chunks: r.chunks, diagnostics: r.finalDiagnostics }, null, 1))
await server.close()
