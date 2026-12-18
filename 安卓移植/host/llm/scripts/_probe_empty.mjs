import { ModelDiscoveryService } from '../dist/llm.mjs'
import { startMockServer } from '../support/mock-server.mjs'
import { makeProfile } from '../support/helpers.mjs'
const server = await startMockServer()
server.setScenario('models-empty')
const res = await new ModelDiscoveryService({ timeoutMs: 2000 }).discoverModels(makeProfile(server.origin, 'openai'))
console.log(JSON.stringify(res))
await server.close()
