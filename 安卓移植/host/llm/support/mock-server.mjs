// Local loopback mock server for P2-6a (127.0.0.1, random port, no external network).
// Implements the request/response shapes upstream Pagekin expects for:
//   - OpenAI Chat Completions  POST .../chat/completions   (SSE + JSON)
//   - OpenAI Responses         POST .../responses          (SSE named events + JSON)
//   - Anthropic Messages       POST .../messages           (SSE named events + JSON)
//   - Gemini                   POST .../v1beta/models/<model>:streamGenerateContent?alt=sse | :generateContent
//   - Model discovery          GET .../v1/models, /v1beta/models, POST /api/show, GET /api/ps, /api/v1/models, /api/tags
// Every request is recorded (method/url/headers/body/timing) for assertions.
import http from 'node:http'

export const SLOW_CHUNKS = ['夜色', '沉下来，', '书房的灯', '还亮着。', '她翻开第一页。']
export const SLOW_TEXT = SLOW_CHUNKS.join('')
// 100-300 ms gaps between streamed Chinese fragments.
export const SLOW_DELAYS = [110, 150, 230, 120, 180]
export const REASONING_CHUNKS = ['先理一下人物视角，', '再落笔。']
export const REASONING_TEXT = REASONING_CHUNKS.join('')

const USAGE_CHAT = { prompt_tokens: 11, completion_tokens: 19, total_tokens: 30, completion_tokens_details: { reasoning_tokens: 2 } }
const USAGE_RESPONSES = { input_tokens: 11, output_tokens: 19, total_tokens: 30, output_tokens_details: { reasoning_tokens: 2 } }
const USAGE_ANTHROPIC = { input_tokens: 11, output_tokens: 19 }
const USAGE_GEMINI = { promptTokenCount: 11, candidatesTokenCount: 17, thoughtsTokenCount: 2, totalTokenCount: 30 }

const sse = (value) => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`
const named = (type, payload = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`

function sleepUnlessClosed(res, ms) {
  return new Promise((resolve) => {
    if (res.destroyed || res.writableEnded) return resolve()
    let timer
    const done = () => { clearTimeout(timer); res.off('close', done); resolve() }
    timer = setTimeout(done, ms)
    res.once('close', done)
  })
}

