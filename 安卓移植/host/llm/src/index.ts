// Public surface of the Pagekin host LLM layer (P2-6a).
// Everything under electron/llm, the model-discovery service and the pure shared modules they depend on
// are bundled read-only from upstream into a single Node ESM file: dist/llm.mjs.

// --- Factory + providers -------------------------------------------------------------------------
export { LLMFactory } from '@upstream/electron/llm/llm-factory'
export { OpenAIProvider } from '@upstream/electron/llm/openai-provider'
export { OpenAIResponsesProvider, resolveOpenAIResponsesUrl, embeddingBaseUrlFor } from '@upstream/electron/llm/openai-responses-provider'
export { AnthropicProvider, resolveAnthropicMessagesUrl, MAX_STREAM_EVENT_CHARS } from '@upstream/electron/llm/anthropic-provider'
export { GeminiProvider } from '@upstream/electron/llm/gemini-provider'
export { InBandReasoningStream } from '@upstream/electron/llm/provider.interface'
export type { ILLMProvider, LLMGenerateOptions, LLMStreamOptions, LLMResponse, ProviderUsageEvidence } from '@upstream/electron/llm/provider.interface'

// --- Endpoints -----------------------------------------------------------------------------------
export { resolveOpenAIChatCompletionsUrl } from '@upstream/electron/llm/openai-compatible-endpoint'
export { geminiModelUrl, geminiModelsUrl } from '@upstream/electron/llm/gemini-endpoint'
export { isOpencodeGoBaseUrl, opencodeGoHeaders } from '@upstream/electron/llm/opencode-go'
export { MODEL_PROTOCOLS, MODEL_PROTOCOL_TRAITS, isModelProtocol, modelProtocolTraits, responsesApiRoot, responsesApiUrl } from '@upstream/src/shared/model-protocols'
export { MODEL_ENDPOINT_INVALID, parseModelUrl } from '@upstream/src/shared/model-url'
export type { ModelProtocol, ModelProtocolFamily, EmbeddingProtocol } from '@upstream/src/shared/model-protocols'

// --- Stream helpers / transport diagnostics ------------------------------------------------------
export { VisibleStreamFilter } from '@upstream/electron/llm/visible-stream'
export { StreamTransportDiagnostics } from '@upstream/electron/llm/transport-diagnostics'
export { modelFetch } from '@upstream/electron/llm/model-fetch'

// --- Failure mapping -----------------------------------------------------------------------------
export { providerFailureCode, PROVIDER_FAILURE_CODES, PROVIDER_CONTENT_FILTERED } from '@upstream/electron/llm/provider-context-length'
export type { ProviderFailureCode } from '@upstream/electron/llm/provider-context-length'
export { parseProviderContextLength } from '@upstream/src/shared/provider-context-length'
export { requestFailed, readProviderJson, shownRequestUrl } from '@upstream/electron/llm/provider-http-failure'
export { connectionAdvice } from '@upstream/electron/llm/connection-advice'
export { connectionFailureCode, refusedRedirect } from '@upstream/src/shared/connection-failure'
export { proxyFailureCode, networkProxyInUse } from '@upstream/electron/network-proxy'

// --- Generation parameter / reasoning policy -----------------------------------------------------
export { resolveGenerationParameters, resolveGenerationCapabilityConstraints } from '@upstream/electron/llm/generation-parameter-policy'
export type { ResolvedGenerationParameters } from '@upstream/electron/llm/generation-parameter-policy'
export { resolveReasoningPolicy } from '@upstream/src/shared/reasoning-policy'
export { CREATIVE_STRATEGIES, REASONING_STAGES, REASONING_EFFORTS, GEMINI_THINKING_LEVELS, isGeminiThinkingLevel, isReasoningMapping, reasoningAdapterFitsProtocol } from '@upstream/src/shared/reasoning-types'
export type { CreativeStrategy, GenerationReasoningStage, ReasoningEffort, ProviderReasoningDirective, VerifiedReasoningMapping } from '@upstream/src/shared/reasoning-types'
export {
  BUILTIN_PRESETS,
  createProviderCatalog,
  defaultsToLocalWindow,
  hasRequiredApiKey,
  isLocalModelEndpoint,
  isLocalProvider,
  modelHost,
  resolveModelProfileBudgetCapabilities,
  resolveModelProfileCapabilities,
  resolveModelProfileReasoningMapping,
  resolveModelProfileStructuredOutput,
} from '@upstream/src/shared/provider-presets'
export type { ModelCapabilities } from '@upstream/src/shared/provider-presets'

// --- Model discovery -----------------------------------------------------------------------------
export { ModelDiscoveryService } from '@upstream/electron/services/model-discovery-service'

// --- Host wrappers -------------------------------------------------------------------------------
export {
  testModelConnection,
  resolveConnectionTestTimeoutMs,
  CONNECTION_TEST_MAX_TOKENS,
  LOCAL_CONNECTION_TEST_TIMEOUT_MS,
  CLOUD_CONNECTION_TEST_TIMEOUT_MS,
  CONNECTION_TEST_FAILED,
} from './connection-test'
export type {
  HostConnectionTestOptions,
  HostConnectionTestRequest,
  HostConnectionTestResult,
  HostWireFailure,
  HostWireNote,
} from './connection-test'

// --- Shared data types (type-only; erased at build time) -----------------------------------------
export type { LLMFinishReason, LLMRequest, LLMResponse as SharedLLMResponse, ModelProfile, TokenUsage, DiscoveredModel, ModelDiscoveryErrorCode, ModelDiscoveryRequest, ModelDiscoveryResult, LocalContextWindowRequest, ConnectionTestRequest, ConnectionTestResult } from '@upstream/src/shared/ipc-channels'
export type { GenerationTransportDiagnostics } from '@upstream/src/shared/generation-contract'
