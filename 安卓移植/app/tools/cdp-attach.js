'use strict';

/*
 * P1-10 helper: attach to the running app's WebView via CDP and evaluate one JS expression.
 * Usage: node tools/cdp-attach.js "<expression>" [--shot name] [--wait ms]
 * The expression is evaluated inside an async IIFE; the returned value is JSON-printed.
 * `--shot name` additionally captures build-output/<name>.png via Page.captureScreenshot.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'build-output');
const ADB = process.env.ADB || 'D:\\Tools\\platform-tools\\adb.exe';
const SERIAL = '127.0.0.1:21503';
const PKG = 'com.pagekin.shutong';
const CDP_PORT = Number(process.env.CDP_PORT || 9228);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function adb(...args) {
  try {
    return { ok: true, out: String(execFileSync(ADB, ['-s', SERIAL, ...args], { encoding: 'utf8', timeout: 30000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }) || '').trim() };
  } catch (e) {
    return { ok: false, out: String((e.stdout || '') + (e.stderr || '')).trim() };
  }
}
function getJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('bad json')); } });
    });
    req.setTimeout(4000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const fileIdx = argv.indexOf('--file');
  let expr = argv[0] || '1';
  if (fileIdx >= 0) expr = fs.readFileSync(argv[fileIdx + 1], 'utf8');
  const shotIdx = argv.indexOf('--shot');
  const shotName = shotIdx >= 0 ? argv[shotIdx + 1] : '';
  const waitIdx = argv.indexOf('--wait');
  const waitMs = waitIdx >= 0 ? Number(argv[waitIdx + 1]) : 0;
  const pidRes = adb('shell', 'pidof', PKG);
  const m = pidRes.out.match(/\d+/);
  if (!m) throw new Error('app not running');
  adb('forward', 'tcp:' + CDP_PORT, 'localabstract:webview_devtools_remote_' + m[0]);
  const list = await getJson('http://127.0.0.1:' + CDP_PORT + '/json');
  const target = list.find((t) => t.type === 'page' && /localhost/.test(t.url || ''));
  if (!target) throw new Error('no page target');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('ws connect timeout')), 8000);
    ws.onopen = () => { clearTimeout(t); resolve(); };
    ws.onerror = () => { clearTimeout(t); reject(new Error('ws connect error')); };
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
      if (events.length > 800) events.shift();
    }
  };
  function send(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('timeout ' + method)); }, timeoutMs);
      pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Page.enable');
  await sleep(150);
  const wrapped = '(async () => { try { const __v = await (async () => { return (' + expr + '); })(); return JSON.stringify({ ok: true, value: __v === undefined ? null : __v }); } catch (e) { return JSON.stringify({ ok: false, error: { message: (e && e.message) || String(e), code: (e && e.code !== undefined) ? e.code : null, stack: e && e.stack ? String(e.stack).split("\\n").slice(0, 5).join(" | ") : null } }); } })()';
  const r = await send('Runtime.evaluate', { expression: wrapped, returnByValue: true, awaitPromise: true, userGesture: true }, 60000);
  const res = r.result && r.result.result;
  if (r.error || (r.result && r.result.exceptionDetails)) console.log('CDP ERROR:', JSON.stringify(r.error || r.result.exceptionDetails).slice(0, 800));
  const raw = res ? res.value : undefined;
  let parsed;
  try { parsed = JSON.parse(raw); } catch (_) { parsed = { raw }; }
  console.log(JSON.stringify(parsed, null, 1));
  const errs = [];
  for (const e of events) {
    if (e.method === 'Runtime.exceptionThrown') {
      const d = (e.params && e.params.exceptionDetails) || {};
      errs.push('EXC: ' + ((d.exception && (d.exception.description || d.exception.value)) || d.text || '').toString().slice(0, 500));
    } else if (e.method === 'Runtime.consoleAPICalled' && e.params && (e.params.type === 'error' || e.params.type === 'warning')) {
      const txt = (e.params.args || []).map((a) => (a.value !== undefined ? String(a.value) : (a.description || a.type))).join(' ');
      errs.push(e.params.type.toUpperCase() + ': ' + txt.slice(0, 400));
    } else if (e.method === 'Network.responseReceived' && e.params && e.params.response && e.params.response.status >= 400) {
      errs.push('HTTP ' + e.params.response.status + ': ' + String(e.params.response.url || '').slice(0, 200));
    }
  }
  if (errs.length && !process.env.CDP_QUIET) console.log('--- console/network since attach (' + errs.length + ') ---\n' + [...new Set(errs)].slice(0, 25).join('\n'));
  if (shotName) {
    await sleep(Math.max(200, waitMs));
    try {
      const shot = await send('Page.captureScreenshot', { format: 'png' }, 15000);
      if (shot && shot.result && shot.result.data) {
        fs.mkdirSync(OUT_DIR, { recursive: true });
        const local = path.join(OUT_DIR, shotName + '.png');
        fs.writeFileSync(local, Buffer.from(shot.result.data, 'base64'));
        console.log('screenshot:', local, fs.statSync(local).size, 'bytes');
      }
    } catch (e) { console.log('screenshot failed:', String(e.message || e)); }
  }
  ws.close();
}
main().catch((e) => { console.error('ERR:', e && e.message || e); process.exit(1); });
