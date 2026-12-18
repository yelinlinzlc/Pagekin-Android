(async () => {
  const out = {};
  const api = window.aiNovelAPI;
  const sha256hex = async (str) => {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  out.echo0 = await api.invoke('host:echo');
  out.echo1 = await api.invoke('host:echo', { 中文键: '书童 Pagekin 桥接测试', 嵌套: { 列表: [1, '二', { 三: true, 空值: null }], 浮点: 3.14159, 负数: -42 }, 符号: '引号" \\ 换行\n制表\t<tag>&amp;', 数组: ['甲', '乙', '丙'] });
  out.echo2 = await api.invoke('host:echo', 'a', 'b');

  const unit = '书童山高水长，风雪夜归人。';
  let s = '';
  while (s.length < 1048576) s += unit;
  s = s.slice(0, 1048576);
  out.big = { chars: s.length, utf8Bytes: new TextEncoder().encode(s).length, inSha256: await sha256hex(s) };
  const timings = [];
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    const r = await api.invoke('host:echo', s);
    const ms = +(performance.now() - t0).toFixed(1);
    timings.push({ ms, equal: r === s, outSha256: i === 0 ? await sha256hex(r) : undefined });
  }
  out.big.roundtrips = timings;

  const t2 = performance.now();
  const res = await Promise.all(Array.from({ length: 20 }, (_, i) => api.invoke('host:echo', { i, token: '并发-' + i, s: '书童'.repeat(100) })));
  out.concurrent20 = { ms: +(performance.now() - t2).toFixed(1), allOk: res.every((v, i) => v && v.i === i && v.token === '并发-' + i) };

  const tryCall = async (ch, ...args) => {
    try { return { resolved: await api.invoke(ch, ...args) }; }
    catch (e) { return { rejected: true, code: e && e.code, message: e && e.message, keys: e ? Object.keys(e) : [] }; }
  };
  out.errThrow = await tryCall('host:throw');
  out.errThrowCoded = await tryCall('host:throw-coded');
  out.errUnknown = await tryCall('no:such:channel');
  out.errInvalidName = await tryCall('bad channel name');
  return out;
})()
