import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {
  createHostRuntime,
  createRendererClient,
  makeTempDataDir,
  rmDir,
} from '../scripts/test-helpers.mjs'

const dataDir = makeTempDataDir('pagekin-host-t05-')
let runtime

after(async () => {
  try { if (runtime && !runtime.closed) await runtime.close() } catch { /* ignore */ }
  rmDir(dataDir)
})

test('blocked global data migration: only startup + test channels are registered; startup:get-state reports blocked code', async () => {
  // legacySource nested inside userData (dataDir/ai-novel-writer) → upstream GLOBAL_ROOT_INTERSECTION → blocked.
  runtime = createHostRuntime({
    dataDir,
    legacySourceDir: path.join(dataDir, 'ai-novel-writer', 'nested-legacy'),
    consoleWarnings: false,
  })
  const info = await runtime.start()
  assert.equal(info.blockedCode, 'GLOBAL_DATA_BLOCKED')
  assert.equal(info.globalGeneration, null)
  assert.equal(info.paths.velaHome, null)
  assert.equal(info.channels.upstream, 3, 'only startup-controller channels are registered when global data is blocked')
  assert.deepEqual(info.channels.upstreamChannels, ['startup:appearance-ack', 'startup:get-state', 'startup:open-file-helper-guide'])
  assert.equal(info.channels.test, 23)
  assert.equal(info.channels.total, 26)

  const client = createRendererClient(runtime)
  // Window exists + trusted sender → upstream startup controller returns blocked with the mapped code.
  assert.deepEqual(await client.invoke('startup:get-state'), { state: 'blocked', code: 'GLOBAL_DATA_BLOCKED' })
  assert.equal(await client.invoke('startup:open-file-helper-guide', 'en-US'), true)

  // Channels that require ready global data are not registered at all (including P2-5a project/db/fs/unsaved-edits).
  for (const channel of ['config:get', 'config:set', 'prompt:load-global', 'writing-stats:read', 'window:notify-stage', 'llm:list-models',
    'dialog:select-folder', 'project:create', 'project:open', 'project:recent-list', 'db:project-core-get', 'db:blueprint-get-all',
    'db:draft-create', 'fs:read-json', 'unsaved-edits:read',
    'generation:prepare-draft-context', 'generation:begin', 'generation:execute', 'generation:cancel', 'generation:commit-draft',
    'character-proposal:stage', 'editor-inline:begin']) {
    const envelope = await client.invokeEnvelope(channel)
    assert.equal(envelope.error.code, 'UNKNOWN_CHANNEL', `${channel} should be unknown while blocked`)
  }

  // Adaptation channel createProject is still registered, but refuses because global data is not ready.
  assert.equal(runtime.router.hasChannel('host:create-project'), true)
  const create = await client.invokeEnvelope('host:create-project', { name: 'blocked' })
  assert.equal(create.error.message, 'IPC_HANDLER_FAILED') // sanitized GLOBAL_DATA_NOT_READY

  // ping works without global data.
  const ping = await client.invoke('host:ping')
  assert.equal(ping.ok, true)
  assert.equal(ping.dataDir, dataDir)
})
