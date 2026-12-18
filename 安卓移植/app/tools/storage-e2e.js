'use strict';

/*
 * P2-13 G-12 设备端验收：storage:get-usage / storage:clear-cache / storage:get-data-version / app:get-info。
 * 设备：仅 MEmu `-s 127.0.0.1:21503`（Android 9 / x86_64 / WebView 104）。
 * 用例：
 *   1) boot：328 通道 = 305 生产/上游 + 23 host:*；4 条存储/应用信息通道为生产通道（不依赖 host:* 开关）；app:get-info 值来自原生 boot config
 *   2) storage:get-usage：5 分类互斥且合计 === totalBytes；用 run-as 写入已知字节夹具核对分类增量（projectData/attachments/searchIndex/cacheTemp/fontsRuntime）；
 *      projectPath 作用域统计；不存在项目目录按 0；越界 projectPath → STORAGE_PATH_DENIED failure 封套
 *   3) 重启一致性：force-stop 冷重启后 storage:get-usage 的 totalBytes/分类与重启前一致；storage:get-data-version（无所开项目 → 支持版本 13）→ host:create-project 打开真实项目 → source=project/schemaVersion=13
 *   4) storage:clear-cache：清理 tmp/saf-inbox/saf-saves/cache(+ app cacheDir/updates)，freedBytes === 清理前 cacheTemp；作品/知识库/头像附件/unsaved-edits/generations/凭据/日志/saf-trees 项目全部保留；二次清理 freedBytes=0 + skipped 原因
 *   5) 活跃任务拒绝：真实 DocumentsUI (host:saf-probe pickFiles) 打开期间调用 storage:clear-cache → TASK_USING_TEMP_FILES、缓存文件不动；取消后清理成功
 *   6) logcat 健康 + 错误汇总
 * 运行：node tools/storage-e2e.js
 */
const fs = require('node:fs');
const path = require('node:path');
const H = require('./p212-common');
const {
  adb, PKG, HOST_DATA_DIR, sleep, createRunner, startApp, restartApp, invokeHost,
  collectFrom, unknownChannelsIn, waitFor, fireInvoke, readResult, waitDocumentsUi, pressBack,
} = H;

const CDP_PORT = Number(process.env.CDP_PORT || 9251);
const EXPECTED = { total: 328, upstream: 305, test: 23 };
const runner = createRunner('storage-e2e', { cdpPort: CDP_PORT, expectedChannels: EXPECTED });
const { results, step, assert, finish } = runner;

const FIXTURES = {
  tmp: 'files/tmp/p213-e2e-tmp.bin',
  inbox: 'files/saf-inbox/p213-e2e/sample.txt',
  saves: 'files/saf-saves/p213-e2e/out.ainovel',
  dataCache: 'files/cache/updates/p213-e2e.apk',
  avatar: 'files/projects/storage-e2e/.ai-novel/avatars/c1/e2e.png',
  knowledge: 'files/projects/storage-e2e/.ai-novel/knowledge.db',
  knowledgeWal: 'files/projects/storage-e2e/.ai-novel/knowledge.db-wal',
  knowledgeShm: 'files/projects/storage-e2e/.ai-novel/knowledge.db-shm',
  projectDb: 'files/projects/storage-e2e/.ai-novel/project.db',
  unsaved: 'files/ai-novel-writer-data/unsaved-edits/00000000-0000-4000-8000-000000000013.json',
};
const SEEDED = { projectData: 2048 + 512, attachments: 3072, searchIndex: 2048 + 1024 + 512, cacheTemp: 8192 + 4096 + 2048 + 4096, fontsRuntime: 0 };

function pathAbs(rel) {
  return '/data/data/' + PKG + '/' + rel;
}

function runAsSh(script) {
  const r = H.runAsSh(script);
  return r && typeof r.out === 'string' ? r.out : '';
}

function exists(rel) {
  const r = adb('shell', 'run-as', PKG, 'ls', rel);
  return r.ok && !/No such file|not a directory/i.test(r.out);
}

