# P2-6a LLM 协议层宿主打包实测记录

- 日期：2026-12-18
- 工程：`安卓移植\host\llm\`（`@pagekin/host-llm`）
- 接续说明：前两次子代理运行异常结束无回复（留下 `src/`、`scripts/build.mjs`、`support/mock-server.mjs`、`support/helpers.mjs`、`dist/llm.mjs` 与半份 `test/02-streaming.test.mjs`）；主 Agent 复核后修正了 Anthropic reasoning 断言、补写错误映射/取消/连接测试/模型发现测试、`scripts/smoke.mjs` 与本报告，全部测试与 smoke 已重跑通过。
- 结论：**通过**。上游 `electron/llm` 4 协议 + 模型发现 + 连接测试可打包为单文件 `dist\llm.mjs`（142,684 B）并在宿主 Node 上本地回环实测通过；未接真实 LLM 付费接口、未在设备 Node 24.5 复测。

## 1. 打包产物

| 项 | 值 |
| --- | --- |
| 产物 | `host\llm\dist\llm.mjs`（ESM，`target: node22`） |
| 大小 / 行数 | **142,684 B** / 3,430 行 |
| SHA-256 | `99b3683bfd168a44627827334f54dadd7754b1f731bbeec0ac9032f18593a91d` |
| 输入 | 38 个模块：上游 `electron/llm` 16 个 + 上游 `electron` 其他 6 个（`global-dispatcher`、`network-proxy`、`services/app-data-locator`、`services/model-discovery-service`、`utils/config-utils`、`utils/windows-file-busy-retry`）+ 上游 `src/shared` 13 个 + 本工程 3 个（`src/index.ts`、`src/connection-test.ts`、`package.json` 取版本） |
| 依赖处理 | 不依赖 `electron`（`electronShimUsed: false`），无未解析裸 specifier；构建脚本 `scripts/build.mjs`（esbuild 0.28.2） |
| 构建元数据 | `artifacts/build-meta.json` |

**导出面**（`src/index.ts` → `dist/llm.mjs`）：`LLMFactory`、`OpenAIProvider`、`OpenAIResponsesProvider`、`AnthropicProvider`、`GeminiProvider`、`InBandReasoningStream`；endpoint 解析（`resolveOpenAIChatCompletionsUrl`、`resolveOpenAIResponsesUrl`、`resolveAnthropicMessagesUrl`、`geminiModelUrl/geminiModelsUrl`、`parseModelUrl` 等）；失败/上下文映射（`providerFailureCode`、`PROVIDER_FAILURE_CODES`、`parseProviderContextLength`、`connectionAdvice`、`requestFailed` 等）；参数与推理策略（`resolveGenerationParameters`、`resolveReasoningPolicy`、provider presets）；`ModelDiscoveryService`；宿主封装 `testModelConnection`（`src/connection-test.ts`）。

## 2. 本地 mock 覆盖（`support/mock-server.mjs`，仅 127.0.0.1，不访问外网）

- 四协议流式 + 非流式路由：`/v1/chat/completions`、`/v1/responses`、`/api/anthropic/v1/messages`、`/v1beta/models/{model}:streamGenerateContent?alt=sse` 与 `:generateContent`；模型列表 `/v1/models`、`/v1beta/models`、`/api/tags`、`/api/ps`、`/api/show`、`/api/v1/models`。
- 场景：`slow`（中文 5 片、间隔 110/150/230/120/180 ms）、`reasoning`（thinking/推理通道）、`http-400/401/402/403/404/429/500`、`context-length`、`content-filter-http`、`finish-content-filter`、`finish-length`、`destroy`、`truncate`、`stream-error`、`redirect-307`、`slow-headers`、`empty-content` 等；模型发现 `models-401/404/429/500/empty/invalid-json/invalid-payload/timeout/rich/suitable-empty/lmstudio-models/ollama-ps/ollama-show` 等。
- 请求记录：method/path/query/headers/body/时序，用于断言请求形状（Authorization/x-api-key/x-goog-api-key、anthropic-version、body 字段、stream 参数）。

## 3. 实测结果

### 3.1 单元/集成测试：35 / 35 通过（`node --test test/`，exit 0，6.02 s）

**`test/02-streaming.test.mjs`（四协议 × 4 场景 = 16 条）**
- 流式慢流（4 协议各 1 条）：5 个中文分片按序到达且拼回 `SLOW_TEXT`，`finishReason='stop'`，usage 解析正确，usageEvidence/diagnostics 断言通过；请求 URL/查询/头/体与期望完全一致。

| 协议 | 首片 (ms) | 末片 (ms) | 总耗时 (ms) | 分片间隔 (ms) |
| --- | ---: | ---: | ---: | --- |
| openai | 123.9 | 805.8 | 843.5 | 150.1 / 230.0 / 120.4 / 181.3 |
| openai-responses | 111.7 | 795.4 | 821.6 | 150.2 / 230.6 / 120.8 / 182.1 |
| anthropic | 119.1 | 799.2 | 825.9 | 150.4 / 230.4 / 119.5 / 179.9 |
| gemini | 117.3 | 796+ | ~825 | 与 mock 延迟一致 |

- 非流式 `generate()`（4 条）：内容/finishReason/usage/JSON 请求形状全过（各 ~1–3 ms）。
- reasoning 场景（4 条）：OpenAI Chat / OpenAI Responses / Gemini 通过 `onReasoning` 收到 2 个推理分片，`done.fullText` 去除 think 标签；Gemini 可见 chunks 不含 think 标签；**Anthropic 上游行为**：非 `visibleOnly` 时 `thinking_delta` 直接以 `<think>` 包裹经 `onChunk` 输出，不触发 `onReasoning`（`reasoningEvents=0`）——测试已按上游实际行为断言并在报告标明。
- `visibleOnly: true`（4 条）：四协议均 no think 标签、`onReasoning` 正常、`done.usage` 正确（Anthropic visibleOnly 下走 onReasoning）。

**`test/03-errors-cancel-discovery.test.mjs`（19 条，新增）**
- 错误映射（OpenAI 协议 × 10 场景，全部通过）：`http-401 → LLM_AUTH_FAILED`；`http-429/404/500 → LLM_REQUEST_FAILED`；`context-length → LLM_CONTEXT_LENGTH_EXCEEDED`；`content-filter-http → LLM_CONTENT_FILTERED`；`finish-content-filter → onDone finishReason='content_filter'`；`destroy / truncate / stream-error → LLM_STREAM_INCOMPLETE`（不崩溃、不误报 done）。结果见 `artifacts/errors-cancel-discovery-results.json`。
- 取消（4 协议各 1 条）：在首片可见 chunk 回调里 `AbortController.abort()`，四协议均：chunks < 5、无 `onDone`、`onError('LLM_CANCELLED')`、mock 端连接关闭（`waitForClose`）。
- 连接测试（`testModelConnection`）：正常 mock → `success:true, elapsedMs 14`；401 → `success:false, failure.code='LLM_CONNECTION_TEST_FAILED', note.key='error.connectionTestKeyRejected', request.status=401`。
- 模型发现（`ModelDiscoveryService.discoverModels`）：OpenAI 兼容 `/v1/models` → `success:true`，返回 `mock-gpt`、`qwen3:14b`；`models-401 → {success:false, reason:'auth'}`；`models-empty → {success:false, reason:'no_models'}`。

### 3.2 打包产物 smoke：8 / 8 通过（`node scripts/smoke.mjs`，exit 0）

直接 import `dist/llm.mjs`（不经 TS 源）+ mock 服务器：

| 协议 | 分片 | 首片 (ms) | 总耗时 (ms) | finishReason | 错误 |
| --- | ---: | ---: | ---: | --- | --- |
| openai | 5 | 121.9 | 841.2 | stop | null |
| openai-responses | 5 | 112.5 | 820.7 | stop | null |
| anthropic | 5 | 117.4 | 823.8 | stop | null |
| gemini | 5 | 113.7 | 796.6 | stop | null |

并覆盖 `connection:ok`、`discovery:ok`、`error:401`、`cancel:gemini`；结果存 `artifacts/smoke-result.json`。

## 4. 已知差异 / 缺口 / 注意点

- **未在设备 Node v24.5.0 复测**：本机 Node v26.13.0（`fetch`/`ReadableStream`/`AbortController`/`performance` 全局）；打包 target 为 node22，仅用标准 Web API 与 `node:crypto`/`node:url` 等，预计 Node 24.5 可用，待接入 `host\entry` 后在 MEmu 验证（含 1MB/流式事件过桥、代理环境变量 polyfill 与实际路由）。
- 未联网调用真实 LLM/模型发现服务；全部本地回环 mock。Anthropic/OpenAI reasoning 参数开关、tool calls、proxy、真实 TLS 证书/重定向未在真实端点覆盖（mock 有 redirect-307 等场景但未逐一断言，可按需补测）。
- `testModelConnection` 的超时路径未单独测（mock 有 `slow-headers`/`models-timeout` 场景可补）；模型发现只直接测了 OpenAI 兼容路径与三种错误，Ollama 原生 `/api/tags`/`/api/ps`/`/api/show` 场景由 mock 支持但未单独断言。
- 上游 Anthropic reasoning 行为与另三协议不同（见 3.1），接入宿主生成运行时/事件转发时需按协议区分。
- 调试脚本 `scripts\_debug_reasoning.mjs`、`scripts\_probe.mjs`、`scripts\_probe_empty.mjs` 为本次排查留痕（未删，按用户规则不擅自删除）。

## 5. 接入建议（下一步 P2-6）

1. 在 `host\entry` 以 esbuild alias 引入 `host\llm\dist\llm.mjs`（或直接打进 host bundle：+~143 KB / 38 输入）；`LLMFactory.getProvider(model)` 读取模型配置（来自 `config`/`llm:list-models` 全局数据），流式回调转 `ipc:event`（如 `llm:stream-chunk`/`generation:event`，按上游 `main-generation-owner` 期望通道名）。
2. 取消：渲染层 `generation:cancel` → 宿主 AbortController（`collectStream` 的 `signal` 语义已验证）。
3. `testModelConnection` 接 `llm:test-connection`，`ModelDiscoveryService` 接 `llm:discover-models` / `llm:discover-local-context-window`。
4. 在设备（Node 24.5）复测 smoke 与流式/取消，并记录首片/总耗时；随后与 `main-generation-owner` / workflows 对接。
