#!/usr/bin/env node
// P0 arm64 真机复验 CDP 辅助脚本（仅操作 V2238A，serial 固定由 --serial 传入，默认拒绝非 V2238A 以外的设备）
// 用法:
//   node cdp.mjs --expr "1+1"
//   node cdp.mjs --file expr.js --shot out.png --wait 500
//   node cdp.mjs --pkg com.pagekin.pocplatform --port 9330 --expr "..."
// 说明: 通过 adb forward tcp:<port> localabstract:webview_devtools_remote_<pid> 连接 WebView DevTools。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const argv = process.argv.slice(2);
function arg(name, def = '') {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? argv[i + 1] : def;
}
const SERIAL = arg('serial', '192.168.1.12:35619');
if (SERIAL !== '192.168.1.12:35619') {
  console.error('REFUSED: this task may only operate V2238A (192.168.1.12:35619)');
  process.exit(2);
}
const ADB = process.env.ADB || 'adb';
const PKG = arg('pkg', 'com.pagekin.shutong');
const PORT = Number(arg('port', '9339'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function adb(...args) {
  try {
    return {
      ok: true,
      out: String(
        execFileSync(ADB, ['-s', SERIAL, ...args], {
          encoding: 'utf8',
          timeout: 60000,
          windowsHide: true,
          maxBuffer: 64 * 1024 * 1024,
        }) || ''
      ).trim(),
    };
  } catch (e) {
    return { ok: false, out: String((e.stdout || '') + (e.stderr || '')).trim() };
  }
}
function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          reject(new Error('bad json: ' + data.slice(0, 200)));
        }
      });
    });
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function main() {
  const fileIdx = argv.indexOf('--file');
  let expr = argv[0] && !argv[0].startsWith('--') ? argv[0] : arg('expr', '1');
  if (fileIdx >= 0) expr = fs.readFileSync(argv[fileIdx + 1], 'utf8');
  const shot = arg('shot', '');
  const waitMs = Number(arg('wait', '0'));
  // 设备锁屏后短时间无操作会息屏并冻结后台应用：CDP 前先发 WAKEUP 唤醒屏幕（不改任何系统设置）
  if (PKG === 'com.pagekin.shutong') adb('shell', 'input', 'keyevent', '224');
  await sleep(250);
  const pidRes = adb('shell', 'pidof', PKG);
  const m = pidRes.out.match(/\d+/);
  if (!m) throw new Error('app not running: ' + PKG + ' ' + pidRes.out);
  const pid = m[0];
  const fwd = adb('forward', 'tcp:' + PORT, 'localabstract:webview_devtools_remote_' + pid);
  if (!fwd.ok) throw new Error('adb forward failed: ' + fwd.out);
  let list = null;
  for (let i = 0; i < 10; i++) {
    try {
      list = await getJson('http://127.0.0.1:' + PORT + '/json');
      if (Array.isArray(list) && list.length) break;
    } catch (_) {}
    await sleep(400);
  }
  if (!list) throw new Error('no /json list');
  const target =
    list.find((t) => t.type === 'page' && /localhost/.test(t.url || '')) ||
    list.find((t) => t.type === 'page') ||
    list[0];
  if (!target) throw new Error('no target');
  if (process.env.CDP_LIST) console.error('TARGETS:', JSON.stringify(list.map((t) => ({ url: t.url, title: t.title, type: t.type }))));
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('ws connect timeout')), 10000);
    ws.onopen = () => { clearTimeout(t); resolve(); };
    ws.onerror = (e) => { clearTimeout(t); reject(new Error('ws connect error')); };
  });
  let seq = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      p.resolve(msg);
    } else if (msg.method) {
      events.push({ method: msg.method, params: msg.params, at: Date.now() });
      if (events.length > 600) events.shift();
    }
  };
  function send(method, params = {}, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('timeout ' + method)); }, timeoutMs);
      pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  await send('Runtime.enable');
  const wrapped =
    '(async () => { try { const __v = await (async () => { return (' + expr + '); })(); return JSON.stringify({ ok: true, value: __v === undefined ? null : __v }); } catch (e) { return JSON.stringify({ ok: false, error: { message: (e && e.message) || String(e), code: (e && e.code !== undefined) ? e.code : null, stack: e && e.stack ? String(e.stack).split("\\n").slice(0, 6).join(" | ") : null } }); } })()';
  const r = await send('Runtime.evaluate', { expression: wrapped, returnByValue: true, awaitPromise: true, userGesture: true }, Number(arg('timeout', '120000')));
  if (r.error || (r.result && r.result.exceptionDetails)) {
    console.log('CDP ERROR:', JSON.stringify(r.error || r.result.exceptionDetails).slice(0, 1200));
  }
  const raw = r.result && r.result.result ? r.result.result.value : undefined;
  let parsed;
  try { parsed = JSON.parse(raw); } catch (_) {
    parsed = { raw, description: r.result && r.result.result ? r.result.result.description : undefined };
  }
  console.log(JSON.stringify(parsed, null, 1));
  const errs = [];
  for (const e of events) {
    if (e.method === 'Runtime.exceptionThrown') {
      const d = (e.params && e.params.exceptionDetails) || {};
      errs.push('EXC: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text || '').toString().slice(0, 400));
    }
  }
  if (errs.length && !process.env.CDP_QUIET) console.error('CONSOLE_EXC(' + errs.length + '): ' + [...new Set(errs)].slice(0, 8).join(' || '));
  if (shot) {
    if (waitMs) await sleep(waitMs);
    try {
      // 先尝试 Page.captureScreenshot（真机 WebView 可用），失败回退由调用方 adb screencap
      const s = await send('Page.captureScreenshot', { format: 'png' }, 20000);
      if (s && s.result && s.result.data) {
        const out = path.resolve(shot);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, Buffer.from(s.result.data, 'base64'));
        console.log('SHOT:', out, fs.statSync(out).size);
      } else {
        console.log('SHOT_FAILED:', JSON.stringify(s && s.error ? s.error : s).slice(0, 300));
      }
    } catch (e) {
      console.log('SHOT_FAILED:', String(e.message || e));
    }
  }
  ws.close();
  // cleanup forward to avoid stale ports
  adb('forward', '--remove', 'tcp:' + PORT);
}
main().catch((e) => { console.error('ERR:', (e && e.message) || e); process.exit(1); });
