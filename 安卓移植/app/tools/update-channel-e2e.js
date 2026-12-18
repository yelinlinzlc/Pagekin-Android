'use strict';

/*
 * P2-12 设备端验收：update:* 6 通道接入 P1-7 原生更新 + 真实 UI 关于页检查/稍后提醒 + T1/T3 设备 fail-closed/主密钥。
 * 设备：仅 MEmu `-s 127.0.0.1:21503`（Android 9 / x86_64 / WebView 104）。
 * 用例：
 *   1) boot：328 通道（305 上游 + 23 host:*，debug 构建开启）、update 6 通道注册、CSP、T3 主密钥仅指纹/一次性文件已删除
 *   2) 通道级：update:check 错误映射（mock feed 404 → CHECK_FAILED/http-not-found）、mock feed 99.0.0 → available（伴生 .sha256 在前仍识别）
 *      → defer-reminder（无更新 REMINDER_NOT_AVAILABLE、8 天 INVALID_REMINDER_DELAY、7 天成功并持久化 config.json）
 *      → download（错误包名 APK 被原生 UPDATE_APK_PACKAGE_MISMATCH 拒绝 → 宿主 DOWNLOAD_FAILED 且状态回到 available、不留残留）
 *      → open-release 未就绪 OPEN_RELEASE_FAILED / quit-and-install 未下载 INSTALL_NOT_READY
 *   3) T3/T1 设备验证：setDebugBootFlags({injectMasterKey:false,testChannels:false}) → force-stop 重启 →
 *      305 通道（test=0）、host:saf-probe 返回 UNKNOWN_CHANNEL、safeStorage.available=false（日志）、主密钥不注入；
 *      恢复 flags 后重启 → 328 通道、主密钥指纹跨重启一致、keystore 来源 pk_master_key_file
 *   4) 真实 React UI：设置 → 关于与更新 → 点「检查更新」→ 显示 99.0.0 更新卡（下载更新/稍后提醒）→ 点「7 天后提醒」→ 提醒写入且卡片隐藏；0 异常/0 未知通道
 *   5) logcat 健康
 * 运行：node tools/update-channel-e2e.js
 */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const H = require('./p212-common');
const { adb, runAsCat, HOST_DATA_DIR, sleep, createRunner, startApp, restartApp, invokeHost, collectFrom, unknownChannelsIn, waitFor, openSettingsSection } = H;

const CDP_PORT = Number(process.env.CDP_PORT || 9233);
const runner = createRunner('update-channel-e2e', { cdpPort: CDP_PORT, expectedChannels: { total: 328, upstream: 305, test: 23 } });
const { results, step, assert, finish } = runner;
const BAD_PKG_APK = path.resolve(__dirname, '..', '..', 'poc', 'platform', 'build-output', 'pagekin-poc-platform-debug.apk');

function startFeedServer(badPkgBuf) {
  const badPkgSha = crypto.createHash('sha256').update(badPkgBuf).digest('hex');
  const requests = [];
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    requests.push({ method: req.method, path: u.pathname, at: Date.now() });
    if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
    if (u.pathname === '/releases/latest') {
      const base = 'http://127.0.0.1:' + srv.address().port;
      const body = JSON.stringify({
        tag_name: 'v99.0.0', name: 'Pagekin 99.0.0', html_url: 'https://github.com/yelinlinzlc/Pagekin-Android/releases/tag/v99.0.0',
        published_at: '2026-12-18T00:00:00Z', body: '## 更新说明\n- P2-12 更新通道端到端测试\n- 校验与提醒',
        assets: [
          // P2-12 T2：伴生 .sha256 排在 APK 资产之前，仍应被识别
          { name: 'pagekin-android-arm64-99.0.0.apk.sha256', browser_download_url: base + '/update.apk.sha256', size: 80 },
          { name: 'pagekin-android-arm64-99.0.0.apk', browser_download_url: base + '/wrongpkg.apk', size: badPkgBuf.length, digest: 'sha256:' + badPkgSha },
        ],
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (u.pathname === '/update.apk.sha256') {
      const body = badPkgSha + '  wrongpkg.apk\n';
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    if (u.pathname === '/wrongpkg.apk') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': badPkgBuf.length });
      res.end(badPkgBuf);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not Found' }));
  });
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, requests, badPkgSha }));
  });
}

