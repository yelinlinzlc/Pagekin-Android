// Shared helpers for host/llm tests (kept outside test/ so `node --test test/` only runs *.test.mjs).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LLMFactory } from '../dist/llm.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const projectRoot = path.resolve(here, '..')
export const artifactsDir = path.join(projectRoot, 'artifacts')

export const API_KEY = 'sk-local-test-key-1234567890'
export const GEMINI_KEY = 'AIzaSyMockLocalTestKey1234567890abcdefg'
export const EXPECTED_USAGE = { promptTokens: 11, completionTokens: 19, totalTokens: 30 }
export const USER_MESSAGES = [
  { role: 'system', content: '你是小说作者' },
  { role: 'user', content: '写正文' },
]

export const PROTOCOLS = [
  {
    key: 'openai', protocol: 'openai', provider: 'custom', modelName: 'mock-gpt', providerClass: 'OpenAIProvider',
    baseUrl: (origin) => `${origin}/v1`,
    streamPath: '/v1/chat/completions', jsonPath: '/v1/chat/completions',
  },
  {
    key: 'openai-responses', protocol: 'openai-responses', provider: 'custom', modelName: 'mock-gpt', providerClass: 'OpenAIResponsesProvider',
    baseUrl: (origin) => `${origin}/v1`,
    streamPath: '/v1/responses', jsonPath: '/v1/responses',
  },
  {
    key: 'anthropic', protocol: 'anthropic', provider: 'bigmodel-anthropic', modelName: 'mock-claude', providerClass: 'AnthropicProvider',
    baseUrl: (origin) => `${origin}/api/anthropic`,
    streamPath: '/api/anthropic/v1/messages', jsonPath: '/api/anthropic/v1/messages',
  },
  {
    key: 'gemini', protocol: 'gemini', provider: 'gemini', modelName: 'gemini-mock-pro', providerClass: 'GeminiProvider',
    baseUrl: (origin) => origin,
    streamPath: '/v1beta/models/gemini-mock-pro:streamGenerateContent', jsonPath: '/v1beta/models/gemini-mock-pro:generateContent',
  },
]

export function protocolMeta(key) {
  const meta = PROTOCOLS.find((item) => item.key === key)
  if (!meta) throw new Error(`unknown protocol fixture: ${key}`)
  return meta
}

export function makeProfile(origin, protocolKey, overrides = {}) {
  const meta = protocolMeta(protocolKey)
  return {
    id: `mock-${meta.key}`,
    name: `Mock ${meta.key}`,
    provider: meta.provider,
    protocol: meta.protocol,
    modelName: meta.modelName,
    apiKey: meta.key === 'gemini' ? GEMINI_KEY : API_KEY,
    baseUrl: meta.baseUrl(origin),
    temperature: 0.7,
    maxTokens: 4096,
    purposes: ['generation'],
    ...overrides,
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function round1(value) {
  return Math.round(value * 10) / 10
}

/** Runs provider.generateStream and records every callback, its timestamp and final diagnostics. */
export async function collectStream(provider, model, messages = USER_MESSAGES, options = {}) {
  const controller = options.signal ? null : new AbortController()
  const signal = options.signal ?? controller.signal
  const started = performance.now()
  const chunks = []
  const chunkTimes = []
  const reasoning = []
  const usageEvidence = []
  const diagnostics = []
  const finalStarts = []
  const contextWindows = []
  let done
  let error
  const opts = {
    temperature: 0.7,
    maxTokens: 256,
    ...options,
    signal,
    onChunk(chunk) { chunks.push(chunk); chunkTimes.push(performance.now() - started); options.onChunk?.(chunk) },
    onReasoning(chunk) { reasoning.push(chunk); options.onReasoning?.(chunk) },
    onUsageEvidence(evidence) { usageEvidence.push(evidence); options.onUsageEvidence?.(evidence) },
    onDiagnostics(value) { diagnostics.push(value); options.onDiagnostics?.(value) },
    onContextWindow(tokens) { contextWindows.push(tokens); options.onContextWindow?.(tokens) },
    onFinalStart(offset) { finalStarts.push(offset); options.onFinalStart?.(offset) },
    onDone(fullText, usage, finishReason) {
      done = { fullText, usage, finishReason, atMs: performance.now() - started }
      options.onDone?.(fullText, usage, finishReason)
    },
    onError(code, content, usage) {
      error = { code, content, usage, atMs: performance.now() - started }
      options.onError?.(code, content, usage)
    },
  }
  await provider.generateStream(model, messages, opts)
  return {
    chunks, chunkTimes, reasoning, usageEvidence, diagnostics, finalStarts, contextWindows,
    done, error, totalMs: performance.now() - started, finalDiagnostics: diagnostics.at(-1),
  }
}

export function writeArtifact(name, value) {
  fs.mkdirSync(artifactsDir, { recursive: true })
  fs.writeFileSync(path.join(artifactsDir, name), `${JSON.stringify(value, null, 2)}\n`)
}
