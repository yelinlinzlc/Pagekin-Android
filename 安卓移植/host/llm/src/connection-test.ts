// Host-side equivalent of upstream `electron/controllers/llm-controller.ts` `llm:test-connection`
// (generation branch), minus the Electron IPC/i18n/config persistence layers.
// Upstream controller cannot be bundled as-is into host/llm because it imports ipc-handlers, rerank,
// embedding, config storage and model-execution leases. This wrapper keeps the exact same decision
// logic and returns i18n note keys (same keys connectionAdvice / llm-controller use) for the host entry
// to pass through to the renderer.
import { LLMFactory } from '@upstream/electron/llm/llm-factory'
import type { LLMResponse } from '@upstream/electron/llm/provider.interface'
import { connectionAdvice } from '@upstream/electron/llm/connection-advice'
import { shownRequestUrl } from '@upstream/electron/llm/provider-http-failure'
import { resolveGenerationParameters } from '@upstream/electron/llm/generation-parameter-policy'
import type { LLMRequest, ModelProfile } from '@upstream/src/shared/ipc-channels'
import { failureCode } from '@upstream/src/shared/failure'
import { connectionFailureCode } from '@upstream/src/shared/connection-failure'
import { MODEL_ENDPOINT_INVALID } from '@upstream/src/shared/model-url'
import { isLocalModelEndpoint, modelHost } from '@upstream/src/shared/provider-presets'
import { networkProxyInUse, proxyFailureCode } from '@upstream/electron/network-proxy'

export const CONNECTION_TEST_MAX_TOKENS = 1024
export const LOCAL_CONNECTION_TEST_TIMEOUT_MS = 120_000
export const CLOUD_CONNECTION_TEST_TIMEOUT_MS = 30_000
export const CONNECTION_TEST_FAILED = 'LLM_CONNECTION_TEST_FAILED'

const CLOUD_UNREACHABLE = new Set(['CONNECTION_TIMED_OUT', 'CONNECTION_HOST_NOT_FOUND', 'CONNECTION_INTERRUPTED', 'CONNECTION_REFUSED'])
const CONNECTION_TEST_MESSAGES = [{ role: 'user', content: 'Say "hello" and nothing else.' }]

export interface HostWireNote {
  key: string
  params?: Record<string, number | string>
}

export interface HostWireFailure {
  code: string
  note?: HostWireNote
}

export interface HostConnectionTestRequest {
  url: string
  status?: number
  body?: string
}

export type HostConnectionTestResult =
  | { success: true; thinkingOnly?: true; failure?: undefined; request?: HostConnectionTestRequest; suggestProxy?: undefined; elapsedMs: number }
  | { success: false; thinkingOnly?: undefined; failure: HostWireFailure; request?: HostConnectionTestRequest; suggestProxy?: true; elapsedMs: number }

export function resolveConnectionTestTimeoutMs(model: Pick<ModelProfile, 'provider' | 'baseUrl'>): number {
  return isLocalModelEndpoint(model) ? LOCAL_CONNECTION_TEST_TIMEOUT_MS : CLOUD_CONNECTION_TEST_TIMEOUT_MS
}

function proxySuggestion(model: Pick<ModelProfile, 'baseUrl'>, connectionFailure: string | undefined): { suggestProxy?: true } {
  return connectionFailure && CLOUD_UNREACHABLE.has(connectionFailure) && !networkProxyInUse() && modelHost(model.baseUrl) === null
    ? { suggestProxy: true } : {}
}

function requestShown(model: ModelProfile, reply?: LLMResponse['httpFailure']): { request?: HostConnectionTestRequest } {
  try {
    return { request: { url: shownRequestUrl(LLMFactory.getProvider(model).requestUrl(model), model), ...reply } }
  } catch {
    return {}
  }
}

function testFailure(note: HostWireNote): HostWireFailure {
  return { code: CONNECTION_TEST_FAILED, note }
}

function errorCodeOf(error: unknown): string | undefined {
  const direct = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  const fromObject = failureCode(direct) ?? failureCode(error)
  if (fromObject) return fromObject
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : undefined
  return message ? failureCode(message) : undefined
}

