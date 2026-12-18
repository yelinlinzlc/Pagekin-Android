'use strict';

/*
 * P2-12 设备端验收：项目归档（5 通道 + 3 dialog）+ 真实 SAF 导出/恢复 + T4 sourcePath 白名单 + 真实 UI 备份面板。
 * 设备：仅 MEmu `-s 127.0.0.1:21503`（Android 9 / x86_64 / WebView 104 / 1080x1920）。
 * 用例：
 *   1) boot：328 通道（305 上游 + 23 host:*）、archive/cloud/update 通道已注册、CSP meta、T3 主密钥元数据（无原始密钥）
 *   2) 通过 host:dialog-queue + 上游 project:create/open 创建真实项目（含 ProjectCore/草稿）
 *   3) dialog:select-project-archive-export（真实 SAF CREATE_DOCUMENT）→ project:archive-export → 写回 Download/*.ainovel（字节/SHA 与 receipt 一致）
 *   4) dialog:select-project-archive（真实 SAF OPEN_DOCUMENT）→ dialog:select-project-restore-target（真实 SAF 目录树）→ project:archive-restore
 *      → 恢复为新副本、recent 登记、SAF 镜像回写 Download/恢复副本/.ai-novel/project.db、project:open 可打开
 *   5) 取消：SAF 保存对话框返回键 → dialog 返回 null 不挂起
 *   6) T4：writeUriFile/writeTreeFile 的 sourcePath 白名单拒绝（shared_prefs 文件 / ../ 逃逸）→ SAF_SOURCE_DENIED
 *   7) 真实 React UI：reload → 继续写作 → 设置 → 项目备份面板（不报未知通道，显示「尚未配置 WebDAV」）→ 点「导出本地存档」→ 真实 SAF 保存 → 「本地存档已导出」
 *   8) logcat 健康 + 诊断汇总
 * 运行：node tools/archive-e2e.js
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const H = require('./p212-common');
const { adb, adbOk, adbBuffer, runAsSh, runAsCat, HOST_DATA_DIR, DOWNLOAD_DIR, sleep, sha256, createRunner, startApp, fireInvoke, readResult, invokeHost, collectFrom, unknownChannelsIn, waitFor, waitDocumentsUi, waitAppResumed, pressBack, confirmCreateDocument, selectSingleFile, pickTreeFolder, openProjectViaUi, openSettingsSection } = H;

const CDP_PORT = Number(process.env.CDP_PORT || 9231);
const runner = createRunner('archive-e2e', { cdpPort: CDP_PORT, expectedChannels: { total: 328, upstream: 305, test: 23 } });
const { results, step, assert, finish } = runner;

async function main() {
  const nonce = Date.now().toString(36).slice(-5);
  const projectName = 'P212存档作品';
  const channelExportStem = 'P212通道导出';
  const channelExportName = channelExportStem + '.ainovel';
  const restoreName = 'P212恢复副本';
  const uiExportName = projectName + '.ainovel';
  results.meta.nonce = nonce;
  results.meta.projectName = projectName;

  adb('shell', 'am', 'force-stop', H.PKG);
  await sleep(400);
  for (const old of [channelExportName, uiExportName, restoreName, 'P212恢复副本-2', 'P212取消导出.ainovel', 'p212-denied.txt', 'p212-allowed.json']) {
    adb('shell', 'rm', '-rf', DOWNLOAD_DIR + '/' + old);
  }
  const app = await startApp({ cdpPort: CDP_PORT, clearData: true });
  runAsSh('mkdir -p files/projects');
  let cdp = app.cdp;
  let pid = app.pid;
  results.meta.pid = pid;

  let project = null;
  let exportGrant = null;
  let restoreGrant = null;
  let exportUri = null;

  await step('boot.archive_ready', '冷启动：328 通道（305 上游 + 23 host:*）、archive/cloud-backup/update 通道注册、CSP meta、T3 主密钥仅指纹、启动日志 tempEnv=files/tmp', async () => {
    const r = await cdp.evalJson(`(async () => {
      const info = await window.aiNovelAPI.invoke('host:runtime-info');
      const diag = await window.aiNovelAPI.invoke('host:diagnostics');
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const mk = await P.getOrCreateMasterKey({});
      const boot = await P.getBootConfig({});
      const cspMeta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
      return { info, diag, mk, boot, csp: cspMeta ? cspMeta.content : null, pb: window.__pkBridge.info() };
    })()`);
    assert(r.info.channels.total === 328 && r.info.channels.upstream === 305 && r.info.channels.test === 23, '通道数应为 328=305+23', { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test });
    for (const ch of ['dialog:select-project-archive-export', 'dialog:select-project-archive', 'dialog:select-project-restore-target', 'project:archive-export', 'project:archive-restore', 'cloud-backup:view', 'cloud-backup:connect', 'cloud-backup:confirm-binding', 'cloud-backup:backup', 'cloud-backup:list', 'cloud-backup:restore-copy', 'cloud-backup:cancel', 'cloud-backup:clear-credential', 'update:get-state', 'update:check', 'update:download', 'update:open-release', 'update:defer-reminder', 'update:quit-and-install']) {
      assert(r.info.channels.upstreamChannels.includes(ch), '缺少通道 ' + ch);
    }
    assert(r.csp && /default-src 'self'/.test(r.csp) && /object-src 'none'/.test(r.csp), 'CSP meta 缺失/异常', r.csp);
    assert(r.diag.safeStorage.available === true && r.diag.safeStorage.real === true && r.diag.safeStorage.source === 'pk_master_key_file', 'keystore 应来自一次性主密钥文件', r.diag.safeStorage);
    assert(r.mk && r.mk.bytes === 32 && /^[0-9a-f]{64}$/.test(r.mk.fingerprint) && !Object.prototype.hasOwnProperty.call(r.mk, 'masterKeyBase64'), 'getOrCreateMasterKey 不应返回原始密钥', r.mk);
    assert(r.boot && r.boot.debug === true && r.boot.testChannels === true && r.boot.injectMasterKey === true && r.boot.allowTestKeystore === false && r.boot.channel === 'github', 'bootConfig 异常', r.boot);
    const bootKeyFiles = runAsSh('ls -la files/.pk-boot 2>&1 || true');
    assert(!/master\.key/.test(bootKeyFiles), '一次性主密钥文件应在启动后立即删除', bootKeyFiles);
    const logRaw = adb('logcat', '-d', '-s', 'NodejsPlugin:V').out;
    const startLine = logRaw.split(/\r?\n/).filter((l) => l.includes('host runtime 启动完成')).pop() || '';
    const startJson = JSON.parse(startLine.slice(startLine.indexOf('{')));
    assert(startJson.channels.total === 328 && startJson.safeStorage.available === true && startJson.safeStorage.real === true && startJson.localAppData === HOST_DATA_DIR + '/tmp' && startJson.tempEnv && startJson.tempEnv.error === null, '启动日志字段异常', { channels: startJson.channels, safe: startJson.safeStorage, localAppData: startJson.localAppData, tempEnv: startJson.tempEnv });
    results.environment.boot = { channels: { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test }, safeStorage: r.diag.safeStorage, masterKey: { bytes: r.mk.bytes, fingerprint: r.mk.fingerprint }, boot: r.boot, csp: r.csp.slice(0, 140), tempEnv: startJson.tempEnv, localAppData: startJson.localAppData };
    return results.environment.boot;
  });

  await step('project.create_open', '上游 project:create/open 创建真实项目（ProjectCore + 草稿；走 LOCALAPPDATA=files/tmp 快照目录）', async () => {
    const projectsDir = HOST_DATA_DIR + '/projects';
    await invokeHost(cdp, 'host:dialog-queue', { kind: 'pickDirectory', value: { canceled: false, filePaths: [projectsDir] } });
    const grant = await invokeHost(cdp, 'dialog:select-folder', 'project-create');
    assert(grant && grant.grantId, 'dialog:select-folder 未返回 grant', grant);
    const created = await invokeHost(cdp, 'project:create', { name: projectName, parentGrantId: grant.grantId, genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' }, 'archive-e2e-create-1');
    assert(created && created.success === true && created.projectId, 'project:create 失败', created);
    const opened = await invokeHost(cdp, 'project:open', created.projectPath, 'archive-e2e-open-1');
    assert(opened && opened.success === true && opened.project && opened.project.sessionLease, 'project:open 失败', opened);
    const session = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
    const pp = opened.project.path;
    await invokeHost(cdp, 'db:project-core-update', { writingStyle: '冷峻紧凑', coreOutline: 'P2-12 归档端到端测试大纲。' }, pp, session);
    const draftContent = '第一章 雪夜归档\n\n雪落了三日，青石镇的屋檐都压弯了。';
    await invokeHost(cdp, 'db:draft-create', { chapterNumber: 1, version: 1, source: 'write', content: draftContent, wordCount: Array.from(draftContent).length }, pp, session);
    project = { projectId: opened.project.id, projectPath: pp, session };
    results.state.project = { projectId: project.projectId, projectPath: project.projectPath };
    return { projectId: project.projectId, projectPath: pp, session };
  });

  await step('archive.export_real_saf', 'dialog:select-project-archive-export → 真实 DocumentsUI CREATE_DOCUMENT → project:archive-export → 写回 /sdcard/Download/P212通道导出.ainovel（字节数/SHA-256 与 receipt 一致；进度事件；暂存清理）', async () => {
    assert(project, '缺少 project');
    await cdp.evalJson(`(() => { window.__p212ExportEvents = []; if (window.__p212OffExport) { try { window.__p212OffExport(); } catch (_) {} } window.__p212OffExport = window.aiNovelAPI.on('portable-export:progress', function (e) { window.__p212ExportEvents.push(e); }); return true; })()`);
    await fireInvoke(cdp, 'exportDialog', 'dialog:select-project-archive-export', [channelExportStem], 180000);
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), '前台不是 DocumentsUI', fg);
    await confirmCreateDocument();
    const r = await readResult(cdp, 'exportDialog', 30000);
    assert(!r.error, 'dialog:select-project-archive-export 失败: ' + JSON.stringify(r.error), r);
    exportGrant = r.value;
    assert(exportGrant && /^[0-9a-f-]{36}$/.test(exportGrant.grantId), '导出 grant 缺失', exportGrant);
    assert(exportGrant.displayName === channelExportName, '导出 displayName 应为 ' + channelExportName + '，实际 ' + exportGrant.displayName, exportGrant);
    await fireInvoke(cdp, 'archiveExport', 'project:archive-export', [{ targetArchiveGrantId: exportGrant.grantId, projectSession: project.session, exportId: 'archive-e2e-exp-' + nonce }], 180000);
    const ex = await readResult(cdp, 'archiveExport', 120000);
    assert(!ex.error, 'project:archive-export 抛错: ' + JSON.stringify(ex.error), ex);
    const v = ex.value;
    assert(v && v.success === true && v.receipt, '归档导出失败: ' + JSON.stringify(v).slice(0, 500), v);
    assert(v.receipt.originProjectId === project.projectId && typeof v.receipt.targetSha256 === 'string' && v.receipt.targetByteSize > 1000, 'receipt 字段异常', v.receipt);
    assert(adb('shell', 'ls', '-la', DOWNLOAD_DIR + '/' + channelExportName).ok, 'SAF 回写后 Download 未出现归档文件');
    const disk = adbBuffer('exec-out', 'cat', DOWNLOAD_DIR + '/' + channelExportName);
    assert(disk.length === v.receipt.targetByteSize, 'Download 归档字节数与 receipt 不一致: disk=' + disk.length + ' receipt=' + v.receipt.targetByteSize);
    assert(sha256(disk) === v.receipt.targetSha256, 'Download 归档 SHA-256 与 receipt 不一致');
    assert(disk.subarray(0, 2).toString('utf8') === 'PK', '归档文件不是 ZIP 格式');
    const events = await cdp.evalJson('window.__p212ExportEvents || []');
    const mine = events.filter((e) => e && e.exportId === 'archive-e2e-exp-' + nonce);
    assert(mine.length >= 1 && mine.some((e) => ['snapshot', 'check', 'tidy', 'package'].includes(e.phase)), 'portable-export:progress 事件缺失', { all: events.length, mine });
    const diag = await cdp.evalJson(`(async () => await window.aiNovelAPI.invoke('host:diagnostics'))()`);
    const saveRec = (diag.saf.saves || []).find((s) => s.name === channelExportName);
    assert(saveRec && /^content:\/\//.test(saveRec.uri), 'diagnostics.saf.saves 缺少保存记录', diag.saf.saves);
    exportUri = saveRec.uri;
    const savesDir = runAsSh('ls -la files/saf-saves 2>&1 || true').out;
    assert(!savesDir.includes(channelExportName), '导出后 saf-saves 暂存文件未清理', savesDir);
    results.environment.export = { grant: exportGrant, receipt: { originProjectId: v.receipt.originProjectId, targetByteSize: v.receipt.targetByteSize, targetSha256: v.receipt.targetSha256, entryCount: v.receipt.entryCount }, diskBytes: disk.length, diskSha256: sha256(disk), progressEvents: mine.length, uri: exportUri.slice(0, 80) };
    return results.environment.export;
  });

  await step('archive.restore_real_saf', 'dialog:select-project-archive（真实 SAF 选归档）+ dialog:select-project-restore-target（真实 SAF 目录树选「下载」）→ project:archive-restore → 新副本 + recent + SAF 镜像回写 Download/P212恢复副本/.ai-novel/project.db + project:open', async () => {
    assert(project && exportGrant, '缺少前序状态');
    await fireInvoke(cdp, 'archiveDialog', 'dialog:select-project-archive', [], 180000);
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), '前台不是 DocumentsUI', fg);
    await selectSingleFile(channelExportName, [channelExportName, uiExportName]);
    const ar = await readResult(cdp, 'archiveDialog', 30000);
    assert(!ar.error, 'dialog:select-project-archive 失败: ' + JSON.stringify(ar.error), ar);
    assert(ar.value && /^[0-9a-f-]{36}$/.test(ar.value.grantId) && ar.value.displayName === channelExportName, '归档 grant 异常', ar.value);

    await fireInvoke(cdp, 'restoreTarget', 'dialog:select-project-restore-target', [restoreName], 180000);
    const fg2 = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg2.pkg), '前台不是 DocumentsUI (restore target)', fg2);
    await pickTreeFolder([channelExportName]);
    const tr = await readResult(cdp, 'restoreTarget', 30000);
    assert(!tr.error, 'dialog:select-project-restore-target 失败: ' + JSON.stringify(tr.error), tr);
    restoreGrant = tr.value;
    assert(restoreGrant && /^[0-9a-f-]{36}$/.test(restoreGrant.grantId) && restoreGrant.displayName === restoreName, '恢复目标 grant 异常', restoreGrant);

    const diagBefore = await cdp.evalJson(`(async () => await window.aiNovelAPI.invoke('host:diagnostics'))()`);
    const grantMap = (diagBefore.saf.grants || []).find((g) => g.grantId === restoreGrant.grantId);
    assert(grantMap && grantMap.kind === 'restore-target' && /^content:\/\/.*\/tree\//.test(grantMap.treeUri || ''), 'restore-target grant 未映射 treeUri', grantMap);

    await fireInvoke(cdp, 'archiveRestore', 'project:archive-restore', [{ archiveGrantId: ar.value.grantId, targetGrantId: restoreGrant.grantId }], 180000);
    const rr = await readResult(cdp, 'archiveRestore', 120000);
    assert(!rr.error, 'project:archive-restore 抛错: ' + JSON.stringify(rr.error), rr);
    const v = rr.value;
    assert(v && v.success === true && v.receipt, '归档恢复失败: ' + JSON.stringify(v).slice(0, 500), v);
    assert(v.receipt.originProjectId === project.projectId && v.receipt.targetProjectId !== project.projectId, '恢复副本 projectId 异常', v.receipt);
    assert(v.receipt.targetProjectRoot.startsWith(HOST_DATA_DIR + '/saf-trees/') && v.receipt.targetProjectRoot.endsWith('/' + restoreName), '恢复目标路径应位于 saf-trees 暂存镜像', v.receipt.targetProjectRoot);
    assert(v.recentProjectUpdated === true, 'recentProjectUpdated 应为 true', v);
    const recent = await invokeHost(cdp, 'project:recent-list');
    const entry = recent.find((x) => x.projectId === v.receipt.targetProjectId);
    assert(entry && entry.path === v.receipt.targetProjectRoot && entry.name === projectName, 'recent 列表未登记恢复副本', recent);
    // SAF mirror back to real Download
    await waitFor(() => adb('shell', 'ls', '-la', DOWNLOAD_DIR + '/' + restoreName + '/.ai-novel/project.db').ok, 6000, 250, 'Download 恢复副本镜像 project.db');
    const mirroredDb = adbBuffer('exec-out', 'cat', DOWNLOAD_DIR + '/' + restoreName + '/.ai-novel/project.db');
    assert(mirroredDb.length > 1000 && mirroredDb.subarray(0, 15).toString('utf8') === 'SQLite format 3', 'SAF 镜像回写的 project.db 非法', mirroredDb.length);
    assert(v.safMirror && v.safMirror.mirrored === true && v.safMirror.files >= 1 && v.safMirror.errors === 0, 'safMirror 结果异常', v.safMirror);
    // open restored copy via upstream project:open and read ProjectCore (name preserved)
    const opened = await invokeHost(cdp, 'project:open', v.receipt.targetProjectRoot, 'archive-e2e-open-restored');
    assert(opened && opened.success === true && opened.project && opened.project.id === v.receipt.targetProjectId && opened.project.sessionLease, '恢复副本 project:open 失败', opened);
    const restoredCtx = { projectId: opened.project.id, leaseId: opened.project.sessionLease, projectPath: opened.project.path };
    const core = await invokeHost(cdp, 'db:project-core-get', opened.project.path, restoredCtx);
    assert(core && core.projectName === projectName && core.writingStyle === '冷峻紧凑', '恢复副本 ProjectCore 内容不符', core);
    results.environment.restore = { archiveGrant: ar.value, targetGrant: restoreGrant, receipt: v.receipt, recentEntry: entry, safMirror: v.safMirror, mirroredDbBytes: mirroredDb.length, openedProjectId: opened.project.id };
    return results.environment.restore;
  });

  await step('archive.cancel_dialog', '取消：dialog:select-project-archive-export 打开 SAF 保存对话框 → 返回键取消 → 返回 null、宿主/原生不挂起', async () => {
    await fireInvoke(cdp, 'exportCancel', 'dialog:select-project-archive-export', ['P212取消导出'], 120000);
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), '前台不是 DocumentsUI', fg);
    await sleep(400);
    pressBack();
    await waitAppResumed(10000);
    const r = await readResult(cdp, 'exportCancel', 15000);
    assert(!r.error, '取消不应抛错: ' + JSON.stringify(r.error), r);
    assert(r.value === null, '取消应返回 null，实际 ' + JSON.stringify(r.value));
    const diag = await cdp.evalJson(`(async () => { const d = await window.aiNovelAPI.invoke('host:diagnostics'); const n = await window.Capacitor.Plugins.PagekinPlatform.getSafState({}); return { saf: d.saf, nativeBusy: n.busy }; })()`);
    assert(diag.saf.pending === 0 && diag.nativeBusy === false && diag.saf.canceled >= 1, '取消后挂起/原生状态异常', { pending: diag.saf.pending, canceled: diag.saf.canceled, nativeBusy: diag.nativeBusy });
    return { canceled: true, saf: { requests: diag.saf.requests, canceled: diag.saf.canceled, pending: diag.saf.pending }, nativeBusy: diag.nativeBusy };
  });

  await step('security.saf_source_whitelist', 'P2-12 T4/M-03：writeUriFile/writeTreeFile 的 sourcePath 根白名单——读取 shared_prefs 或 ../ 逃逸均返回 SAF_SOURCE_DENIED，不写出任何文件', async () => {
    assert(exportUri && restoreGrant, '缺少 exportUri/restoreGrant');
    const prefsPath = '/data/data/' + H.PKG + '/shared_prefs/pagekin_saf_prefs.xml';
    const r1 = await invokeHost(cdp, 'host:saf-probe', { action: 'writeUriFile', params: { uri: exportUri, sourcePath: prefsPath }, timeoutMs: 15000 });
    assert(r1 && r1.ok === false && r1.error && r1.error.code === 'SAF_SOURCE_DENIED', '读取 shared_prefs 应被 SAF_SOURCE_DENIED 拒绝', r1);
    const r2 = await invokeHost(cdp, 'host:saf-probe', { action: 'writeUriFile', params: { uri: exportUri, sourcePath: HOST_DATA_DIR + '/saf-inbox/../shared_prefs/pagekin_saf_prefs.xml' }, timeoutMs: 15000 });
    assert(r2 && r2.ok === false && r2.error && r2.error.code === 'SAF_SOURCE_DENIED', '../ 逃逸 sourcePath 应被 SAF_SOURCE_DENIED 拒绝', r2);
    const diag = await cdp.evalJson(`(async () => await window.aiNovelAPI.invoke('host:diagnostics'))()`);
    const grantMap = (diag.saf.grants || []).find((g) => g.grantId === restoreGrant.grantId);
    assert(grantMap && grantMap.treeUri, '缺少 restore-target treeUri');
    const deniedName = 'p212-denied.txt';
    adb('shell', 'rm', '-f', DOWNLOAD_DIR + '/' + deniedName);
    const r3 = await invokeHost(cdp, 'host:saf-probe', { action: 'writeTreeFile', params: { treeUri: grantMap.treeUri, relativePath: deniedName, sourcePath: prefsPath }, timeoutMs: 15000 });
    assert(r3 && r3.ok === false && r3.error && r3.error.code === 'SAF_SOURCE_DENIED', 'writeTreeFile sourcePath 越权应返回 SAF_SOURCE_DENIED', r3);
    assert(!adb('shell', 'ls', DOWNLOAD_DIR + '/' + deniedName).ok, '被拒 sourcePath 不应写出文件');
    // 白名单内的不存在文件：报 SAF_SOURCE_MISSING（与越权拒绝区分），不崩溃、不创建目标文档
    const r4 = await invokeHost(cdp, 'host:saf-probe', { action: 'writeTreeFile', params: { treeUri: grantMap.treeUri, relativePath: 'p212-allowed.json', sourcePath: HOST_DATA_DIR + '/saf-trees/p212-missing.tmp' }, timeoutMs: 15000 });
    assert(r4 && r4.ok === false && r4.error && r4.error.code === 'SAF_SOURCE_MISSING', '白名单内缺失文件应返回 SAF_SOURCE_MISSING', r4);
    assert(!adb('shell', 'ls', DOWNLOAD_DIR + '/p212-allowed.json').ok, '缺失源文件不应创建目标文档');
    const diag2 = await cdp.evalJson(`(async () => await window.aiNovelAPI.invoke('host:diagnostics'))()`);
    results.environment.whitelist = { sharedPrefs: r1.error, traversal: r2.error, treePrefs: r3.error, hostErrors: diag2.hostErrors.filter((e) => /saf\.write(Uri|Tree)File/.test(e.where)).slice(-6) };
    return results.environment.whitelist;
  });

  await step('real_ui.backup_panel_export', '真实 React UI：reload → 继续写作 → 设置 → 项目备份（显示本地便携存档/WebDAV/尚未配置 WebDAV，0 未知通道/0 异常）→ 点「导出本地存档」→ 真实 SAF 保存 →「本地存档已导出」', async () => {
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(1400);
    await H.waitUpstreamShell(cdp, 30000);
    const mark = cdp.events.length;
    await waitFor(async () => await cdp.evalJson(`(document.body.innerText || '').includes(${JSON.stringify(projectName)})`), 15000, 300, 'library shows ' + projectName);
    const enter = await openProjectViaUi(cdp, projectName);
    assert(!enter.error && enter.hasRef, 'UI 未进入项目工作区: ' + JSON.stringify(enter), enter);
    // 工作区：作品菜单 → 项目备份（上游移动 UI 的实际入口，直达设置-项目备份页）
    const openedBackup = await cdp.evalJson(`(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const txt = (e) => (e ? (e.innerText || '') : '').replace(/\\s+/g, ' ').trim();
      const menu = document.querySelector('button[aria-label="作品菜单"]');
      if (menu) { menu.click(); await sleep(900); }
      const item = document.querySelector('button[data-action="backup"]') || Array.from(document.querySelectorAll('button, [role="menuitem"], [role="button"], li, div')).find(e => txt(e).startsWith('项目备份'));
      if (item) { item.click(); await sleep(1600); }
      return { menuClicked: !!menu, itemClicked: !!item, topbar: txt(document.querySelector('.pk-m-topbar')), body: txt(document.body).slice(0, 300) };
    })()`);
    assert(openedBackup.itemClicked, '作品菜单中未找到「项目备份」入口', openedBackup);
    const panel = await waitFor(async () => {
      const s = await cdp.evalJson(`(() => { const t = (document.body.innerText || '').replace(/\\s+/g, ' '); return (t.includes('本地便携存档') && t.includes('WebDAV') && (t.includes('尚未配置 WebDAV') || t.includes('可写绑定'))) ? { text: t.slice(0, 1800) } : null; })()`);
      return s;
    }, 12000, 400, 'backup panel rendered');
    assert(panel.text.includes('尚未配置 WebDAV'), '备份面板应显示未配置状态', panel.text.slice(0, 500));
    // click 导出本地存档 → real SAF CREATE_DOCUMENT
    const clicked = await cdp.evalJson(`(() => { const txt = (el) => (el ? (el.innerText || '') : '').replace(/\\s+/g, ' ').trim(); const b = Array.from(document.querySelectorAll('button')).find(x => txt(x).includes('导出本地存档')); if (!b) return false; b.click(); return true; })()`);
    assert(clicked === true, '未找到「导出本地存档」按钮');
    const fg = await waitDocumentsUi(12000);
    assert(/documentsui/i.test(fg.pkg), 'UI 导出后前台不是 DocumentsUI', fg);
    await confirmCreateDocument();
    const done = await waitFor(async () => {
      const s = await cdp.evalJson(`(() => { const t = (document.body.innerText || '').replace(/\\s+/g, ' '); return t.includes('本地存档已导出') ? { text: t.slice(-400) } : null; })()`);
      return s;
    }, 30000, 400, 'UI notice 本地存档已导出');
    await waitFor(() => adb('shell', 'ls', '-la', DOWNLOAD_DIR + '/' + uiExportName).ok, 6000, 250, 'Download UI export file');
    const disk = adbBuffer('exec-out', 'cat', DOWNLOAD_DIR + '/' + uiExportName);
    assert(disk.length > 1000 && disk.subarray(0, 2).toString('utf8') === 'PK', 'UI 导出归档文件非法', disk.length);
    const shot = await cdp.shot('p2-12-archive-ui-backup-export');
    const errs = collectFrom(cdp, mark);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(errs.exceptions.length === 0, 'UI 导出出现页面异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0, 'UI 导出出现 console.error: ' + JSON.stringify(errs.consoleErrors.slice(0, 2)), errs.consoleErrors);
    assert(errs.logErrors.length === 0, 'UI 导出出现 Log error/CSP 违例: ' + JSON.stringify(errs.logErrors.slice(0, 3)), errs.logErrors);
    assert(unknown.length === 0, 'UI 出现未知通道: ' + unknown.join(','), errs.warnings);
    results.environment.ui = { project: projectName, panelNotice: '尚未配置 WebDAV', exportNotice: done.text.slice(-120), file: uiExportName, bytes: disk.length, shot, warnings: errs.warnings.length };
    return results.environment.ui;
  });

  await step('logcat.health', 'logcat 健康：无 FATAL / hostBootFailed / uncaughtException / bridge:node-error；无非预期 hostErrors；最终诊断汇总', async () => {
    const log = adb('logcat', '-d').out;
    const fatal = (log.match(/FATAL EXCEPTION[^\n]*/g) || []).slice(0, 3);
    const bootFailed = (log.match(/hostBootFailed|host 启动失败/g) || []).slice(0, 3);
    const uncaught = (log.match(/uncaughtException|unhandledRejection/g) || []).slice(0, 3);
    const nodeErr = (log.match(/bridge:node-error/g) || []).slice(0, 3);
    assert(fatal.length === 0 && bootFailed.length === 0 && uncaught.length === 0 && nodeErr.length === 0, 'logcat 出现异常', { fatal, bootFailed, uncaught, nodeErr });
    const diag = await cdp.evalJson(`(async () => await window.aiNovelAPI.invoke('host:diagnostics'))()`);
    const unexpected = (diag.hostErrors || []).filter((e) => !/^saf\.(writeUriFile|writeTreeFile)/.test(e.where));
    assert(unexpected.length === 0, '存在非预期 hostErrors', unexpected);
    const exportSave = (diag.saf.saves || []).find((s) => s.name === channelExportName);
    assert(diag.saf.saves && diag.saf.saves.length >= 2, 'saf.saves 记录不足', diag.saf.saves);
    const summary = { hostErrors: diag.hostErrors, saf: { requests: diag.saf.requests, ok: diag.saf.ok, canceled: diag.saf.canceled, errors: diag.saf.errors, pending: diag.saf.pending, grants: diag.saf.grants.map((g) => ({ grantId: g.grantId, kind: g.kind, displayName: g.displayName })) } };
    results.environment.health = summary;
    return summary;
  });

  if (cdp) cdp.close();
}

(async () => {
  try { await main(); } catch (e) { console.error('\n[FATAL] ' + ((e && e.stack) || e)); results.fatal = String((e && e.stack) || e).slice(0, 3000); }
  const s = finish();
  process.exitCode = s.allPassed ? 0 : 1;
  setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
})();
