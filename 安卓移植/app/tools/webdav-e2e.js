'use strict';

/*
 * P2-12 设备端验收：WebDAV 云备份（8 通道 cloud-backup:*）+ 本地 mock WebDAV（host Node，adb reverse）+ 真实 UI 备份面板。
 * 设备：仅 MEmu `-s 127.0.0.1:21503`（Android 9 / x86_64 / WebView 104）。
 * 用例：
 *   1) boot：328 通道、cloud-backup 8 通道注册、CSP、真实 Keystore
 *   2) 创建/打开真实项目；cloud-backup:view → 未配置
 *   3) cloud-backup:connect（mock WebDAV PROPFIND 认证）→ 凭据以 pkks1: 密文落盘（无明文）；confirm-binding → 可写绑定
 *   4) cloud-backup:backup → 上传 archive/manifest/completion 三代文件 + 进度事件；list → 列出世代
 *   5) 真实 React UI：reload → 继续写作 → 作品菜单 → 项目备份 → 显示「可写绑定」且 0 未知通道/0 异常
 *   6) cloud-backup:restore-copy（dialog:select-project-restore-target）+ 下载校验 + 恢复新副本 + recent + 打开校验 ProjectCore
 *   7) cancel（未知/非法 operationId）、clear-credential → 绑定 unconfigured、凭据清除
 *   8) 真实 React UI：reload → 项目备份面板显示「尚未配置 WebDAV」
 *   9) logcat 健康 + 诊断汇总
 * 运行：node tools/webdav-e2e.js
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const H = require('./p212-common');
const { adb, runAsSh, runAsCat, HOST_DATA_DIR, DOWNLOAD_DIR, sleep, createRunner, startApp, invokeHost, collectFrom, unknownChannelsIn, waitFor, openProjectViaUi } = H;

const CDP_PORT = Number(process.env.CDP_PORT || 9232);
const runner = createRunner('webdav-e2e', { cdpPort: CDP_PORT, expectedChannels: { total: 328, upstream: 305, test: 23 } });
const { results, step, assert, finish } = runner;

const MOCK_WEBDAV_MODULE = path.resolve(__dirname, '..', '..', 'host', 'webdav', 'test', 'mock-webdav.mjs');
const SECRET = 'loopback-secret';
const BOOK = 'p212-book';

async function openBackupPanelFromWorkspace(cdp) {
  return await cdp.evalJson(`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const txt = (e) => (e ? (e.innerText || '') : '').replace(/\\s+/g, ' ').trim();
    if (!/本地便携存档/.test(txt(document.body))) {
      const menu = document.querySelector('button[aria-label="作品菜单"]');
      if (menu) { menu.click(); await sleep(900); }
      const item = document.querySelector('button[data-action="backup"]') || Array.from(document.querySelectorAll('button, [role="menuitem"], [role="button"], li, div')).find(e => txt(e).startsWith('项目备份'));
      if (item) { item.click(); await sleep(1600); }
    }
    const body = txt(document.body);
    const panel = (body.includes('本地便携存档') && body.includes('WebDAV'))
      ? { text: body.slice(0, 2200), writable: /可写绑定：/.test(body), unconfigured: body.includes('尚未配置 WebDAV'), originReadonly: /来源只读绑定/.test(body) }
      : null;
    return panel;
  })()`, { timeoutMs: 30000 });
}

async function main() {
  const nonce = Date.now().toString(36).slice(-5);
  const projectName = 'WebDAV云备份作品-' + nonce;
  results.meta.nonce = nonce;
  results.meta.projectName = projectName;

  const { startMockWebDav } = await import(pathToFileURL(MOCK_WEBDAV_MODULE).href);
  const dav = await startMockWebDav();
  const port = new URL(dav.baseUrl).port;
  adb('shell', 'am', 'force-stop', H.PKG);
  await sleep(400);
  adb('reverse', 'tcp:' + port, 'tcp:' + port);
  const reverseList = adb('reverse', '--list').out;
  results.environment.mockWebDav = { baseUrl: dav.baseUrl, port, reverse: reverseList.includes('tcp:' + port) };
  assert(reverseList.includes('tcp:' + port), 'adb reverse 未建立: ' + reverseList);

  const app = await startApp({ cdpPort: CDP_PORT, clearData: true });
  let cdp = app.cdp;
  results.meta.pid = app.pid;
  runAsSh('mkdir -p files/projects');

  let project = null;
  let session = null;
  let accountId = null;
  let generationId = null;

  await step('boot.webdav_ready', '冷启动：328 通道（305 上游 + 23 host:*）、cloud-backup 8 通道注册、CSP、真实 Keystore（pk_master_key_file）', async () => {
    const r = await cdp.evalJson(`(async () => {
      const info = await window.aiNovelAPI.invoke('host:runtime-info');
      const diag = await window.aiNovelAPI.invoke('host:diagnostics');
      const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
      return { info, diag, csp: csp ? csp.content : null };
    })()`);
    assert(r.info.channels.total === 328 && r.info.channels.upstream === 305 && r.info.channels.test === 23, '通道数应为 328=305+23', { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test });
    for (const ch of ['cloud-backup:view', 'cloud-backup:connect', 'cloud-backup:confirm-binding', 'cloud-backup:backup', 'cloud-backup:list', 'cloud-backup:restore-copy', 'cloud-backup:cancel', 'cloud-backup:clear-credential']) {
      assert(r.info.channels.upstreamChannels.includes(ch), '缺少通道 ' + ch);
    }
    assert(r.csp && /default-src 'self'/.test(r.csp), 'CSP meta 缺失', r.csp);
    assert(r.diag.safeStorage.available === true && r.diag.safeStorage.real === true && r.diag.safeStorage.source === 'pk_master_key_file', 'Keystore 应为真机主密钥文件', r.diag.safeStorage);
    results.environment.boot = { channels: { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test }, safeStorage: r.diag.safeStorage, csp: r.csp.slice(0, 140) };
    return results.environment.boot;
  });

  await step('project.create_open', '上游 project:create/open 创建真实项目（含 ProjectCore/草稿）', async () => {
    const projectsDir = HOST_DATA_DIR + '/projects';
    await invokeHost(cdp, 'host:dialog-queue', { kind: 'pickDirectory', value: { canceled: false, filePaths: [projectsDir] } });
    const grant = await invokeHost(cdp, 'dialog:select-folder', 'project-create');
    assert(grant && grant.grantId, 'dialog:select-folder 失败', grant);
    const created = await invokeHost(cdp, 'project:create', { name: projectName, parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' }, 'webdav-e2e-create-1');
    assert(created && created.success === true && created.projectId, 'project:create 失败', created);
    const opened = await invokeHost(cdp, 'project:open', created.projectPath, 'webdav-e2e-open-1');
    assert(opened && opened.success === true && opened.project && opened.project.sessionLease, 'project:open 失败', opened);
    session = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
    project = { projectId: opened.project.id, projectPath: opened.project.path, session };
    await invokeHost(cdp, 'db:project-core-update', { writingStyle: '云备份冷峻风格', coreOutline: 'P2-12 WebDAV 存档测试大纲。' }, project.projectPath, session);
    const draftContent = '第一章 云端备份\n\n雪落了三日，铜镜里多了一道影子。';
    await invokeHost(cdp, 'db:draft-create', { chapterNumber: 1, version: 1, source: 'write', content: draftContent, wordCount: Array.from(draftContent).length }, project.projectPath, session);
    return { projectId: project.projectId, projectPath: project.projectPath };
  });

  await step('cloud.view_unconfigured', 'cloud-backup:view（项目会话）→ success:true state:unconfigured binding:null account:null（不报未知通道）', async () => {
    assert(session, '缺少 session');
    const v = await invokeHost(cdp, 'cloud-backup:view', session);
    assert(v && v.success === true && v.state === 'unconfigured' && v.binding === null && v.account === null, '未配置状态异常', v);
    return v;
  });

  await step('cloud.connect_encrypted_credentials', 'cloud-backup:connect → mock WebDAV PROPFIND 认证成功；设备端 cloud-backup-credentials.json 仅含 pkks1: 密文，无明文密码', async () => {
    const endpoint = 'http://127.0.0.1:' + port + '/dav/';
    const c = await invokeHost(cdp, 'cloud-backup:connect', { endpoint, username: 'writer', secret: SECRET });
    assert(c && c.success === true && c.state === 'connected' && c.account, 'connect 失败: ' + JSON.stringify(c), c);
    assert(c.account.endpoint === dav.baseUrl && c.account.username === 'writer' && c.account.persistence === 'os-backed' && !c.warning, 'account 字段异常', c.account);
    accountId = c.account.accountId;
    assert(/^[0-9a-f-]{36}$/.test(accountId), 'accountId 非 UUID', accountId);
    const diag = await invokeHost(cdp, 'host:diagnostics');
    const credPath = diag.paths.velaHome + '/cloud-backup-credentials.json';
    const raw = runAsCat(credPath).toString('utf8');
    assert(!raw.includes(SECRET), '凭据文件泄露明文密码', raw.slice(0, 200));
    const doc = JSON.parse(raw);
    assert(doc.version === 1 && Array.isArray(doc.accounts) && doc.accounts.length === 1 && doc.accounts[0].accountId === accountId, '凭据文件结构异常', doc);
    assert(doc.accounts[0].endpoint === dav.baseUrl && !('secret' in doc.accounts[0]), '凭据文件包含 secret 字段或端点不符', Object.keys(doc.accounts[0]));
    const decoded = Buffer.from(doc.accounts[0].encryptedSecretBase64, 'base64');
    assert(decoded.subarray(0, 6).toString('utf8') === 'pkks1:', 'encryptedSecretBase64 不是 pkks1: 密文', decoded.subarray(0, 8).toString('hex'));
    const authReq = dav.requests.find((r) => r.method === 'PROPFIND');
    assert(authReq && /^Basic /.test(authReq.headers.authorization || ''), 'mock WebDAV 未收到 PROPFIND 认证请求', dav.requests.slice(0, 3));
    results.environment.connect = { accountId, endpoint: dav.baseUrl, persistence: c.account.persistence, credentialFile: { bytes: raw.length, prefix: decoded.subarray(0, 6).toString('utf8'), plaintextLeak: raw.includes(SECRET) } };
    return results.environment.connect;
  });

  await step('cloud.confirm_binding', 'cloud-backup:confirm-binding → success:true configured（可写绑定，revision=1，cloudBookId=p212-book）', async () => {
    const cb = await invokeHost(cdp, 'cloud-backup:confirm-binding', {
      projectSession: session, localEndpointAccountId: accountId, cloudBookId: BOOK, lastSelectedParentGenerationIds: [], expectedRevision: null,
    });
    assert(cb && cb.success === true && cb.state === 'configured' && cb.binding, 'confirm-binding 失败: ' + JSON.stringify(cb), cb);
    assert(cb.binding.mode === 'writable' && cb.binding.revision === 1 && cb.binding.cloudBookId === BOOK && cb.binding.localEndpointAccountId === accountId, 'binding 字段异常', cb.binding);
    return cb.binding;
  });

  await step('cloud.backup_and_list', 'cloud-backup:backup（disclosureConfirmed=true）→ 导出+上传 archive/manifest/completion + 进度事件 + binding 推进；cloud-backup:list 列出新世代', async () => {
    await cdp.evalJson(`(() => { window.__p212CloudEvents = []; if (window.__p212OffCloud) { try { window.__p212OffCloud(); } catch (_) {} } window.__p212OffCloud = window.aiNovelAPI.on('cloud-backup:progress', function (e) { window.__p212CloudEvents.push(e); }); return true; })()`);
    const opId = crypto.randomUUID();
    const b = await invokeHost(cdp, 'cloud-backup:backup', { operationId: opId, projectSession: session, disclosureConfirmed: true });
    assert(b && b.success === true && b.state === 'backup-complete' && b.bindingSaved === true && b.generation, 'backup 失败: ' + JSON.stringify(b).slice(0, 500), b);
    assert(b.generation.cloudBookId === BOOK && b.generation.originProjectId === project.projectId && b.generation.archiveByteSize > 1000 && /^[0-9a-f]{64}$/.test(b.generation.archiveSha256), 'generation 字段异常', b.generation);
    generationId = b.generation.generationId;
    assert(/^[0-9a-f-]{36}$/.test(generationId), 'generationId 非 UUID', generationId);
    assert(b.binding && b.binding.mode === 'writable' && b.binding.revision === 2 && b.binding.lastSelectedParentGenerationIds[0] === generationId, 'binding 未推进到新世代', b.binding);
    const davKeys = [...dav.files.keys()];
    for (const suffix of ['archive.ainovel', 'manifest.json', 'completion.json']) {
      assert(davKeys.some((k) => k.includes(generationId) && k.endsWith('/' + suffix)), 'mock WebDAV 缺少 ' + suffix, davKeys);
    }
    const events = await cdp.evalJson('window.__p212CloudEvents || []');
    const backupEvents = events.filter((e) => e && e.scope === 'backup' && e.operationId === opId);
    assert(backupEvents.length >= 4 && backupEvents.some((e) => e.phase === 'staging') && backupEvents.some((e) => e.phase === 'export') && backupEvents.some((e) => e.phase === 'upload') && backupEvents.some((e) => e.phase === 'done'), 'cloud-backup 进度事件缺失', backupEvents.map((e) => e.phase));
    const list = await invokeHost(cdp, 'cloud-backup:list', { localEndpointAccountId: accountId, cloudBookId: BOOK });
    assert(list && list.success === true && list.state === 'listed' && list.generations.length === 1 && list.generations[0].generationId === generationId, 'list 结果异常', list);
    results.environment.backup = { operationId: opId, generation: { generationId, archiveByteSize: b.generation.archiveByteSize, archiveSha256: b.generation.archiveSha256, backupPoint: b.backupPoint }, binding: b.binding, progressPhases: backupEvents.map((e) => e.phase), mockFiles: davKeys.length, listCount: list.generations.length };
    return results.environment.backup;
  });

  await step('real_ui.backup_panel_connected', '真实 React UI：reload → 继续写作 → 作品菜单 → 项目备份 → 显示「可写绑定：<accountId> / p212-book」，0 异常 / 0 console.error / 0 未知通道', async () => {
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(1400);
    await H.waitUpstreamShell(cdp, 30000);
    const mark = cdp.events.length;
    await waitFor(async () => await cdp.evalJson(`(document.body.innerText || '').includes(${JSON.stringify(projectName)})`), 15000, 300, 'library shows ' + projectName);
    const enter = await openProjectViaUi(cdp, projectName);
    assert(!enter.error && enter.hasRef, 'UI 未进入项目工作区: ' + JSON.stringify(enter), enter);
    let panel = null;
    panel = await waitFor(async () => {
      const p = await openBackupPanelFromWorkspace(cdp);
      return p && (p.writable || p.unconfigured) ? p : null;
    }, 12000, 400, 'backup panel rendered');
    assert(panel.writable && !panel.unconfigured, '备份面板应显示可写绑定: ' + (panel.text || '').slice(0, 500), panel);
    assert(panel.text.includes('可写绑定：' + accountId + ' / ' + BOOK), '未显示可写绑定 account/book', panel.text.slice(0, 600));
    const shot = await cdp.shot('p2-12-webdav-ui-connected');
    const errs = collectFrom(cdp, mark);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(errs.exceptions.length === 0, 'UI 异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, 'UI console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    assert(errs.logErrors.length === 0, 'UI Log error/CSP: ' + JSON.stringify(errs.logErrors.slice(0, 3)), errs.logErrors);
    assert(unknown.length === 0, 'UI 未知通道: ' + unknown.join(','), errs.warnings);
    results.environment.uiConnected = { panelWritable: true, shot, warnings: errs.warnings.length };
    return results.environment.uiConnected;
  });

  await step('cloud.restore_copy', '刷新项目会话 → dialog:select-project-restore-target（queued 目录）→ cloud-backup:restore-copy → 下载/校验/恢复新副本（origin-readonly 绑定）+ recent + project:open 校验 ProjectCore + 进度事件', async () => {
    // UI reload 可能下发新 lease：重新 project:open 取当前会话
    const reopened = await invokeHost(cdp, 'project:open', project.projectPath, 'webdav-e2e-open-2');
    assert(reopened && reopened.success === true && reopened.project.sessionLease, '重新 project:open 失败', reopened);
    session = { projectId: reopened.project.id, leaseId: reopened.project.sessionLease, projectPath: reopened.project.path };
    const restoreParent = HOST_DATA_DIR + '/cloud-restore';
    runAsSh('rm -rf files/cloud-restore');
    runAsSh('mkdir -p files/cloud-restore');
    await invokeHost(cdp, 'host:dialog-queue', { kind: 'pickDirectory', value: { canceled: false, filePaths: [restoreParent] } });
    const grant = await invokeHost(cdp, 'dialog:select-project-restore-target', '恢复副本');
    assert(grant && /^[0-9a-f-]{36}$/.test(grant.grantId) && grant.displayName === '恢复副本', '恢复目标 grant 异常', grant);
    // UI reload 会重建页面监听：重新订阅 cloud-backup:progress
    await cdp.evalJson(`(() => { window.__p212CloudEvents = []; if (window.__p212OffCloud) { try { window.__p212OffCloud(); } catch (_) {} } window.__p212OffCloud = window.aiNovelAPI.on('cloud-backup:progress', function (e) { window.__p212CloudEvents.push(e); }); return true; })()`);
    const opId = crypto.randomUUID();
    const r = await invokeHost(cdp, 'cloud-backup:restore-copy', { operationId: opId, localEndpointAccountId: accountId, cloudBookId: BOOK, generationId, targetGrantId: grant.grantId });
    assert(r && r.success === true && r.state === 'restore-complete' && r.bindingSaved === true && r.recentProjectUpdated === true && r.receipt, 'restore-copy 失败: ' + JSON.stringify(r).slice(0, 500), r);
    assert(r.receipt.originProjectId === project.projectId && r.receipt.targetProjectId !== project.projectId && r.receipt.targetProjectRoot.startsWith(restoreParent + '/'), '恢复副本 receipt 异常', r.receipt);
    assert(r.binding && r.binding.mode === 'origin-readonly' && r.binding.lastSelectedParentGenerationIds[0] === generationId, '恢复副本绑定应为 origin-readonly', r.binding);
    const recent = await invokeHost(cdp, 'project:recent-list');
    const entry = recent.find((x) => x.projectId === r.receipt.targetProjectId);
    assert(entry && entry.path === r.receipt.targetProjectRoot, 'recent 列表缺少恢复副本', recent);
    const opened = await invokeHost(cdp, 'project:open', r.receipt.targetProjectRoot, 'webdav-e2e-open-restored');
    assert(opened && opened.success === true && opened.project && opened.project.id === r.receipt.targetProjectId, '恢复副本 project:open 失败', opened);
    const restoredCtx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
    const core = await invokeHost(cdp, 'db:project-core-get', opened.project.path, restoredCtx);
    assert(core && core.projectName === projectName && core.writingStyle === '云备份冷峻风格', '恢复副本 ProjectCore 不符', core);
    const events = await cdp.evalJson('window.__p212CloudEvents || []');
    const restoreEvents = events.filter((e) => e && e.scope === 'restore' && e.operationId === opId);
    assert(restoreEvents.length >= 4 && restoreEvents.some((e) => e.phase === 'download') && restoreEvents.some((e) => e.phase === 'restore') && restoreEvents.some((e) => e.phase === 'done'), 'restore-copy 进度事件缺失', restoreEvents.map((e) => e.phase));
    results.environment.restore = { operationId: opId, receipt: r.receipt, bindingMode: r.binding.mode, recentUpdated: r.recentProjectUpdated, progressPhases: restoreEvents.map((e) => e.phase), targetGrantId: grant.grantId };
    results.state.restoredSession = restoredCtx;
    results.state.restoredProjectId = r.receipt.targetProjectId;
    return results.environment.restore;
  });

  await step('cloud.cancel_clear_credential', 'cloud-backup:cancel（未知 UUID → cancelled:false；非法 UUID → CLOUD_BACKUP_INPUT_INVALID）；clear-credential → 绑定 unconfigured + 凭据移除；view → unconfigured', async () => {
    const cancelUnknown = await invokeHost(cdp, 'cloud-backup:cancel', crypto.randomUUID());
    assert(cancelUnknown && cancelUnknown.success === true && cancelUnknown.cancelled === false, '未知 operationId 取消应 cancelled:false', cancelUnknown);
    const cancelBad = await invokeHost(cdp, 'cloud-backup:cancel', 'not-a-uuid');
    assert(cancelBad && cancelBad.success === false && cancelBad.errorCode === 'CLOUD_BACKUP_INPUT_INVALID', '非法 operationId 应失败', cancelBad);
    const cleared = await invokeHost(cdp, 'cloud-backup:clear-credential', accountId);
    assert(cleared && cleared.success === true && cleared.state === 'unconfigured' && cleared.affectedBindings >= 1, 'clear-credential 失败', cleared);
    const diag = await invokeHost(cdp, 'host:diagnostics');
    const credRaw = runAsCat(diag.paths.velaHome + '/cloud-backup-credentials.json').toString('utf8');
    if (credRaw) {
      const doc = JSON.parse(credRaw);
      assert(!(doc.accounts || []).some((a) => a.accountId === accountId), '凭据未清除', doc);
      assert(!credRaw.includes(SECRET), '凭据文件残留明文');
    }
    const view = await invokeHost(cdp, 'cloud-backup:view', results.state.restoredSession);
    assert(view && view.success === true && view.state === 'unconfigured', 'clear 后 view 应为 unconfigured', view);
    results.environment.clear = { canceledUnknown: cancelUnknown.cancelled, cancelInvalid: cancelBad.errorCode, affectedBindings: cleared.affectedBindings, viewState: view.state };
    return results.environment.clear;
  });

  await step('real_ui.backup_panel_unconfigured', '真实 React UI：reload 后项目备份面板显示「尚未配置 WebDAV」（0 异常/0 未知通道）', async () => {
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(1400);
    await H.waitUpstreamShell(cdp, 30000);
    const mark = cdp.events.length;
    await waitFor(async () => await cdp.evalJson(`(document.body.innerText || '').includes(${JSON.stringify(projectName)})`), 15000, 300, 'library shows project');
    const enter = await openProjectViaUi(cdp, projectName);
    assert(!enter.error, 'UI 未进入项目: ' + JSON.stringify(enter), enter);
    const panel = await waitFor(async () => {
      const p = await openBackupPanelFromWorkspace(cdp);
      return p && (p.unconfigured || p.writable) ? p : null;
    }, 12000, 400, 'backup panel rendered (unconfigured)');
    assert(panel.unconfigured && !panel.writable, '清凭据后备份面板应显示尚未配置 WebDAV: ' + (panel.text || '').slice(0, 500), panel);
    const shot = await cdp.shot('p2-12-webdav-ui-unconfigured');
    const errs = collectFrom(cdp, mark);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(errs.exceptions.length === 0 && errs.consoleErrors.length === 0 && errs.logErrors.length === 0, 'UI 错误', { exceptions: errs.exceptions.slice(0, 2), consoleErrors: errs.consoleErrors.slice(0, 2), logErrors: errs.logErrors.slice(0, 2) });
    assert(unknown.length === 0, 'UI 未知通道: ' + unknown.join(','), errs.warnings);
    results.environment.uiUnconfigured = { panelUnconfigured: true, shot, warnings: errs.warnings.length };
    return results.environment.uiUnconfigured;
  });

  await step('logcat.health', 'logcat 健康：无 FATAL / hostBootFailed / uncaughtException / bridge:node-error；hostErrors 空；诊断汇总', async () => {
    const log = adb('logcat', '-d').out;
    const fatal = (log.match(/FATAL EXCEPTION[^\n]*/g) || []).slice(0, 3);
    const bootFailed = (log.match(/hostBootFailed|host 启动失败/g) || []).slice(0, 3);
    const uncaught = (log.match(/uncaughtException|unhandledRejection/g) || []).slice(0, 3);
    const nodeErr = (log.match(/bridge:node-error/g) || []).slice(0, 3);
    assert(fatal.length === 0 && bootFailed.length === 0 && uncaught.length === 0 && nodeErr.length === 0, 'logcat 异常', { fatal, bootFailed, uncaught, nodeErr });
    const diag = await invokeHost(cdp, 'host:diagnostics');
    assert((diag.hostErrors || []).length === 0, '存在 hostErrors', diag.hostErrors);
    const summary = { hostErrors: diag.hostErrors, safRequests: diag.saf.requests, updateBridge: diag.updateBridge, mockFiles: dav.files.size, mockRequests: dav.requests.length };
    results.environment.health = summary;
    return summary;
  });

  if (cdp) cdp.close();
  try { adb('reverse', '--remove', 'tcp:' + port); } catch (_) {}
  await dav.stop();
}

(async () => {
  try { await main(); } catch (e) { console.error('\n[FATAL] ' + ((e && e.stack) || e)); results.fatal = String((e && e.stack) || e).slice(0, 3000); }
  const s = finish();
  process.exitCode = s.allPassed ? 0 : 1;
  setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
})();