function connectionTestFailure(error: unknown, model: ModelProfile): { failure: HostWireFailure; suggestProxy?: true } {
  const fromCode = errorCodeOf(error)
  if (fromCode === MODEL_ENDPOINT_INVALID) return { failure: testFailure({ key: 'error.connectionTestAddressNotFound' }) }
  const proxyFailure = proxyFailureCode(error)
  const connectionFailure = connectionFailureCode(error)
  const code = fromCode ?? proxyFailure ?? connectionFailure
  return {
    failure: code ? { code } : { code: CONNECTION_TEST_FAILED },
    ...proxySuggestion(model, connectionFailure),
  }
}

function providerConnectionFailure(response: Extract<LLMResponse, { success: false }>, model: ModelProfile): { failure: HostWireFailure; suggestProxy?: true; status?: number } {
  if (response.error === 'LLM_REQUEST_FAILED' && response.httpFailure) {
    return { failure: testFailure({ key: connectionAdvice(response.httpFailure), params: { status: response.httpFailure.status } }) }
  }
  if (response.error === 'LLM_RESPONSE_EMPTY' && response.httpFailure) {
    return { failure: testFailure({ key: 'error.connectionTestEmptyReply', params: { status: response.httpFailure.status } }) }
  }
  if (response.error === 'LLM_RESPONSE_INCOMPLETE') {
    return { failure: testFailure({ key: 'error.modelResponseIncomplete', params: { finishReason: response.finishReason } }) }
  }
  const known = failureCode(response.error)
  if (known) return { failure: { code: known }, ...proxySuggestion(model, response.error) }
  return { failure: { code: CONNECTION_TEST_FAILED } }
}

export interface HostConnectionTestOptions {
  timeoutMs?: number
  temperature?: number
  maxTokens?: number
}

/**
 * Sends one small non-streaming generation request ("Say hello") to verify URL, key, model name and
 * protocol compatibility. Mirrors llm-controller's `llm:test-connection` generation branch:
 * - timeout: 120s for local endpoints, 30s for cloud endpoints (override with options.timeoutMs for tests)
 * - request parameters resolved through upstream `resolveGenerationParameters` (maxTokens capped at 1024)
 * - HTTP failures mapped through upstream `connectionAdvice` (returns i18n note keys, no rendering here)
 * - `length` + `thinking` before any visible text is reported as `{ success: true, thinkingOnly: true }`
 */
export async function testModelConnection(
  model: ModelProfile,
  creativeStrategy: LLMRequest['creativeStrategy'] = 'auto',
  options: HostConnectionTestOptions = {},
): Promise<HostConnectionTestResult> {
  const started = performance.now()
  const elapsed = () => Math.max(0, Math.round(performance.now() - started))
  const timeoutMs = options.timeoutMs ?? resolveConnectionTestTimeoutMs(model)
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), timeoutMs)
  const timedOut = (): HostConnectionTestResult => ({
    success: false,
    failure: testFailure({ key: 'error.connectionTestTimeout', params: { seconds: timeoutMs / 1000 } }),
    ...requestShown(model),
    ...proxySuggestion(model, 'CONNECTION_TIMED_OUT'),
    elapsedMs: elapsed(),
  })
  try {
    const provider = LLMFactory.getProvider(model)
    const resolved = resolveGenerationParameters(model, {
      maxTokens: options.maxTokens ?? CONNECTION_TEST_MAX_TOKENS,
      reasoningStage: 'general',
      creativeStrategy,
    })
    const res = await provider.generate(model, CONNECTION_TEST_MESSAGES, {
      ...resolved,
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      signal: deadline.signal,
    })
    if (deadline.signal.aborted) return timedOut()
    if (res.success) return { success: true, elapsedMs: elapsed(), ...requestShown(model) }
    if (res.finishReason === 'length' && res.thinking) {
      return { success: true, thinkingOnly: true, elapsedMs: elapsed(), ...requestShown(model) }
    }
    const mapped = providerConnectionFailure(res, model)
    return {
      success: false,
      failure: mapped.failure,
      ...requestShown(model, res.httpFailure),
      ...(mapped.suggestProxy ? { suggestProxy: true } : {}),
      elapsedMs: elapsed(),
    }
  } catch (error) {
    if (deadline.signal.aborted) return timedOut()
    const mapped = connectionTestFailure(error, model)
    return {
      success: false,
      failure: mapped.failure,
      ...requestShown(model),
      ...(mapped.suggestProxy ? { suggestProxy: true } : {}),
      elapsedMs: elapsed(),
    }
  } finally {
    clearTimeout(timer)
  }
}