async function main() {
  assert(fs.existsSync(BAD_PKG_APK), '缺少错误包名 mock APK: ' + BAD_PKG_APK);
  const badPkgBuf = fs.readFileSync(BAD_PKG_APK);
  const feed = await startFeedServer(badPkgBuf);
  const port = feed.port;
  const BASE = 'http://127.0.0.1:' + port;
  results.meta.feedBase = BASE;
  results.meta.badPkgSha256 = feed.badPkgSha;
  adb('shell', 'am', 'force-stop', H.PKG);
  await sleep(400);
  adb('reverse', 'tcp:' + port, 'tcp:' + port);
  const reverseList = adb('reverse', '--list').out;
  assert(reverseList.includes('tcp:' + port), 'adb reverse 未建立: ' + reverseList);
  results.environment.feed = { base: BASE, reverse: true, badPkgBytes: badPkgBuf.length };

  let app = await startApp({ cdpPort: CDP_PORT, clearData: true });
  let cdp = app.cdp;
  results.meta.pid = app.pid;
  let masterKeyFingerprint = null;
  let appVersionName = null;

  await step('boot.update_ready', '冷启动：328 通道（305 上游 + 23 host:*）、update 6 通道注册、CSP、T3 主密钥仅指纹且一次性文件已删除、update:get-state=idle/当前版本', async () => {
    const r = await cdp.evalJson(`(async () => {
      const info = await window.aiNovelAPI.invoke('host:runtime-info');
      const diag = await window.aiNovelAPI.invoke('host:diagnostics');
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const mk = await P.getOrCreateMasterKey({});
      const boot = await P.getBootConfig({});
      const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
      const upd = await window.aiNovelAPI.invoke('update:get-state');
      const appInfo = await window.aiNovelAPI.invoke('app:get-info');
      return { info, diag, mk, boot, csp: csp ? csp.content : null, upd, appInfo, pb: window.__pkBridge.info() };
    })()`);
    assert(r.info.channels.total === 328 && r.info.channels.upstream === 305 && r.info.channels.test === 23, '通道数应为 328=305+23', { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test });
    for (const ch of ['update:get-state', 'update:check', 'update:download', 'update:open-release', 'update:defer-reminder', 'update:quit-and-install']) {
      assert(r.info.channels.upstreamChannels.includes(ch), '缺少 update 通道 ' + ch);
    }
    assert(r.csp && /default-src 'self'/.test(r.csp), 'CSP meta 缺失', r.csp);
    assert(r.diag.safeStorage.available === true && r.diag.safeStorage.real === true && r.diag.safeStorage.source === 'pk_master_key_file', 'keystore 应为真机主密钥文件', r.diag.safeStorage);
    assert(r.mk && r.mk.bytes === 32 && /^[0-9a-f]{64}$/.test(r.mk.fingerprint) && !Object.prototype.hasOwnProperty.call(r.mk, 'masterKeyBase64') && !JSON.stringify(r.mk).includes('masterKeyBase64'), 'getOrCreateMasterKey 不应返回原始密钥', r.mk);
    masterKeyFingerprint = r.mk.fingerprint;
    assert(r.boot && r.boot.debug === true && r.boot.testChannels === true && r.boot.injectMasterKey === true && r.boot.allowTestKeystore === false && r.boot.channel === 'github', 'bootConfig 异常', r.boot);
    assert(r.pb.secureBoot && r.pb.secureBoot.masterKeySource === 'native_prepared_file' && r.pb.secureBoot.masterKeyDelivered === true && !Object.prototype.hasOwnProperty.call(r.pb.secureBoot, 'masterKeyBase64'), 'secureBoot 字段异常', r.pb.secureBoot);
    const bootFiles = runAsShCheck('ls -la files/.pk-boot 2>&1 || true');
    assert(!/master\.key/.test(bootFiles), '一次性主密钥文件未删除', bootFiles);
    assert(r.upd && r.upd.status === 'idle' && r.appInfo && r.appInfo.versionName === r.upd.currentVersion && typeof r.appInfo.versionName === 'string' && r.appInfo.versionName.length > 0 && r.upd.isReminderDeferred === false, 'update:get-state 初始状态异常', { upd: r.upd, appInfo: r.appInfo });
appVersionName = r.appInfo.versionName;
    const probe = await invokeHost(cdp, 'host:saf-probe', { action: 'getSafState' });
    assert(probe && typeof probe === 'object' && probe.result, 'debug 构建 host:* 测试通道应可用', probe);
    results.environment.boot = { channels: { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test }, safeStorage: r.diag.safeStorage, masterKey: { bytes: r.mk.bytes, fingerprint: r.mk.fingerprint }, boot: r.boot, secureBoot: r.pb.secureBoot, initialUpdate: r.upd };
    return results.environment.boot;
  });

  await step('update.channels_flow', '通道级：错误 feed(404) → CHECK_FAILED/http-not-found；mock feed 99.0.0 → available（.sha256 在前仍识别）；defer-reminder 7 天落盘；download 错包名 APK → DOWNLOAD_FAILED 且状态回 available 无残留；open-release/quit-install 未就绪失败', async () => {
    await cdp.evalJson(`(() => { window.__p212UpdateEvents = []; if (window.__p212OffUpdate) { try { window.__p212OffUpdate(); } catch (_) {} } window.__p212OffUpdate = window.aiNovelAPI.on('update:state', function (e) { window.__p212UpdateEvents.push(e); }); return true; })()`);
    // pre-check not-ready failures
    const d0 = await invokeHost(cdp, 'update:defer-reminder', 7);
    assert(d0 && d0.success === false && d0.failure && d0.failure.code === 'REMINDER_NOT_AVAILABLE', '无可用更新时 defer 应 REMINDER_NOT_AVAILABLE', d0);
    const dl0 = await invokeHost(cdp, 'update:download');
    assert(dl0 && dl0.success === false && dl0.failure && dl0.failure.code === 'DOWNLOAD_NOT_READY', '未检查时 download 应 DOWNLOAD_NOT_READY', dl0);
    const op0 = await invokeHost(cdp, 'update:open-release');
    assert(op0 && op0.success === false && op0.failure && op0.failure.code === 'OPEN_RELEASE_FAILED', '未就绪 open-release 应 OPEN_RELEASE_FAILED', op0);
    const qi0 = await invokeHost(cdp, 'update:quit-and-install');
    assert(qi0 && qi0.success === false && qi0.failure && qi0.failure.code === 'INSTALL_NOT_READY', '未下载 quit-and-install 应 INSTALL_NOT_READY', qi0);

    // debug feed override → 404
    await cdp.evalJson(`window.Capacitor.Plugins.PagekinPlatform.setDebugBootFlags({ updateFeedUrl: ${JSON.stringify(BASE + '/releases/missing')} })`);
    const err = await invokeHost(cdp, 'update:check');
    assert(err && err.success === false && err.checked === true && err.failure && err.failure.code === 'CHECK_FAILED' && err.failure.note && typeof err.failure.note.key === 'string', '404 feed 应映射 CHECK_FAILED + note', err);
    assert(err.retryable === false && err.state && err.state.status === 'error' && err.state.error && err.state.error.reason === 'http-not-found' && err.state.error.code === 'CHECK_FAILED', '404 feed 状态映射异常', err.state);

    // valid mock feed (v99.0.0; .sha256 asset before APK)
    await cdp.evalJson(`window.Capacitor.Plugins.PagekinPlatform.setDebugBootFlags({ updateFeedUrl: ${JSON.stringify(BASE + '/releases/latest')} })`);
    const checked = await invokeHost(cdp, 'update:check');
    assert(checked && checked.success === true && checked.checked === true && checked.updateAvailable === true, 'update:check 应发现 99.0.0: ' + JSON.stringify(checked).slice(0, 500), checked);
    const st = checked.state;
    assert(st.status === 'available' && st.availableVersion === '99.0.0' && st.updateAction === 'download' && st.currentVersion === appVersionName && st.releaseName === 'Pagekin 99.0.0' && /P2-12/.test(st.releaseNotes || ''), 'available 状态字段异常', st);

    const badDefer = await invokeHost(cdp, 'update:defer-reminder', 8);
    assert(badDefer && badDefer.success === false && badDefer.failure && badDefer.failure.code === 'INVALID_REMINDER_DELAY', '非法提醒天数应 INVALID_REMINDER_DELAY', badDefer);
    const before = Date.now();
    const deferred = await invokeHost(cdp, 'update:defer-reminder', 7);
    assert(deferred && deferred.success === true && deferred.state && deferred.state.isReminderDeferred === true, 'defer-reminder 7 失败', deferred);
    const untilMs = Date.parse(deferred.state.reminderUntil);
    assert(untilMs > before + 6.9 * 86400000 && untilMs < before + 7.1 * 86400000, 'reminderUntil 非 +7 天', deferred.state.reminderUntil);
    const diag = await invokeHost(cdp, 'host:diagnostics');
    const cfg = JSON.parse(runAsCat(diag.paths.globalConfigPath).toString('utf8'));
    assert(cfg.updatePreferences && cfg.updatePreferences.reminder && cfg.updatePreferences.reminder.version === '99.0.0' && cfg.updatePreferences.reminder.until === deferred.state.reminderUntil, 'config.json updatePreferences.reminder 未持久化', cfg.updatePreferences);
    assert(cfg.updatePreferences.availableUpdate && cfg.updatePreferences.availableUpdate.version === '99.0.0', 'config.json availableUpdate 未持久化', cfg.updatePreferences);

    const beforeDownloadHits = feed.requests.filter((r) => r.path === '/wrongpkg.apk').length;
    const dl = await invokeHost(cdp, 'update:download');
    assert(dl && dl.success === false && dl.failure && dl.failure.code === 'DOWNLOAD_FAILED' && dl.retryable === false, '错误包名 APK 下载应映射 DOWNLOAD_FAILED(retryable=false)', dl);
    assert(dl.state && dl.state.status === 'available' && dl.state.availableVersion === '99.0.0' && dl.state.isReminderDeferred === true, '下载失败后状态应回到 available 且保留提醒', dl.state);
    assert(feed.requests.filter((r) => r.path === '/wrongpkg.apk').length === beforeDownloadHits + 1, 'native 应实际下载一次 wrongpkg.apk', feed.requests);
    const nativeState = await cdp.evalJson(`window.Capacitor.Plugins.PagekinPlatform.getUpdateState({})`);
    assert(nativeState.errorCode === 'UPDATE_APK_PACKAGE_MISMATCH' && nativeState.state === 'error', '原生状态应记录 UPDATE_APK_PACKAGE_MISMATCH', { errorCode: nativeState.errorCode, state: nativeState.state });
    const cacheList = runAsShCheck('ls -la cache/updates 2>&1 || true');
    assert(!cacheList.includes('pagekin-android-arm64-99.0.0.apk') && !cacheList.includes('.part'), '被拒 APK 不应残留 cache/updates', cacheList);
    const stateAfter = await invokeHost(cdp, 'update:get-state');
    assert(stateAfter && stateAfter.status === 'available' && stateAfter.isReminderDeferred === true && stateAfter.availableVersion === '99.0.0', 'get-state 重启前置状态异常', stateAfter);
    const evs = await cdp.evalJson('window.__p212UpdateEvents || []');
    assert(evs.length >= 2 && evs.some((e) => e && e.status === 'available') && evs.some((e) => e && e.status === 'downloading'), 'update:state 事件缺失', evs.map((e) => e && e.status));
    results.environment.channels = { errorCheck: { failure: err.failure, reason: err.state.error.reason, retryable: err.retryable }, checked: { availableVersion: st.availableVersion, releaseName: st.releaseName, updateAction: st.updateAction }, reminderUntil: deferred.state.reminderUntil, downloadFailure: { failure: dl.failure, retryable: dl.retryable, nativeErrorCode: nativeState.errorCode }, feedRequests: feed.requests.length, updateStateEvents: evs.length };
    return results.environment.channels;
  });

  await step('security.t3_t1_fail_closed_boot', 'T3/T1 设备验证：setDebugBootFlags(injectMasterKey=false,testChannels=false) → 重启 → 305 通道（test=0）、host:saf-probe=UNKNOWN_CHANNEL、safeStorage.available=false（日志）、主密钥不注入；恢复 flags 重启 → 328 通道、主密钥指纹一致', async () => {
    const set1 = await cdp.evalJson(`window.Capacitor.Plugins.PagekinPlatform.setDebugBootFlags({ injectMasterKey: false, testChannels: false, updateFeedUrl: ${JSON.stringify(BASE + '/releases/latest')} })`);
    assert(set1 && set1.ok === true && set1.injectMasterKey === false && set1.testChannels === false, 'setDebugBootFlags 失败', set1);
    let restart = await restartApp(cdp, { cdpPort: CDP_PORT, clearLogcat: true });
    cdp = restart.cdp;
    const failClosed = await cdp.evalJson(`(async () => {
      const pb = window.__pkBridge.info();
      const node = window.__pkBridge.getNodeInfo();
      let probeErr = null;
      try { await window.aiNovelAPI.invoke('host:saf-probe', { action: 'getSafState' }); } catch (e) { probeErr = { message: e.message, code: e.code }; }
      let runtimeInfoErr = null;
      try { await window.aiNovelAPI.invoke('host:runtime-info'); } catch (e) { runtimeInfoErr = { message: e.message, code: e.code }; }
      const upd = await window.aiNovelAPI.invoke('update:get-state').catch((e) => ({ error: e.message }));
      return { pb, node, probeErr, runtimeInfoErr, upd };
    })()`);
    assert(failClosed.node.channels === 305 && failClosed.node.testChannels === 0 && failClosed.node.upstreamChannels === 305, 'fail-closed 启动应为 305 通道（test=0）', { total: failClosed.node.channels, up: failClosed.node.upstreamChannels, test: failClosed.node.testChannels });
    assert(failClosed.probeErr && failClosed.probeErr.code === 'UNKNOWN_CHANNEL', '生产模式 host:saf-probe 应 UNKNOWN_CHANNEL', failClosed.probeErr);
    assert(failClosed.runtimeInfoErr && failClosed.runtimeInfoErr.code === 'UNKNOWN_CHANNEL', '生产模式 host:runtime-info 应 UNKNOWN_CHANNEL', failClosed.runtimeInfoErr);
    assert(failClosed.pb.secureBoot && failClosed.pb.secureBoot.masterKeyDelivered === false && /injectMasterKey_disabled/.test(failClosed.pb.secureBoot.masterKeyError || ''), '主密钥不应注入', failClosed.pb.secureBoot);
    assert(failClosed.upd && failClosed.upd.status === 'available' && failClosed.upd.availableVersion === '99.0.0' && failClosed.upd.isReminderDeferred === true, '重启后 update 偏好未持久化', failClosed.upd);
    const logRaw = adb('logcat', '-d', '-s', 'NodejsPlugin:V').out;
    const startLine = logRaw.split(/\r?\n/).filter((l) => l.includes('host runtime 启动完成')).pop() || '';
    assert(startLine, 'logcat 缺少 host 启动完成日志');
    const startJson = JSON.parse(startLine.slice(startLine.indexOf('{')));
    assert(startJson.channels.total === 305 && startJson.channels.test === 0 && startJson.channels.upstream === 305, '启动日志通道数应为 305/test=0', startJson.channels);
    assert(startJson.safeStorage.available === false && startJson.safeStorage.real === false && startJson.safeStorage.source === 'unavailable', 'fail-closed 时 safeStorage 应不可用', startJson.safeStorage);
    assert(startJson.keystore && startJson.keystore.source === 'unavailable' && startJson.keystore.real === false, 'fail-closed keystore 来源应为 unavailable', startJson.keystore);
    const bootFiles = runAsShCheck('ls -la files/.pk-boot 2>&1 || true');
    assert(!/master\.key/.test(bootFiles), 'fail-closed 启动不应写出主密钥文件', bootFiles);

    // restore debug flags, restart; verify real keystore comes back with same fingerprint
    const set2 = await cdp.evalJson(`window.Capacitor.Plugins.PagekinPlatform.setDebugBootFlags({ injectMasterKey: true, testChannels: true, updateFeedUrl: ${JSON.stringify(BASE + '/releases/latest')} })`);
    assert(set2 && set2.ok === true && set2.injectMasterKey === true && set2.testChannels === true, '恢复 debug flags 失败', set2);
    restart = await restartApp(cdp, { cdpPort: CDP_PORT, clearLogcat: true });
    cdp = restart.cdp;
    const restored = await cdp.evalJson(`(async () => {
      const info = await window.aiNovelAPI.invoke('host:runtime-info');
      const diag = await window.aiNovelAPI.invoke('host:diagnostics');
      const mk = await window.Capacitor.Plugins.PagekinPlatform.getOrCreateMasterKey({});
      const pb = window.__pkBridge.info();
      return { info, diag, mk, pb };
    })()`);
    assert(restored.info.channels.total === 328 && restored.info.channels.test === 23 && restored.info.channels.upstream === 305, '恢复后通道数应为 328', { total: restored.info.channels.total, up: restored.info.channels.upstream, test: restored.info.channels.test });
    assert(restored.diag.safeStorage.available === true && restored.diag.safeStorage.real === true && restored.diag.safeStorage.source === 'pk_master_key_file', '恢复后 keystore 应可用且来自主密钥文件', restored.diag.safeStorage);
    assert(restored.mk && restored.mk.fingerprint === masterKeyFingerprint && restored.mk.created === false, '主密钥指纹跨重启应一致', { before: masterKeyFingerprint, after: restored.mk });
    assert(restored.pb.secureBoot && restored.pb.secureBoot.masterKeyDelivered === true && restored.pb.secureBoot.masterKeyCreated === false, '恢复后 secureBoot 异常', restored.pb.secureBoot);
    results.environment.securityBoot = { failClosed: { channels: { total: startJson.channels.total, upstream: startJson.channels.upstream, test: startJson.channels.test }, safeStorage: startJson.safeStorage, keystore: startJson.keystore, probeErr: failClosed.probeErr, secureBootError: failClosed.pb.secureBoot.masterKeyError, updPersisted: failClosed.upd.availableVersion }, restored: { channels: { total: restored.info.channels.total, upstream: restored.info.channels.upstream, test: restored.info.channels.test }, safeStorage: restored.diag.safeStorage, masterKeyFingerprint: restored.mk.fingerprint } };
    return results.environment.securityBoot;
  });

  await step('real_ui.about_update_check', '真实 React UI：设置 → 关于与更新 → 点「检查更新」→ 显示 99.0.0 更新卡（下载更新/稍后提醒，mock feed）→ 点「7 天后提醒」→ 提醒落盘且卡片隐藏；0 异常 / 0 console.error / 0 未知通道', async () => {
    const mark = cdp.events.length;
    const opened = await openSettingsSection(cdp, 'about');
    assert(!opened.error && opened.value === 'about', '未打开关于与更新页', opened);
    assert(opened.body.includes('版本') && opened.body.includes('检查更新'), '关于页缺少版本/检查更新', opened.body.slice(0, 400));
    const clicked = await cdp.evalJson(`(() => { const txt = (e) => (e ? (e.innerText || '') : '').replace(/\\s+/g, ' ').trim(); const b = Array.from(document.querySelectorAll('button')).find(x => txt(x).includes('检查更新')); if (!b) return { ok: false, body: txt(document.body).slice(0, 500) }; b.click(); return { ok: true, label: txt(b) }; })()`);
    assert(clicked.ok, '未找到「检查更新」按钮: ' + JSON.stringify(clicked), clicked);
    const card = await waitFor(async () => {
      const s = await cdp.evalJson(`(() => {
        const txt = (e) => (e ? (e.innerText || '') : '').replace(/\\s+/g, ' ').trim();
        const t = txt(document.body);
        const section = document.querySelector('.stage-update');
        const buttons = Array.from(document.querySelectorAll('button')).map(b => txt(b)).filter(Boolean);
        return (t.includes('99.0.0') && buttons.some(b => b.includes('下载更新'))) ? { kind: section ? section.getAttribute('data-kind') : null, cardText: section ? txt(section).slice(0, 500) : null, buttons: buttons.slice(0, 25), bodySample: t.slice(0, 900) } : null;
      })()`);
      return s;
    }, 15000, 400, 'update card with 99.0.0');
    assert(card.kind === 'available', '更新卡 data-kind 应为 available，实际 ' + card.kind, card);
    assert(/99\.0\.0/.test(card.cardText || '') && /下载更新/.test(card.buttons.join('|')), '更新卡缺少版本/下载按钮', card);
    const shot1 = await cdp.shot('p2-12-update-available');
    const deferClick = await cdp.evalJson(`(() => {
      const txt = (e) => (e ? (e.innerText || '') : '').replace(/\\s+/g, ' ').trim();
      const b = Array.from(document.querySelectorAll('button')).find(x => txt(x).includes('7 天后提醒'));
      if (!b) return { ok: false, buttons: Array.from(document.querySelectorAll('button')).map(x => txt(x)).filter(Boolean) };
      b.click();
      return { ok: true };
    })()`);
    assert(deferClick.ok, '未找到「7 天后提醒」按钮: ' + JSON.stringify(deferClick), deferClick);
    const hidden = await waitFor(async () => {
      const s = await cdp.evalJson(`(() => { const t = (document.body.innerText || ''); return !t.includes('下载更新') && /关于与更新/.test(t) ? { body: t.replace(/\\s+/g, ' ').slice(0, 700) } : null; })()`);
      return s;
    }, 10000, 400, 'update card hidden after defer');
    const diag = await invokeHost(cdp, 'host:diagnostics');
    const cfg = JSON.parse(runAsCat(diag.paths.globalConfigPath).toString('utf8'));
    assert(cfg.updatePreferences && cfg.updatePreferences.reminder && cfg.updatePreferences.reminder.version === '99.0.0', 'UI 稍后提醒未写入 config.json', cfg.updatePreferences);
    const untilMs = Date.parse(cfg.updatePreferences.reminder.until);
    assert(untilMs > Date.now() + 6.9 * 86400000 && untilMs < Date.now() + 7.1 * 86400000, 'UI 7 天提醒时间异常', cfg.updatePreferences.reminder.until);
    const shot2 = await cdp.shot('p2-12-update-after-defer');
    const errs = collectFrom(cdp, mark);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(errs.exceptions.length === 0, '关于页出现页面异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0 && errs.logErrors.length === 0, '关于页 console.error/Log error: ' + JSON.stringify({ consoleErrors: errs.consoleErrors.slice(0, 2), logErrors: errs.logErrors.slice(0, 2) }), errs);
    assert(unknown.length === 0, '关于页出现未知通道: ' + unknown.join(','), errs.warnings);
    results.environment.ui = { cardKind: card.kind, cardText: card.cardText, buttonLabels: card.buttons, reminderUntil: cfg.updatePreferences.reminder.until, shots: [shot1, shot2], warnings: errs.warnings.length, feedRequests: feed.requests.length };
    return results.environment.ui;
  });

  await step('logcat.health', 'logcat 健康：无 FATAL / hostBootFailed / uncaughtException / bridge:node-error；hostErrors 空；诊断/更新桥汇总', async () => {
    const log = adb('logcat', '-d').out;
    const fatal = (log.match(/FATAL EXCEPTION[^\n]*/g) || []).slice(0, 3);
    const bootFailed = (log.match(/hostBootFailed|host 启动失败/g) || []).slice(0, 3);
    const uncaught = (log.match(/uncaughtException|unhandledRejection/g) || []).slice(0, 3);
    const nodeErr = (log.match(/bridge:node-error/g) || []).slice(0, 3);
    assert(fatal.length === 0 && bootFailed.length === 0 && uncaught.length === 0 && nodeErr.length === 0, 'logcat 异常', { fatal, bootFailed, uncaught, nodeErr });
    const diag = await invokeHost(cdp, 'host:diagnostics');
    assert((diag.hostErrors || []).length === 0, '存在 hostErrors', diag.hostErrors);
    const summary = { hostErrors: diag.hostErrors, updateBridge: diag.updateBridge, feedRequests: feed.requests.reduce((acc, r) => { acc[r.path] = (acc[r.path] || 0) + 1; return acc; }, {}) };
    results.environment.health = summary;
    return summary;
  });

  if (cdp) cdp.close();
  try { adb('reverse', '--remove', 'tcp:' + port); } catch (_) {}
  await new Promise((r) => feed.srv.close(() => r()));
}

function runAsShCheck(script) {
  const r = H.runAsSh(script);
  return r && typeof r.out === 'string' ? r.out : '';
}

(async () => {
  try { await main(); } catch (e) { console.error('\n[FATAL] ' + ((e && e.stack) || e)); results.fatal = String((e && e.stack) || e).slice(0, 3000); }
  const s = finish();
  process.exitCode = s.allPassed ? 0 : 1;
  setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
})();