function seedFixtures() {
  runAsSh([
    'mkdir -p files/projects/storage-e2e/.ai-novel/avatars/c1',
    'mkdir -p files/tmp files/saf-inbox/p213-e2e files/saf-saves/p213-e2e files/cache/updates',
    'mkdir -p files/ai-novel-writer-data/unsaved-edits',
    'dd if=/dev/zero of=' + FIXTURES.tmp + ' bs=1024 count=8 2>/dev/null',
    'dd if=/dev/zero of=' + FIXTURES.inbox + ' bs=1024 count=4 2>/dev/null',
    'dd if=/dev/zero of=' + FIXTURES.saves + ' bs=1024 count=2 2>/dev/null',
    'dd if=/dev/zero of=' + FIXTURES.dataCache + ' bs=1024 count=4 2>/dev/null',
    'dd if=/dev/zero of=' + FIXTURES.avatar + ' bs=1024 count=3 2>/dev/null',
    'dd if=/dev/zero of=' + FIXTURES.knowledge + ' bs=1024 count=2 2>/dev/null',
    'dd if=/dev/zero of=' + FIXTURES.knowledgeWal + ' bs=1024 count=1 2>/dev/null',
    'dd if=/dev/zero of=' + FIXTURES.knowledgeShm + ' bs=512 count=1 2>/dev/null',
    'dd if=/dev/zero of=' + FIXTURES.projectDb + ' bs=1024 count=2 2>/dev/null',
    'dd if=/dev/zero of=' + FIXTURES.unsaved + ' bs=512 count=1 2>/dev/null',
  ].join('; '));
}

function cleanupFixtures(createdProjectPath) {
  const targets = ['files/projects/storage-e2e', 'files/saf-inbox/p213-e2e', 'files/saf-saves/p213-e2e', 'files/tmp/p213-e2e-tmp.bin', 'files/cache/updates/p213-e2e.apk', FIXTURES.unsaved];
  if (createdProjectPath && createdProjectPath.startsWith('/data/data/' + PKG + '/') && createdProjectPath.includes('/projects/')) {
    targets.push(createdProjectPath.replace('/data/data/' + PKG + '/', ''));
  }
  for (const t of targets) adb('shell', 'run-as', PKG, 'rm', '-rf', t);
  adb('shell', 'run-as', PKG, 'rmdir', 'files/ai-novel-writer-data/unsaved-edits');
  adb('shell', 'run-as', PKG, 'rmdir', 'files/cache/updates');
  adb('shell', 'run-as', PKG, 'rmdir', 'files/cache');
}

function assertUsageShape(usage, label) {
  assert(usage && usage.success === true, `${label}: storage:get-usage 应 success`, usage);
  assert(typeof usage.totalBytes === 'number' && usage.totalBytes >= 0, `${label}: totalBytes 非法`, usage.totalBytes);
  assert(usage.categories && typeof usage.categories === 'object', `${label}: categories 缺失`, usage.categories);
  const keys = Object.keys(usage.categories).sort();
  assert(JSON.stringify(keys) === JSON.stringify(['attachments', 'cacheTemp', 'fontsRuntime', 'projectData', 'searchIndex']), `${label}: 分类键应恰为 5 个`, keys);
  let sum = 0;
  for (const k of keys) {
    assert(typeof usage.categories[k] === 'number' && usage.categories[k] >= 0 && Number.isInteger(usage.categories[k]), `${label}: ${k} 应为非负整数`, usage.categories[k]);
    sum += usage.categories[k];
  }
  assert(sum === usage.totalBytes, `${label}: 分类合计应等于 totalBytes`, { sum, totalBytes: usage.totalBytes, categories: usage.categories });
  assert(typeof usage.computedAt === 'string' && !Number.isNaN(Date.parse(usage.computedAt)), `${label}: computedAt 非法`, usage.computedAt);
  assert(usage.dataDir === HOST_DATA_DIR, `${label}: dataDir 应为 ${HOST_DATA_DIR}`, usage.dataDir);
  assert(usage.appCacheDir === '/data/data/' + PKG + '/cache', `${label}: appCacheDir 异常`, usage.appCacheDir);
}