export async function startMockServer() {
  const requests = []
  const state = {
    scenario: 'slow',
    options: {},
    rawChunks: [],
    modelDiscoveryCalls: 0,
  }

  function recordOf(req, res, body) {
    let url
    try { url = new URL(req.url ?? '/', 'http://127.0.0.1') } catch { url = new URL('http://127.0.0.1/') }
    let json = null
    try { json = body ? JSON.parse(body) : null } catch { json = null }
    const record = {
      index: requests.length,
      method: req.method,
      url: req.url,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      rawBody: body,
      body: json,
      scenario: state.scenario,
      startedAt: Date.now(),
      endedAt: null,
      clientClosedEarly: false,
      chunksWritten: 0,
      bytesWritten: 0,
      destroyedByServer: false,
      closed: null,
    }
    record.closed = new Promise((resolve) => {
      res.once('close', () => {
        record.endedAt = Date.now()
        if (!res.writableEnded && !record.destroyedByServer) record.clientClosedEarly = true
        resolve(record)
      })
    })
    requests.push(record)
    return record
  }

  async function writeFrames(res, record, frames, extraHeaders = {}) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', ...extraHeaders })
    res.flushHeaders?.()
    for (const frame of frames) {
      if (frame.delayMs) await sleepUnlessClosed(res, frame.delayMs)
      if (res.destroyed || res.writableEnded) return
      if (frame.destroy) {
        record.destroyedByServer = true
        res.destroy()
        return
      }
      const buffer = Buffer.isBuffer(frame.data) ? frame.data : Buffer.from(frame.data, 'utf8')
      res.write(buffer)
      record.chunksWritten += 1
      record.bytesWritten += buffer.length
    }
    if (!res.destroyed && !res.writableEnded) res.end()
  }

  function sendJson(res, status, value, extraHeaders = {}) {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders })
    res.end(text)
  }

  // ---------- SSE frame builders -----------------------------------------------------------------

  function openaiChatFrames(chunks, { finishReason = 'stop', reasoningChunks = [], delays = SLOW_DELAYS, usage = USAGE_CHAT } = {}) {
    const id = 'chatcmpl-mock-1'
    const created = 1766000000
    const model = 'mock-model'
    const frames = []
    frames.push({ delayMs: 0, data: sse({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }) })
    for (const r of reasoningChunks) {
      frames.push({ delayMs: 30, data: sse({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { reasoning_content: r }, finish_reason: null }] }) })
    }
    chunks.forEach((chunk, index) => {
      frames.push({ delayMs: delays[index] ?? 120, data: sse({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: { content: chunk }, finish_reason: null }] }) })
    })
    frames.push({ delayMs: 25, data: sse({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: finishReason }] }) })
    frames.push({ delayMs: 10, data: sse({ id, object: 'chat.completion.chunk', created, model, choices: [], usage }) })
    frames.push({ delayMs: 0, data: 'data: [DONE]\n\n' })
    return frames
  }

  function responsesFrames(chunks, { finishReason = 'stop', reasoningChunks = [], delays = SLOW_DELAYS, usage = USAGE_RESPONSES } = {}) {
    const frames = []
    frames.push({ delayMs: 0, data: named('response.created', { response: { id: 'resp_mock_1', status: 'in_progress', output: [] } }) })
    for (const r of reasoningChunks) {
      frames.push({ delayMs: 30, data: named('response.reasoning_summary_text.delta', { item_id: 'rs_1', output_index: 0, summary_index: 0, delta: r }) })
    }
    chunks.forEach((chunk, index) => {
      frames.push({ delayMs: delays[index] ?? 120, data: named('response.output_text.delta', { item_id: 'msg_1', output_index: reasoningChunks.length ? 1 : 0, content_index: 0, delta: chunk }) })
    })
    const text = chunks.join('')
    const message = { type: 'message', role: 'assistant', status: finishReason === 'stop' ? 'completed' : 'incomplete', content: [{ type: 'output_text', text, annotations: [] }] }
    const output = [
      ...(reasoningChunks.length ? [{ type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: reasoningChunks.join('') }] }] : []),
      message,
    ]
    if (finishReason === 'stop') {
      frames.push({ delayMs: 25, data: named('response.completed', { response: { id: 'resp_mock_1', status: 'completed', output, usage } }) })
    } else {
      const incompleteReason = finishReason === 'length' ? 'max_output_tokens' : 'content_filter'
      frames.push({ delayMs: 25, data: named('response.incomplete', { response: { id: 'resp_mock_1', status: 'incomplete', incomplete_details: { reason: incompleteReason }, output, usage } }) })
    }
    return frames
  }

  function anthropicFrames(chunks, { finishReason = 'stop', reasoningChunks = [], delays = SLOW_DELAYS } = {}) {
    const stopReason = finishReason === 'stop' ? 'end_turn' : finishReason === 'length' ? 'max_tokens' : 'refusal'
    const frames = []
    frames.push({ delayMs: 0, data: named('message_start', { message: { id: 'msg_mock_1', type: 'message', role: 'assistant', model: 'mock-claude', content: [], stop_reason: null, usage: { input_tokens: 11, output_tokens: 1 } } }) })
    let blockIndex = 0
    if (reasoningChunks.length) {
      frames.push({ delayMs: 5, data: named('content_block_start', { index: blockIndex, content_block: { type: 'thinking', thinking: '' } }) })
      for (const r of reasoningChunks) {
        frames.push({ delayMs: 30, data: named('content_block_delta', { index: blockIndex, delta: { type: 'thinking_delta', thinking: r } }) })
      }
      frames.push({ delayMs: 5, data: named('content_block_stop', { index: blockIndex }) })
      blockIndex += 1
    }
    frames.push({ delayMs: 5, data: named('content_block_start', { index: blockIndex, content_block: { type: 'text', text: '' } }) })
    chunks.forEach((chunk, index) => {
      frames.push({ delayMs: delays[index] ?? 120, data: named('content_block_delta', { index: blockIndex, delta: { type: 'text_delta', text: chunk } }) })
    })
    frames.push({ delayMs: 5, data: named('content_block_stop', { index: blockIndex }) })
    frames.push({ delayMs: 20, data: named('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 19 } }) })
    frames.push({ delayMs: 0, data: named('message_stop') })
    return frames
  }

  function geminiFrames(chunks, { finishReason = 'STOP', reasoningChunks = [], delays = SLOW_DELAYS, usage = USAGE_GEMINI } = {}) {
    const frames = []
    for (const r of reasoningChunks) {
      frames.push({ delayMs: 30, data: sse({ candidates: [{ content: { parts: [{ text: r, thought: true }], role: 'model' }, index: 0 }] }) })
    }
    chunks.forEach((chunk, index) => {
      const payload = { candidates: [{ content: { parts: [{ text: chunk }], role: 'model' }, index: 0 }] }
      if (index === chunks.length - 1) {
        payload.candidates[0].finishReason = finishReason
        payload.usageMetadata = usage
      }
      frames.push({ delayMs: delays[index] ?? 120, data: sse(payload) })
    })
    return frames
  }

  function framesFor(protocol, chunks, options) {
    if (protocol === 'openai') return openaiChatFrames(chunks, options)
    if (protocol === 'openai-responses') return responsesFrames(chunks, options)
    if (protocol === 'anthropic') return anthropicFrames(chunks, options)
    return geminiFrames(chunks, options)
  }

  // Minimal opening frame + first visible content frame (no finish reason / terminator) per protocol.
  function firstContentFrames(protocol) {
    if (protocol === 'openai') {
      const f = openaiChatFrames(['第一段'], { delays: [0] })
      return [f[0], f[1]]
    }
    if (protocol === 'openai-responses') {
      const f = responsesFrames(['第一段'], { delays: [0] })
      return [f[0], f[1]]
    }
    if (protocol === 'anthropic') {
      const f = anthropicFrames(['第一段'], { delays: [0] })
      return [f[0], f[2]]
    }
    return [
      { delayMs: 0, data: sse({ candidates: [{ content: { parts: [{ text: '第一段' }], role: 'model' }, index: 0 }] }) },
      { delayMs: 0, data: sse({ candidates: [{ content: { parts: [{ text: '第二段' }], role: 'model' }, index: 0 }] }) },
    ]
  }

  // ---------- Non-streaming JSON bodies -----------------------------------------------------------

  function jsonFor(protocol, { text = SLOW_TEXT, finishReason = 'stop', withReasoning = false } = {}) {
    if (protocol === 'openai') {
      const message = { role: 'assistant', content: withReasoning ? `<think>${REASONING_TEXT}</think>${text}` : text }
      if (withReasoning) message.reasoning_content = REASONING_TEXT
      return {
        id: 'chatcmpl-mock-1', object: 'chat.completion', created: 1766000000, model: 'mock-model',
        choices: [{ index: 0, message, finish_reason: finishReason === 'stop' ? 'stop' : finishReason === 'length' ? 'length' : 'content_filter' }],
        usage: USAGE_CHAT,
      }
    }
    if (protocol === 'openai-responses') {
      const output = [
        ...(withReasoning ? [{ type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: REASONING_TEXT }] }] : []),
        { type: 'message', role: 'assistant', status: finishReason === 'stop' ? 'completed' : 'incomplete', content: [{ type: 'output_text', text, annotations: [] }] },
      ]
      return {
        id: 'resp_mock_1', object: 'response',
        status: finishReason === 'stop' ? 'completed' : 'incomplete',
        ...(finishReason === 'stop' ? {} : { incomplete_details: { reason: finishReason === 'length' ? 'max_output_tokens' : 'content_filter' } }),
        output,
        usage: USAGE_RESPONSES,
      }
    }
    if (protocol === 'anthropic') {
      const content = [
        ...(withReasoning ? [{ type: 'thinking', thinking: REASONING_TEXT }] : []),
        { type: 'text', text },
      ]
      return {
        id: 'msg_mock_1', type: 'message', role: 'assistant', model: 'mock-claude', content,
        stop_reason: finishReason === 'stop' ? 'end_turn' : finishReason === 'length' ? 'max_tokens' : 'refusal',
        usage: USAGE_ANTHROPIC,
      }
    }
    const parts = [...(withReasoning ? [{ text: REASONING_TEXT, thought: true }] : []), { text }]
    return {
      candidates: [{ content: { parts, role: 'model' }, finishReason: finishReason === 'stop' ? 'STOP' : finishReason === 'length' ? 'MAX_TOKENS' : 'SAFETY', index: 0 }],
      usageMetadata: USAGE_GEMINI,
    }
  }

  // ---------- Scenario responding -----------------------------------------------------------------

  async function respondGeneration(res, record, protocol, body, isStream) {
    const { scenario, options } = record._stateSnapshot ?? state
    const frames = []
    const errorJson = (status, message) => {
      if (protocol === 'gemini') return { error: { code: status, message, status: status === 401 ? 'UNAUTHENTICATED' : status === 429 ? 'RESOURCE_EXHAUSTED' : 'ERROR' } }
      if (protocol === 'anthropic') return { type: 'error', error: { type: status === 429 ? 'rate_limit_error' : 'api_error', message } }
      return { error: { message, type: status === 401 ? 'authentication_error' : status === 429 ? 'rate_limit_error' : 'api_error', code: String(status) } }
    }

    switch (scenario) {
      case 'slow': {
        if (isStream) frames.push(...framesFor(protocol, SLOW_CHUNKS))
        else sendJson(res, 200, jsonFor(protocol))
        break
      }
      case 'reasoning': {
        if (isStream) frames.push(...framesFor(protocol, SLOW_CHUNKS, { reasoningChunks: REASONING_CHUNKS, delays: [40, 50, 60, 40, 50] }))
        else sendJson(res, 200, jsonFor(protocol, { withReasoning: true }))
        break
      }
      case 'http-401': return sendJson(res, 401, errorJson(401, 'Incorrect API key provided'))
      case 'http-403': return sendJson(res, 403, errorJson(403, 'Forbidden'))
      case 'http-429': return sendJson(res, 429, errorJson(429, 'Rate limit reached for requests'), { 'Retry-After': '3' })
      case 'http-404': return sendJson(res, 404, errorJson(404, 'The model `mock-missing` does not exist'))
      case 'http-500': return sendJson(res, 500, errorJson(500, 'Internal server error'))
      case 'http-400': return sendJson(res, 400, errorJson(400, 'Bad request'))
      case 'http-402': return sendJson(res, 402, errorJson(402, 'Insufficient balance'))
      case 'http-401-echo-key': {
        const key = record.headers['x-goog-api-key'] ?? record.headers['x-api-key'] ?? String(record.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
        return sendJson(res, 401, { error: { message: `Incorrect API key provided: ${key}. Leaked shape keys: sk-ABCDEFGHIJKLMNOPQRSTUVWX and AIzaSyShapeKey1234567890abcdefghijklmnop` } })
      }
      case 'context-length': {
        if (protocol === 'anthropic') {
          return sendJson(res, 400, { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 205000 tokens > 200000 maximum' } })
        }
        if (protocol === 'gemini') {
          return sendJson(res, 400, { error: { code: 400, message: 'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).', status: 'INVALID_ARGUMENT' } })
        }
        return sendJson(res, 400, { error: { message: "This model's maximum context length is 128000 tokens. However, you requested 140000 tokens (139984 in the messages, 16 in the completion). Please reduce the length of the messages or completion.", type: 'invalid_request_error', param: null, code: 'context_length_exceeded' } })
      }
      case 'content-filter-http':
        return sendJson(res, 400, { error: { code: 'content_filter', message: 'The request was rejected by the content filter.', type: 'invalid_request_error' } })
      case 'zhipu-sensitive':
        return sendJson(res, 400, { error: { code: '1301', message: '系统检测到输入或生成内容可能包含不安全或敏感内容，请您检查输入内容后重试' } })
      case 'finish-content-filter': {
        if (isStream) frames.push(...framesFor(protocol, ['被截断的', '内容。'], { finishReason: 'content_filter', delays: [20, 20] }))
        else sendJson(res, 200, jsonFor(protocol, { text: '被截断的内容。', finishReason: 'content_filter' }))
        break
      }
      case 'finish-length': {
        if (isStream) frames.push(...framesFor(protocol, ['还没有写完'], { finishReason: 'length', delays: [20] }))
        else sendJson(res, 200, jsonFor(protocol, { text: '还没有写完', finishReason: 'length' }))
        break
      }
      case 'destroy': {
        if (protocol === 'gemini') {
          frames.push({ delayMs: 0, data: sse({ candidates: [{ content: { parts: [{ text: '第一段' }], role: 'model' }, index: 0 }] }) }, { delayMs: 40, destroy: true })
        } else {
          const [opening, content] = firstContentFrames(protocol)
          frames.push(opening, { delayMs: 10, data: content }, { delayMs: 40, destroy: true })
        }
        break
      }
      case 'truncate': {
        if (protocol === 'openai') {
          frames.push(...openaiChatFrames(['第一段'], { delays: [0] }).slice(0, 2))
        } else if (protocol === 'openai-responses') {
          frames.push(...responsesFrames(['第一段'], { delays: [0] }).slice(0, 2))
        } else if (protocol === 'anthropic') {
          frames.push(...anthropicFrames(['第一段'], { delays: [0] }).slice(0, 4))
        } else {
          frames.push({ delayMs: 0, data: sse({ candidates: [{ content: { parts: [{ text: '第一段' }], role: 'model' }, index: 0 }] }) })
        }
        break
      }
      case 'stream-error': {
        const [opening, content] = firstContentFrames(protocol)
        frames.push(opening, { delayMs: 10, data: content })
        frames.push({
          delayMs: 25,
          data: protocol === 'openai' ? sse({ error: { message: 'upstream stream error', type: 'server_error' } })
            : protocol === 'gemini' ? sse({ error: { code: 500, message: 'upstream stream error', status: 'INTERNAL' } })
              : named('error', { error: { type: 'overloaded_error', message: 'upstream stream error' }, message: 'upstream stream error' }),
        })
        break
      }
      case 'invalid-json': {
        frames.push({ delayMs: 0, data: 'data: {not valid json\n\n' })
        break
      }
      case 'reject-max-tokens': {
        if (protocol === 'openai' && body?.max_tokens !== undefined) {
          return sendJson(res, 400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.", type: 'invalid_request_error', param: 'max_tokens', code: 'unsupported_parameter' } })
        }
        if (isStream) frames.push(...framesFor(protocol, SLOW_CHUNKS, { delays: [10, 10, 10, 10, 10] }))
        else sendJson(res, 200, jsonFor(protocol))
        break
      }
      case 'reject-temperature': {
        if (protocol === 'openai-responses' && body?.temperature !== undefined) {
          return sendJson(res, 400, { error: { message: 'Unsupported value: temperature does not support 0.7 with this model.', type: 'invalid_request_error', param: 'temperature', code: 'unsupported_parameter' } })
        }
        if (isStream) frames.push(...framesFor(protocol, SLOW_CHUNKS, { delays: [10, 10, 10, 10, 10] }))
        else sendJson(res, 200, jsonFor(protocol))
        break
      }
      case 'thinking-only': {
        if (isStream) frames.push(...framesFor(protocol, [], { delays: [] }))
        else sendJson(res, 200, jsonFor(protocol, { text: '', finishReason: 'length', withReasoning: true }))
        break
      }
      case 'empty-content': {
        if (isStream) frames.push(...framesFor(protocol, [], { delays: [] }))
        else sendJson(res, 200, jsonFor(protocol, { text: '' }))
        break
      }
      case 'blank-body': {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end('')
        return
      }
      case 'redirect-307': {
        res.writeHead(307, { Location: 'http://127.0.0.1:9/redirected', 'Content-Type': 'application/json' })
        res.end('{}')
        return
      }
      case 'slow-headers': {
        await sleepUnlessClosed(res, options.headerDelayMs ?? 1500)
        if (res.destroyed) return
        if (isStream) frames.push(...framesFor(protocol, SLOW_CHUNKS, { delays: [10, 10, 10, 10, 10] }))
        else sendJson(res, 200, jsonFor(protocol))
        break
      }
      case 'raw': {
        await writeFrames(res, record, state.rawChunks)
        return
      }
      default:
        return sendJson(res, 500, errorJson(500, `unknown mock scenario: ${scenario}`))
    }
    if (isStream) await writeFrames(res, record, frames)
  }

  // ---------- Model listing / native endpoints ----------------------------------------------------

  function handleModelsList(res, record) {
    const { scenario, options } = record._stateSnapshot ?? state
    const isGemini = record.path.endsWith('/v1beta/models')
    const isAnthropic = !isGemini && record.headers['x-api-key'] !== undefined && record.headers['anthropic-version'] !== undefined
    if (scenario === 'models-timeout') {
      return sleepUnlessClosed(res, options.headerDelayMs ?? 1500).then(() => { if (!res.destroyed) sendJson(res, 200, { data: [], models: [] }) })
    }
    if (scenario === 'models-401') return sendJson(res, 401, { error: { message: 'invalid api key' } })
    if (scenario === 'models-429') return sendJson(res, 429, { error: { message: 'rate limited' } })
    if (scenario === 'models-404') return sendJson(res, 404, { error: { message: 'not found' } })
    if (scenario === 'models-500') return sendJson(res, 500, { error: { message: 'server error' } })
    if (scenario === 'models-invalid-json') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('this is not json {')
      return
    }
    if (scenario === 'models-invalid-payload') {
      return sendJson(res, 200, isGemini ? { models: 'nope' } : isAnthropic ? { nope: true } : { data: 'nope' })
    }
    if (scenario === 'models-empty') {
      return sendJson(res, 200, isGemini ? { models: [] } : { object: 'list', data: [] })
    }
    if (scenario === 'models-suitable-empty') {
      return sendJson(res, 200, isGemini
        ? { models: [{ name: 'models/gemini-tts-mock', supportedGenerationMethods: ['generateContent'] }, { name: 'models/imagen-mock', supportedGenerationMethods: ['generateContent'] }] }
        : { object: 'list', data: [] })
    }
    if (scenario === 'models-credential-echo') {
      const credential = record.headers['x-goog-api-key'] ?? record.headers['x-api-key'] ?? (record.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
      return sendJson(res, 200, isGemini
        ? { models: [{ name: `models/${credential}`, supportedGenerationMethods: ['generateContent'] }] }
        : { object: 'list', data: [{ id: `model-${credential}` }] })
    }
    if (scenario === 'models-rich') {
      return sendJson(res, 200, {
        object: 'list',
        data: [
          { id: 'rich-model', name: 'Rich Model', context_window: 131072, max_output_tokens: 8192, capabilities: { reasoning: true, structuredOutput: true, usage: true, temperature: false } },
          { id: 'limit-model', limit: { context: 32768, output: 4096 } },
          { id: 'rich-model', name: 'duplicate should be ignored' },
          { id: 'reserved', type: 'embedding' },
        ],
      })
    }
    if (isGemini) {
      return sendJson(res, 200, {
        models: [
          { name: 'models/gemini-mock-pro', displayName: 'Gemini Mock Pro', inputTokenLimit: 1048576, supportedGenerationMethods: ['generateContent', 'countTokens'] },
          { name: 'models/gemini-mock-tts', displayName: 'Gemini TTS', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/text-embedding-mock', displayName: 'Embedding Mock', inputTokenLimit: 2048, supportedGenerationMethods: ['embedContent'] },
        ],
      })
    }
    if (isAnthropic) {
      return sendJson(res, 200, {
        data: [
          { id: 'claude-mock-1', display_name: 'Claude Mock 1', max_input_tokens: 200000, type: 'model' },
          { id: 'claude-mock-2', max_input_tokens: 128000, type: 'model' },
          { id: 'claude-mock-1', display_name: 'duplicate' },
        ],
        has_more: false,
        first_id: 'claude-mock-1',
        last_id: 'claude-mock-2',
      })
    }
    return sendJson(res, 200, {
      object: 'list',
      data: [
        { id: 'mock-gpt', object: 'model', created: 1766000000, owned_by: 'mock' },
        { id: 'qwen3:14b', object: 'model', created: 1766000000, owned_by: 'library' },
      ],
    })
  }

  async function respondNative(res, record) {
    const { scenario, options } = record._stateSnapshot ?? state
    if (scenario === 'native-timeout') {
      await sleepUnlessClosed(res, options.headerDelayMs ?? 1500)
      if (!res.destroyed) sendJson(res, 200, { models: [] })
      return
    }
    if (record.path === '/api/ps') {
      if (scenario === 'ollama-ps') return sendJson(res, 200, { models: [{ name: 'qwen3:14b', model: 'qwen3:14b', context_length: 40960, size: 123 }] })
      return sendJson(res, 200, { models: [] })
    }
    if (record.path === '/api/show') {
      if (scenario === 'ollama-show') return sendJson(res, 200, { parameters: 'num_ctx 8192\ntemperature 0.7\nstop "<|end|>"' })
      return sendJson(res, 200, { parameters: 'temperature 0.7' })
    }
    if (record.path === '/api/v1/models') {
      if (scenario === 'lmstudio-models') {
        return sendJson(res, 200, { models: [{ key: 'lm-model', loaded_instances: [{ id: 'lm-model', config: { context_length: 16384 } }] }] })
      }
      return sendJson(res, 200, { models: [] })
    }
    if (record.path === '/api/tags') {
      return sendJson(res, 200, { models: [{ name: 'qwen3:14b', model: 'qwen3:14b', size: 9000000000, details: { family: 'qwen3', quantization_level: 'Q4_K_M' } }, { name: 'llama3.3:latest', model: 'llama3.3:latest', size: 40000000000 }] })
    }
    return sendJson(res, 404, { error: 'not found' })
  }

  // ---------- HTTP server -------------------------------------------------------------------------

  const server = http.createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      const record = recordOf(req, res, raw)
      record._stateSnapshot = { scenario: state.scenario, options: { ...state.options } }
      void (async () => {
        try {
          const p = record.path
          if (req.method === 'GET') {
            if (p === '/api/ps' || p === '/api/v1/models' || p === '/api/tags' || p.endsWith('/models')) {
              if (p === '/api/ps' || p === '/api/v1/models' || p === '/api/tags') return await respondNative(res, record)
              return handleModelsList(res, record)
            }
            return sendJson(res, 404, { error: 'not found' })
          }
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' })
          if (p === '/api/show') return await respondNative(res, record)
          if (/\/chat\/completions$/.test(p)) return await respondGeneration(res, record, 'openai', record.body, record.body?.stream === true)
          if (/\/responses$/.test(p)) return await respondGeneration(res, record, 'openai-responses', record.body, record.body?.stream === true)
          if (/\/messages$/.test(p)) return await respondGeneration(res, record, 'anthropic', record.body, record.body?.stream === true)
          const gemini = /:streamGenerateContent$|:generateContent$/.exec(p)
          if (gemini) {
            const isStream = gemini[0] === ':streamGenerateContent'
            return await respondGeneration(res, record, 'gemini', record.body, isStream)
          }
          return sendJson(res, 404, { error: 'not found' })
        } catch (error) {
          if (!res.headersSent) sendJson(res, 500, { error: String(error) })
          else try { res.end() } catch {}
        }
      })()
    })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  const origin = `http://127.0.0.1:${port}`

  return {
    origin,
    port,
    requests,
    state,
    setScenario(name, options = {}) {
      state.scenario = name
      state.options = { ...options }
    },
    setRawChunks(chunks) {
      state.scenario = 'raw'
      state.options = {}
      state.rawChunks = chunks
    },
    lastRequest() { return requests[requests.length - 1] },
    reset() {
      requests.length = 0
      state.scenario = 'slow'
      state.options = {}
      state.rawChunks = []
    },
    async waitForRequests(count, timeoutMs = 3000) {
      const deadline = Date.now() + timeoutMs
      while (requests.length < count) {
        if (Date.now() > deadline) throw new Error(`timeout waiting for ${count} requests (have ${requests.length})`)
        await new Promise((r) => setTimeout(r, 5))
      }
      return requests.slice(0, count)
    },
    async waitForClose(index, timeoutMs = 3000) {
      const record = requests[index]
      if (!record) throw new Error(`no request at index ${index}`)
      return await Promise.race([
        record.closed,
        new Promise((_, reject) => setTimeout(() => reject(new Error(`timeout waiting for request ${index} to close`)), timeoutMs)),
      ])
    },
    async close() {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(() => resolve()))
    },
  }
}
