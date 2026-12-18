(async () => {
  const api = window.aiNovelAPI;
  const out = {};
  const safe = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = { __err: String((e && e.message) || e), code: e && e.code }; } };
  const model = {
    id: 'v2238a-crypto-test', name: '真机加密测试', provider: 'custom', protocol: 'openai',
    modelName: 'test-model', apiKey: 'sk-v2238a-plain-key-123', baseUrl: 'http://127.0.0.1:9/v1',
    temperature: 0.7, maxTokens: 1024,
    capabilities: { contextWindowTokens: 32768, maxOutputTokens: 1024, reasoning: false, structuredOutput: false, usage: false },
    purposes: ['generation'],
  };
  await safe('save', () => api.invoke('llm:save-model', model));
  await safe('list', async () => {
    const l = await api.invoke('llm:list-models');
    const item = Array.isArray(l) ? l.find((m) => m.id === 'v2238a-crypto-test') : null;
    return { count: Array.isArray(l) ? l.length : null, item: item ? { id: item.id, apiKey: item.apiKey, baseUrl: item.baseUrl } : null };
  });
  await safe('insecurePublic', () => api.invoke('llm:test-connection', { ...model, id: 'v2238a-insecure', baseUrl: 'http://example.com/v1' }));
  await safe('lanHttp', () => api.invoke('llm:test-connection', { ...model, id: 'v2238a-lan', baseUrl: 'http://192.168.1.63:9/v1' }));
  return out;
})()