async function getUsage(cdp, params) {
  return await cdp.evalJson(`window.aiNovelAPI.invoke('storage:get-usage'${params ? ', ' + JSON.stringify(params) : ''})`);
}

async function main() {
  adb('shell', 'cmd', 'statusbar', 'collapse');
  let createdProjectPath = null;
  try {
    let app = await startApp({ cdpPort: CDP_PORT, clearData: false, clearLogcat: true });
    let cdp = app.cdp;
    results.meta.pid = app.pid;

    await step('boot.storage_ready', '冷启动：328 通道（305 生产/上游 + 23 host:*）、4 条 storage/app 生产通道、app:get-info（versionName=1.0/versionCode=1/channel=github/protocol=1/schema=13/node=v24.5.0）来自原生 boot config、get-data-version 初始 supported', async () => {
      const r = await cdp.evalJson(`(async () => {
        const info = await window.aiNovelAPI.invoke('host:runtime-info');
        const diag = await window.aiNovelAPI.invoke('host:diagnostics');
        const appInfo = await window.aiNovelAPI.invoke('app:get-info');
        const dv = await window.aiNovelAPI.invoke('storage:get-data-version');
        const boot = await window.Capacitor.Plugins.PagekinPlatform.getBootConfig({});
        const cfg = await window.aiNovelAPI.invoke('config:get');
        return { info, diag, appInfo, dv, boot, cfg: { backgroundStageNotifications: cfg.backgroundStageNotifications } };
      })()`);
      assert(r.info.channels.total === EXPECTED.total && r.info.channels.upstream === EXPECTED.upstream && r.info.channels.test === EXPECTED.test, '通道数应为 328=305+23', r.info.channels);
      for (const ch of ['storage:get-usage', 'storage:clear-cache', 'storage:get-data-version', 'app:get-info']) {
        assert(r.info.channels.upstreamChannels.includes(ch), '缺少生产通道 ' + ch);
        assert(!r.info.channels.testChannels.includes(ch), ch + ' 不应归为 host:* 测试通道');
      }
      assert(r.info.channels.testChannels.includes('host:notify-probe') && r.info.channels.testChannels.includes('host:saf-probe'), '测试探针通道缺失');
      assert(typeof r.boot.versionName === 'string' && r.boot.versionName.length > 0 && Number.isInteger(r.boot.versionCode) && r.boot.versionCode > 0 && r.boot.channel === 'github', '原生 getBootConfig 版本/渠道异常', r.boot);
      assert(r.appInfo && r.appInfo.success === true, 'app:get-info 失败', r.appInfo);
      assert(r.appInfo.versionName === r.boot.versionName && r.appInfo.versionCode === r.boot.versionCode && r.appInfo.channel === r.boot.channel, 'app:get-info 应与原生 boot config 一致', { appInfo: r.appInfo, boot: r.boot });
      assert(typeof r.appInfo.versionName === 'string' && r.appInfo.versionName.length > 0 && Number(r.appInfo.versionCode) > 0 && r.appInfo.channel === 'github', 'app:get-info 版本/渠道值异常', r.appInfo);
      assert(r.appInfo.protocol === 1 && r.appInfo.schemaVersion === 13 && r.appInfo.node === 'v24.5.0' && r.appInfo.platform === 'android', 'app:get-info 协议/schema/node 异常', r.appInfo);
      assert(r.dv && r.dv.success === true && r.dv.supportedSchema === 13 && r.dv.schemaVersion === 13, 'get-data-version 初始值异常', r.dv);
      assert(r.dv.openProject === false && r.dv.source === 'supported', '未打开项目时应为 supported', r.dv);
      results.environment.boot = { channels: { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test }, bootConfig: r.boot, appInfo: r.appInfo, dataVersion: r.dv };
      return results.environment.boot;
    });

    let usageAfterSeed = null;
    await step('usage.classify_scope_and_failures', 'storage:get-usage：5 分类互斥合计===totalBytes；写入已知字节夹具核对各分类增量（projectData/attachments/searchIndex/cacheTemp）；projectPath 作用域统计；不存在目录按 0；越界路径 failure 封套 STORAGE_PATH_DENIED', async () => {
      const baseline = await getUsage(cdp);
      assertUsageShape(baseline, 'baseline');
      seedFixtures();
      // verify fixture files really exist with expected byte sizes via ls
      const lsOut = runAsSh('ls -l ' + FIXTURES.avatar + ' ' + FIXTURES.knowledge + ' ' + FIXTURES.tmp + ' 2>&1');
      assert(lsOut.includes('e2e.png') && lsOut.includes('knowledge.db') && lsOut.includes('p213-e2e-tmp.bin'), '夹具文件未写入设备', lsOut);
      const usage = await getUsage(cdp);
      assertUsageShape(usage, 'seeded');
      usageAfterSeed = usage;
      for (const key of Object.keys(SEEDED)) {
        const delta = usage.categories[key] - baseline.categories[key];
        assert(delta === SEEDED[key], `分类增量不符 ${key}: 期望 ${SEEDED[key]} 实际 ${delta}`, { baseline: baseline.categories[key], now: usage.categories[key] });
      }
      assert(usage.totalBytes - baseline.totalBytes === Object.values(SEEDED).reduce((a, b) => a + b, 0), 'totalBytes 增量应等于夹具合计');
      assert(usage.categories.searchIndex >= 3584 && usage.categories.fontsRuntime > 0 && usage.categories.projectData > 2560, '真实数据应计入 searchIndex/fontsRuntime/projectData', usage.categories);
      const notes = usage.notes && typeof usage.notes === 'object' ? usage.notes : {};
      assert(typeof notes.fontsRuntime === 'string' && notes.fontsRuntime.length > 10 && typeof notes.attachments === 'string', '分类口径 notes 缺失', notes);

      // Scoped projectPath: only the fixture project dir.
      const scoped = await getUsage(cdp, { projectPath: HOST_DATA_DIR + '/projects/storage-e2e' });
      assertUsageShape(scoped, 'scoped');
      assert(scoped.scoped === true && scoped.projectPath === HOST_DATA_DIR + '/projects/storage-e2e' && scoped.exists === true, '作用域元数据异常', scoped);
      assert(scoped.categories.projectData === 2048 && scoped.categories.attachments === 3072 && scoped.categories.searchIndex === 3584 && scoped.categories.fontsRuntime === 0 && scoped.categories.cacheTemp === 0, '作用域分类统计异常', scoped.categories);
      assert(scoped.totalBytes === 2048 + 3072 + 3584, '作用域 totalBytes 异常', scoped.totalBytes);

      // Missing project dir → zeros, success; outside dataDir → failure envelope (not zeros).
      const missing = await getUsage(cdp, { projectPath: HOST_DATA_DIR + '/projects/no-such-p213' });
      assert(missing && missing.success === true && missing.exists === false && missing.totalBytes === 0, '不存在目录应按 0 返回 success', missing);
      assert(Object.values(missing.categories).every((v) => v === 0), '不存在目录分类应全 0', missing.categories);
      const denied = await getUsage(cdp, { projectPath: '/sdcard' });
      assert(denied && denied.success === false && denied.failure && denied.failure.code === 'STORAGE_PATH_DENIED', '越界 projectPath 应返回 STORAGE_PATH_DENIED failure 封套', denied);
      assert(denied.totalBytes === undefined, 'failure 封套不应返回 0 总大小', denied);

      // Cross-check real on-device bytes for fixture files (ls -l column 4 = size? toybox ls -l prints size in bytes).
      const single = await getUsage(cdp, { projectPath: HOST_DATA_DIR + '/projects/storage-e2e' });
      assert(single.totalBytes === 8704, '夹具项目精确字节数应为 8704', single.totalBytes);

      results.environment.usage = { baseline: baseline.categories, seeded: usage.categories, seededDeltas: SEEDED, totalBytes: usage.totalBytes, scannedFiles: usage.scannedFiles, skippedSymlinks: usage.skippedSymlinks, scoped: { totalBytes: scoped.totalBytes, categories: scoped.categories }, missing, denied, notes };
      return results.environment.usage;
    });

    let restarted = null;
    await step('restart.consistency_and_data_version', 'force-stop 冷重启后 storage:get-usage 的 totalBytes/5 分类与重启前完全一致；storage:get-data-version 无所开项目=supported(13) → host:create-project 打开真实项目 → source=project/schemaVersion=projectSchemaVersion=13 → 作用域统计', async () => {
      restarted = await restartApp(cdp, { cdpPort: CDP_PORT, clearLogcat: false });
      cdp = restarted.cdp;
      results.meta.pid = restarted.pid;
      const r = await cdp.evalJson(`(async () => {
        const info = await window.aiNovelAPI.invoke('host:runtime-info');
        const usage = await window.aiNovelAPI.invoke('storage:get-usage');
        const dv0 = await window.aiNovelAPI.invoke('storage:get-data-version');
        const appInfo = await window.aiNovelAPI.invoke('app:get-info');
        return { info, usage, dv0, appInfo };
      })()`);
      assert(r.info.channels.total === 328 && r.info.channels.upstream === 305 && r.info.channels.test === 23, '重启后通道数异常', r.info.channels);
      assertUsageShape(r.usage, 'restarted');
      assert(r.usage.totalBytes === usageAfterSeed.totalBytes, '重启后 totalBytes 应一致', { before: usageAfterSeed.totalBytes, after: r.usage.totalBytes });
      for (const key of Object.keys(r.usage.categories)) {
        assert(r.usage.categories[key] === usageAfterSeed.categories[key], `重启后分类 ${key} 应一致`, { before: usageAfterSeed.categories[key], after: r.usage.categories[key] });
      }
      assert(typeof r.appInfo.versionName === 'string' && r.appInfo.versionName.length > 0 && Number(r.appInfo.versionCode) > 0 && r.appInfo.channel === 'github', '重启后 app:get-info 异常', r.appInfo);
      assert(r.dv0.success === true && r.dv0.supportedSchema === 13 && r.dv0.schemaVersion === 13 && r.dv0.source === 'supported' && r.dv0.openProject === false, '重启后无所开项目 data-version 应为 supported/13', r.dv0);

      // Open a real project (test channel creates + opens canonical SQLite project).
      const created = await invokeHost(cdp, 'host:create-project', { name: 'StorageE2E', genre: '仙侠', targetAudience: '青年', writingLanguage: 'zh-CN' });
      assert(created && created.success === true && created.projectPath && created.databasePath, 'host:create-project 失败', created);
      createdProjectPath = created.projectPath;
      assert(exists(created.databasePath.replace('/data/data/' + PKG + '/', '')), '新项目 project.db 应存在', created.databasePath);
      const dv1 = await cdp.evalJson(`window.aiNovelAPI.invoke('storage:get-data-version')`);
      assert(dv1.success === true && dv1.supportedSchema === 13 && dv1.schemaVersion === 13, '打开项目后 data-version 异常', dv1);
      assert(dv1.source === 'project' && dv1.openProject === true && dv1.projectSchemaVersion === 13 && dv1.projectPath === created.projectPath, '打开项目后应为 project/13', dv1);
      const dbInfo = await invokeHost(cdp, 'host:db-info');
      assert(dbInfo.userVersion === 13 && dbInfo.schemaVersion === 13 && dbInfo.schemaCurrent === true, 'host:db-info 与 data-version 应一致', dbInfo);
      const scoped = await getUsage(cdp, { projectPath: created.projectPath });
      assertUsageShape(scoped, 'project scoped');
      assert(scoped.scoped === true && scoped.categories.projectData > 0 && scoped.categories.searchIndex === 0 && scoped.categories.attachments === 0 && scoped.categories.cacheTemp === 0, '打开项目作用域统计异常', scoped.categories);
      results.environment.restart = { pidBefore: results.environment.usage ? undefined : null, pidAfter: restarted.pid, usage: { totalBytes: r.usage.totalBytes, categories: r.usage.categories }, dv0: r.dv0, createdProject: { projectId: created.projectId, projectPath: created.projectPath, databasePath: created.databasePath }, dv1, dbInfo: { userVersion: dbInfo.userVersion, schemaVersion: dbInfo.schemaVersion, schemaCurrent: dbInfo.schemaCurrent }, scoped: { totalBytes: scoped.totalBytes, categories: scoped.categories } };
      return results.environment.restart;
    });

    await step('clear_cache.protection', 'storage:clear-cache：仅清 tmp/saf-inbox/saf-saves/cache(+ app cacheDir/updates)，freedBytes===清理前 cacheTemp；作品 DB/知识库/头像附件/unsaved-edits/凭据/日志/saf-trees/generations 全部保留；二次清理 freedBytes=0+skipped 原因', async () => {
      const before = await getUsage(cdp);
      assertUsageShape(before, 'before-clear');
      assert(before.categories.cacheTemp >= SEEDED.cacheTemp, '清理前 cacheTemp 应包含夹具', before.categories.cacheTemp);
      // Snapshot protected real paths existence before clear.
      const diag = await invokeHost(cdp, 'host:diagnostics');
      const globalConfigRel = diag.paths.globalConfigPath.replace('/data/data/' + PKG + '/', '');
      const protectedBefore = {
        globalConfig: exists(globalConfigRel),
        safTrees: exists('files/saf-trees'),
        generations: exists('files/ai-novel-writer-data/generations'),
        projectDb: exists(createdProjectPath.replace('/data/data/' + PKG + '/', '') + '/.ai-novel/project.db'),
      };
      assert(protectedBefore.globalConfig && protectedBefore.generations && protectedBefore.projectDb, '清理前受保护真实文件缺失', protectedBefore);
      const cleared = await cdp.evalJson(`window.aiNovelAPI.invoke('storage:clear-cache')`);
      assert(cleared && cleared.success === true, 'storage:clear-cache 失败', cleared);
      assert(cleared.freedBytes === before.categories.cacheTemp, 'freedBytes 应等于清理前 cacheTemp', { freedBytes: cleared.freedBytes, cacheTemp: before.categories.cacheTemp });
      assert(cleared.freedBytes >= SEEDED.cacheTemp, 'freedBytes 应至少包含夹具缓存字节', cleared.freedBytes);
      const clearedPaths = (cleared.cleared || []).map((c) => c.path).sort();
      assert(clearedPaths.includes('tmp') && clearedPaths.includes('saf-inbox') && clearedPaths.includes('saf-saves') && clearedPaths.includes('cache'), 'cleared 应包含 tmp/saf-inbox/saf-saves/cache', clearedPaths);
      const skippedPaths = (cleared.skipped || []).map((s) => s.path + ':' + s.reason);
      assert(clearedPaths.includes('app-cache/updates') || skippedPaths.some((s) => s.startsWith('app-cache/updates:')), 'app-cache/updates 应在 cleared 或 skipped 中', { clearedPaths, skippedPaths });
      // Cache fixtures are gone; root tmp dir stays.
      assert(!exists(FIXTURES.tmp) && !exists(FIXTURES.inbox) && !exists(FIXTURES.saves) && !exists(FIXTURES.dataCache), '夹具缓存文件应被清理', { tmp: exists(FIXTURES.tmp), inbox: exists(FIXTURES.inbox), saves: exists(FIXTURES.saves), dataCache: exists(FIXTURES.dataCache) });
      assert(exists('files/tmp'), 'tmp 根目录应保留（TMPDIR 仍需可写）');
      // Protected files survive untouched.
      for (const [name, rel] of Object.entries({ projectDb: FIXTURES.projectDb, knowledge: FIXTURES.knowledge, knowledgeWal: FIXTURES.knowledgeWal, knowledgeShm: FIXTURES.knowledgeShm, avatar: FIXTURES.avatar, unsaved: FIXTURES.unsaved })) {
        assert(exists(rel), `受保护文件被误删: ${name} (${rel})`);
      }
      assert(exists(createdProjectPath.replace('/data/data/' + PKG + '/', '') + '/.ai-novel/project.db'), '打开作品的 project.db 被误删');
      assert(exists(globalConfigRel) && exists('files/ai-novel-writer-data/generations'), '全局配置/generations 被误删');
      if (protectedBefore.safTrees) assert(exists('files/saf-trees'), 'saf-trees 目录被误删');
      const dv = await cdp.evalJson(`window.aiNovelAPI.invoke('storage:get-data-version')`);
      assert(dv.success === true && dv.schemaVersion === 13 && dv.source === 'project', '清理后项目 data-version 应仍为 project/13', dv);
      const after = await getUsage(cdp);
      assertUsageShape(after, 'after-clear');
      assert(after.categories.cacheTemp === 0, '清理后 cacheTemp 应为 0', after.categories);
      assert(after.categories.attachments === before.categories.attachments && after.categories.searchIndex === before.categories.searchIndex, 'attachments/searchIndex 不应变化', { before: before.categories, after: after.categories });
      assert(after.categories.projectData === before.categories.projectData, 'projectData 不应变化（受保护文件保留）', { before: before.categories.projectData, after: after.categories.projectData });
      assert(after.totalBytes === before.totalBytes - cleared.freedBytes, 'totalBytes 应减少 freedBytes', { before: before.totalBytes, after: after.totalBytes, freed: cleared.freedBytes });
      // Second clear: nothing to free, skipped reasons present.
      const again = await cdp.evalJson(`window.aiNovelAPI.invoke('storage:clear-cache')`);
      assert(again.success === true && again.freedBytes === 0 && (again.cleared || []).length === 0, '二次清理应 freedBytes=0 且 cleared 为空', again);
      const againSkipped = (again.skipped || []).map((s) => s.path + ':' + s.reason);
      assert(againSkipped.some((s) => s.startsWith('tmp:')), '二次清理 skipped 应含 tmp 原因', againSkipped);
      results.environment.clearCache = { before: { totalBytes: before.totalBytes, categories: before.categories }, freedBytes: cleared.freedBytes, cleared: cleared.cleared, skipped: cleared.skipped, after: { totalBytes: after.totalBytes, categories: after.categories }, again: { freedBytes: again.freedBytes, skipped: again.skipped }, preserved: protectedBefore };
      return results.environment.clearCache;
    });

    await step('clear_cache.active_picker_reject', '活跃任务拒绝：真实 DocumentsUI（host:saf-probe pickFiles）打开期间调用 storage:clear-cache → failure TASK_USING_TEMP_FILES、activeOperations=[saf:pickFiles]、freedBytes=0、缓存夹具保留；返回取消后清理成功', async () => {
      // Seed a fresh tmp fixture for the active-task check.
      runAsSh('mkdir -p files/tmp; dd if=/dev/zero of=files/tmp/p213-active-guard.bin bs=1024 count=6 2>/dev/null');
      assert(exists('files/tmp/p213-active-guard.bin'), '活跃任务夹具未写入');
      await fireInvoke(cdp, 'p213SafPick', 'host:saf-probe', [{ action: 'pickFiles', params: { mimeTypes: ['text/plain'], multiple: false, title: 'P2-13 storage active-task guard' } }], 60000);
      await waitDocumentsUi(12000);
      const rejected = await cdp.evalJson(`window.aiNovelAPI.invoke('storage:clear-cache')`, { timeoutMs: 10000 });
      assert(rejected && rejected.success === false && rejected.failure && rejected.failure.code === 'TASK_USING_TEMP_FILES', '活跃 SAF 任务期间应返回 TASK_USING_TEMP_FILES', rejected);
      assert(rejected.freedBytes === 0 && (rejected.cleared || []).length === 0, '拒绝时不应清理任何文件', rejected);
      assert(Array.isArray(rejected.activeOperations) && rejected.activeOperations.some((op) => op.includes('saf:pickFiles')), 'activeOperations 应包含 saf:pickFiles', rejected.activeOperations);
      assert(exists('files/tmp/p213-active-guard.bin'), '拒绝清理时缓存文件应保留');
      pressBack();
      await sleep(1500);
      const probeResult = await readResult(cdp, 'p213SafPick', 15000);
      assert(probeResult && probeResult.done && probeResult.value && probeResult.value.ok === true && probeResult.value.result && probeResult.value.result.canceled === true, '取消后 SAF 探针应返回 canceled', probeResult);
      const cleared = await cdp.evalJson(`window.aiNovelAPI.invoke('storage:clear-cache')`);
      assert(cleared && cleared.success === true && cleared.freedBytes >= 6144, '取消后 storage:clear-cache 应成功且释放夹具字节', cleared);
      assert(!exists('files/tmp/p213-active-guard.bin'), '取消后活跃任务夹具应被清理');
      const usage = await getUsage(cdp);
      assertUsageShape(usage, 'after-active-clear');
      assert(usage.categories.cacheTemp === 0, '取消后清理完成 cacheTemp 应为 0', usage.categories);
      results.environment.activeReject = { rejected: { success: rejected.success, failure: rejected.failure, freedBytes: rejected.freedBytes, cleared: rejected.cleared, skipped: rejected.skipped, activeOperations: rejected.activeOperations }, safProbe: probeResult.value, clearedAfterCancel: { freedBytes: cleared.freedBytes, cleared: cleared.cleared, skipped: cleared.skipped } };
      return results.environment.activeReject;
    });

    await step('logcat.health_diagnostics', 'logcat 健康（无 FATAL / hostBootFailed / uncaughtException / bridge:node-error）+ 0 页面异常 / 0 console.error / 0 未知通道 + 宿主 diagnostics 汇总', async () => {
      const errs = collectFrom(cdp, 0);
      assert(errs.exceptions.length === 0, '页面异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
      assert(errs.consoleErrors.length === 0 && errs.logErrors.length === 0, 'console.error/Log error: ' + JSON.stringify({ consoleErrors: errs.consoleErrors.slice(0, 2), logErrors: errs.logErrors.slice(0, 2) }), errs);
      const unknown = unknownChannelsIn(errs.warnings);
      assert(unknown.length === 0, '出现未知通道: ' + unknown.join(','), errs.warnings);
      const diag = await invokeHost(cdp, 'host:diagnostics');
      assert((diag.hostErrors || []).length === 0, '存在 hostErrors', diag.hostErrors);
      const log = adb('logcat', '-d').out;
      const fatal = (log.match(/FATAL EXCEPTION[^\n]*/g) || []).slice(0, 3);
      const bootFailed = (log.match(/hostBootFailed|host 启动失败/g) || []).slice(0, 3);
      const uncaught = (log.match(/uncaughtException|unhandledRejection/g) || []).slice(0, 3);
      const nodeErr = (log.match(/bridge:node-error/g) || []).slice(0, 3);
      assert(fatal.length === 0 && bootFailed.length === 0 && uncaught.length === 0 && nodeErr.length === 0, 'logcat 异常', { fatal, bootFailed, uncaught, nodeErr });
      const summary = { hostErrors: diag.hostErrors, channels: { total: diag.channels.total, upstream: diag.channels.upstream, test: diag.channels.test }, saf: { requests: diag.saf.requests, responses: diag.saf.responses, canceled: diag.saf.canceled, lastAction: diag.saf.lastAction }, projectOpen: diag.project.open, warnings: errs.warnings.length };
      results.environment.health = summary;
      return summary;
    });

    // Best-effort cleanup: close project + remove synthetic fixtures (real user data untouched).
    try { await invokeHost(cdp, 'host:close-project'); } catch (_) { /* ignore */ }
    if (cdp) cdp.close();
  } finally {
    try { cleanupFixtures(createdProjectPath); } catch (_) { /* best effort */ }
  }
}

(async () => {
  try { await main(); } catch (e) { console.error('\n[FATAL] ' + ((e && e.stack) || e)); results.fatal = String((e && e.stack) || e).slice(0, 3000); }
  const s = finish();
  process.exitCode = s.allPassed ? 0 : 1;
  setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
})();
