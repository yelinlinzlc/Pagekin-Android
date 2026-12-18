'use strict';

/*
 * P2-13 F-02 设备端验收：上游舞台通知 → 宿主 notify 桥 → 原生 Android 通知 → 点击路由（热启/冷启）+ 停止动作 + 拒权降级。
 * 设备：仅 MEmu `-s 127.0.0.1:21503`（Android 9 / x86_64 / WebView 104；无 POST_NOTIFICATIONS 运行时权限）。
 * 用例：
 *   1) boot：328 通道（305 生产/上游 + 23 host:*）、3 个通知渠道（后台任务 LOW / 生成完成 DEFAULT / 生成失败 HIGH）、bootConfig.versionCode、桥接通知面板
 *   2) 真实上游路径 window:notify-stage（stage-notification-controller → shim Notification → 宿主 notify 钩子 → host:notify-request → PagekinPlatform）
 *      「第 3 章审稿完成」→ dumpsys notification 校验渠道/标题/正文/importance/flags/contentIntent → 展开通知栏点击 → 热启 onNewIntent 路由 JSON 送达
 *   3) D3 结构化契约直通：route/runId/channel/actions 显式字段不经推断 → 点击事件携带 route/runId；通知含动作按钮；任务级 route 推断（批量/失败/英文）
 *   4) 失败通知高重要级：第 5 章修稿没完成 → generation_failed importance=4 → dumpsys 校验 → 取消
 *   5) 冷启点击：发通知 → HOME → am kill（进程死、通知保留）→ 通知栏点击 → 新进程启动 → 收件箱/事件带回 route 与 chapterNumber，宿主 diagnostics.notifyActions 记录
 *   6) 停止动作：host:notify-probe show(background_task, ongoing, actions:[stop], runId) → dumpsys ongoing+动作 → 通知栏展开 → 点「停止」→ 通知取消 + {runId, action:'stop'} 送回 WebView 与宿主
 *   7) 拒权降级：debug-only simulateNotificationDenied（Android 9 无运行时通知权限）→ 上游调用不崩溃、不投递、diagnostics 记录 NOTIFICATION_PERMISSION_DENIED/fallback；恢复后正常投递
 *   8) logcat 健康 + 错误汇总
 * 运行：node tools/notify-e2e.js
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const H = require('./p212-common');
const {
  adb, adbOk, OUT_DIR, PKG, sleep, createRunner, startApp, attachCdp, waitUpstreamShell,
  invokeHost, collectFrom, unknownChannelsIn, waitFor, getPid, resumedActivity,
  dumpUiAsync, waitAppResumed, pressBack,
} = H;

const CDP_PORT = Number(process.env.CDP_PORT || 9240);
const EXPECTED = { total: 328, upstream: 305, test: 23 };
const runner = createRunner('notify-e2e', { cdpPort: CDP_PORT, expectedChannels: EXPECTED });
const { results, step, assert, finish } = runner;

/**
 * MEmu Android 9 `adb screencap` returns an all-white PNG (known P1 limitation) and PixelCopy/CDP only capture the
 * app window (not the SystemUI shade). For notification-shade evidence we keep the real uiautomator XML dump
 * (title/body/action nodes + bounds) while app-return evidence uses CDP PNG screenshots.
 */
async function dumpShadeEvidence(name, nodes) {
  const list = nodes || await dumpUiAsync();
  const r = spawnSync(H.ADB, ['-s', H.SERIAL, 'exec-out', 'cat', '/sdcard/ui_p212_e2e.xml'], { timeout: 20000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
  if (r.status !== 0 || !r.stdout || r.stdout.length < 100) throw new Error('read shade ui xml failed: ' + String(r.stderr || r.error || '').slice(0, 200));
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, name + '.xml');
  fs.writeFileSync(file, r.stdout);
  return {
    file: name + '.xml',
    bytes: fs.statSync(file).size,
    nodes: list.filter((n) => n.text || n.desc).map((n) => ({ text: n.text, desc: n.desc, rid: n.rid, bounds: n.bounds })).slice(0, 20),
  };
}

function dumpsysNotifications() {
  return adb('shell', 'dumpsys', 'notification', '--noredact').out;
}

/** Extracts the NotificationRecord block (and attached extras) for com.pagekin.shutong matching a title/id fragment. */
function findPagekinRecord(dump, fragment) {
  const lines = dump.split(/\r?\n/);
  const starts = [];
  for (let i = 0; i < lines.length; i++) {
    if (/NotificationRecord\(0x[0-9a-f]+: pkg=com\.pagekin\.shutong\b/.test(lines[i])) starts.push(i);
  }
  for (let s = 0; s < starts.length; s++) {
    const from = starts[s];
    const to = s + 1 < starts.length ? starts[s + 1] : Math.min(lines.length, from + 45);
    const block = lines.slice(from, to).join('\n');
    if (!fragment || block.includes(fragment)) return block;
  }
  return null;
}

function parseRecord(block) {
  if (!block) return null;
  const head = block.split(/\r?\n/)[0] || '';
  const idMatch = /id=(\d+)/.exec(head);
  const channelMatch = /channel=([a-z0-9_]+)/i.exec(head);
  const importanceMatch = /importance=(\d+)/.exec(head);
  const flagsMatch = /flags=0x([0-9a-f]+)/i.exec(head);
  const priMatch = /pri=(-?\d+)/.exec(head);
  const catMatch = /category=([a-z0-9_]+)/i.exec(head);
  return {
    id: idMatch ? Number(idMatch[1]) : null,
    channel: channelMatch ? channelMatch[1] : null,
    importance: importanceMatch ? Number(importanceMatch[1]) : null,
    flags: flagsMatch ? Number.parseInt(flagsMatch[1], 16) : null,
    pri: priMatch ? Number(priMatch[1]) : null,
    category: catMatch ? catMatch[1] : null,
    block,
  };
}

async function clearShade() {
  adb('shell', 'cmd', 'statusbar', 'collapse');
  await sleep(400);
}

async function clearAllNotifications() {
  adb('shell', 'cmd', 'statusbar', 'expand-notifications');
  await sleep(1400);
  try {
    const nodes = await dumpUiAsync();
    const clear = nodes.find((n) => n.text === '全部清除');
    if (clear) { H.tapNode(clear); await sleep(900); }
  } catch (_) { /* shade may be empty */ }
  await clearShade();
}

async function openShade() {
  adbOk('shell', 'cmd', 'statusbar', 'expand-notifications');
  await sleep(1500);
}

async function waitNotificationInShade(titleFragment, timeoutMs = 8000) {
  return await waitFor(async () => {
    const nodes = await dumpUiAsync();
    const node = nodes.find((n) => (n.text || '').includes(titleFragment));
    return node || null;
  }, timeoutMs, 500, 'notification in shade: ' + titleFragment);
}

async function clickNotification(titleFragment) {
  await openShade();
  const node = await waitNotificationInShade(titleFragment);
  // Tap the title row away from the expand/collapse chevron (left of 416px is the expand button on Android 9).
  adbOk('shell', 'input', 'tap', '720', String(node.cy + 12));
  await sleep(1800);
  await waitAppResumed(12000);
  return node;
}

async function getDiag(cdp) {
  return await cdp.evalJson(`window.aiNovelAPI.invoke('host:diagnostics')`);
}

async function readWebState(cdp) {
  // Functions are dropped by CDP returnByValue, so evaluate the bridge helpers into plain data here.
  return await cdp.evalJson(`(() => {
    const acts = window.__pkBridge.notifications.actions();
    return {
      events: (window.__p213NotifyEvents || []).slice(),
      domEvents: (window.__p213DomEvents || []).slice(),
      notifications: {
        stats: window.__pkBridge.notifications.stats(),
        actions: { received: acts.received, duplicates: acts.duplicates, dispatched: acts.dispatched, sentToNode: acts.sentToNode, pending: acts.pending, listenersAttached: acts.listenersAttached, lastAction: acts.lastAction }
      },
      info: window.__pkBridge.info()
    };
  })()`);
}

async function main() {
  adbOk('shell', 'cmd', 'statusbar', 'collapse');
  let app = await startApp({ cdpPort: CDP_PORT, clearData: false, clearLogcat: true });
  let cdp = app.cdp;
  let pid = app.pid;
  results.meta.pid = pid;
  await clearAllNotifications();

  await step('boot.notify_ready', '冷启动：328 通道（305 生产/上游 + 23 host:*）、storage/app 通道、3 个本地化通知渠道（LOW/DEFAULT/HIGH）、bootConfig.versionCode=1、通知桥与动作监听就绪', async () => {
    const r = await cdp.evalJson(`(async () => {
      const info = await window.aiNovelAPI.invoke('host:runtime-info');
      const diag = await window.aiNovelAPI.invoke('host:diagnostics');
      const P = window.Capacitor.Plugins.PagekinPlatform;
      const boot = await P.getBootConfig({});
      const ns = await P.getNotificationStatus({});
      const appInfo = await window.aiNovelAPI.invoke('app:get-info');
      window.__p213NotifyEvents = [];
      window.__p213DomEvents = [];
      if (!window.__p213NotifyListenerAttached) {
        window.__p213NotifyListenerAttached = true;
        window.aiNovelAPI.on('notification:action', function (a) { window.__p213NotifyEvents.push(a); });
        window.addEventListener('pagekin:notification-action', function (e) { window.__p213DomEvents.push(e && e.detail ? e.detail : null); });
      }
      await window.__pkBridge.notifications.poll();
      return {
        info, diag, boot, ns, appInfo, appInfoApi: typeof appInfo,
        bridge: window.__pkBridge.info(),
        nb: window.__pkBridge.notifications.stats(),
        na: window.__pkBridge.notifications.actions(),
        methods: ['showStageNotification', 'cancelStageNotification', 'consumePendingNotificationAction', 'getPendingNotificationActions'].filter((m) => typeof P[m] === 'function'),
        apiMethods: typeof window.__pkNotifications,
      };
    })()`);
    assert(r.info.channels.total === EXPECTED.total && r.info.channels.upstream === EXPECTED.upstream && r.info.channels.test === EXPECTED.test, '通道数应为 328=305+23', { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test });
    for (const ch of ['storage:get-usage', 'storage:clear-cache', 'storage:get-data-version', 'app:get-info']) assert(r.info.channels.upstreamChannels.includes(ch), '缺少生产通道 ' + ch);
    assert(r.info.channels.testChannels.includes('host:notify-probe'), '缺少 host:notify-probe 测试通道');
    assert(typeof r.boot.versionName === 'string' && r.boot.versionName.length > 0 && Number.isInteger(r.boot.versionCode) && r.boot.versionCode > 0 && r.boot.channel === 'github', 'bootConfig 版本/渠道异常', r.boot);
    assert(r.appInfo && r.appInfo.versionName === r.boot.versionName && r.appInfo.versionCode === r.boot.versionCode && r.appInfo.channel === 'github', 'app:get-info 应与原生 boot config 一致', { boot: r.boot, appInfo: r.appInfo });
    const chById = {};
    for (const c of r.ns.channels || []) chById[c.id] = c;
    assert(chById.background_task && chById.background_task.exists && chById.background_task.importance === 2, 'background_task 渠道应为 LOW(2)', chById.background_task);
    assert(chById.generation_done && chById.generation_done.exists && chById.generation_done.importance === 3, 'generation_done 渠道应为 DEFAULT(3)', chById.generation_done);
    assert(chById.generation_failed && chById.generation_failed.exists && chById.generation_failed.importance === 4, 'generation_failed 渠道应为 HIGH(4)', chById.generation_failed);
    assert(/后台任务|Background/.test(chById.background_task.name) && /生成完成|Generation finished/.test(chById.generation_done.name) && /生成失败|Generation failed/.test(chById.generation_failed.name), '渠道名称未按语言本地化', [chById.background_task.name, chById.generation_done.name, chById.generation_failed.name]);
    assert(r.methods.length === 4, 'PagekinPlatform 通知方法缺失: ' + JSON.stringify(r.methods));
    assert(r.apiMethods === 'object', '__pkNotifications 调试入口缺失');
    assert(r.na.listenersAttached === true, '原生 notificationAction 监听未挂载');
    assert(r.diag.notifyBridge && r.diag.notifyBridge.enabled === true, '宿主 notifyBridge 未启用');
    results.environment.boot = { channels: { total: r.info.channels.total, upstream: r.info.channels.upstream, test: r.info.channels.test }, bootConfig: r.boot, appInfo: r.appInfo, notificationChannels: r.ns.channels, bridgeNotifications: r.bridge.notifications };
    return results.environment.boot;
  });

  await step('upstream.stage_notice_done', '真实上游路径 window:notify-stage（第 3 章审稿完成）→ 宿主 notify→host:notify-request→原生通知；dumpsys 校验渠道 generation_done/标题/正文/importance=3/flags=0x10(contentIntent)；展开通知栏截图', async () => {
    const shown = await cdp.evalJson(`window.aiNovelAPI.invoke('window:notify-stage', { title: '第 3 章审稿完成', body: '回到书童查看结果。' })`);
    assert(shown && shown.shown === true, 'window:notify-stage 应返回 {shown:true}', shown);
    const diag = await waitFor(async () => {
      const d = await getDiag(cdp);
      const last = d.notifications[d.notifications.length - 1];
      return last && last.delivered === true ? d : null;
    }, 8000, 250, 'native notification delivered diagnostics');
    const last = diag.notifications[diag.notifications.length - 1];
    assert(last.title === '第 3 章审稿完成' && last.body === '回到书童查看结果。', '通知内存记录标题/正文异常', last);
    assert(last.channel === 'generation_done' && last.kind === 'completed', '渠道/类型推断异常', { channel: last.channel, kind: last.kind });
    assert(last.route && last.route.kind === 'chapter' && last.route.chapterNumber === 3 && last.route.view === 'review' && last.routeInferred === true, '路由推断异常', last.route);
    assert(last.native && last.native.shown === true && last.native.channelId === 'generation_done' && last.native.notificationId >= 4300 && last.native.notificationId < 4900, '原生命名/通知 id 异常', last.native);
    const notificationKey = last.native.notificationKey;
    const dump = dumpsysNotifications();
    const rec = parseRecord(findPagekinRecord(dump, '第 3 章审稿完成'));
    assert(rec, 'dumpsys notification 缺少第 3 章审稿完成通知');
    assert(rec.id === last.native.notificationId, 'dumpsys 通知 id 不一致', { dumpsys: rec.id, native: last.native.notificationId });
    assert(rec.channel === 'generation_done' && rec.importance === 3, 'dumpsys 渠道/重要级异常', { channel: rec.channel, importance: rec.importance });
    assert(/android\.title=String \(第 3 章审稿完成\)/.test(rec.block) && /android\.text=String \(回到书童查看结果。\)/.test(rec.block) && /android\.bigText=String \(回到书童查看结果。\)/.test(rec.block), 'dumpsys 标题/正文/BigText 缺失');
    assert((rec.flags & 0x10) !== 0, '自动取消 flag(0x10) 缺失: flags=0x' + rec.flags.toString(16));
    assert(/contentIntent=PendingIntent\{[^}]*startActivity/.test(rec.block), 'contentIntent PendingIntent 缺失');
    assert(!/FLAG_ONGOING|flags=0x[0-9a-f]*2\b/i.test(rec.block.split('\n')[0]), '完成通知不应 ongoing');
    await openShade();
    await waitNotificationInShade('第 3 章审稿完成');
    const shot = await dumpShadeEvidence('p2-13-notify-shade-done');
    await clearShade();
    results.environment.upstreamDone = { shown, notificationKey, nativeId: rec.id, channel: rec.channel, importance: rec.importance, flags: '0x' + rec.flags.toString(16), route: last.route, shot };
    return results.environment.upstreamDone;
  });

  await step('click.hot_route', '展开通知栏点击「第 3 章审稿完成」→ 应用回前台（单实例 onNewIntent 热启）→ WebView aiNovelAPI#notification:action 收到 route JSON（chapter 3 / view review）→ 宿主 diagnostics.notifyActions 记录 click；通知自动消失', async () => {
    const before = await readWebState(cdp);
    const diagBefore = await getDiag(cdp);
    const last = diagBefore.notifications[diagBefore.notifications.length - 1];
    const expectedKey = last.native.notificationKey;
    await openShade();
    await waitNotificationInShade('第 3 章审稿完成');
    const titleNode = await waitNotificationInShade('第 3 章审稿完成');
    adbOk('shell', 'input', 'tap', '720', String(titleNode.cy + 12));
    await waitAppResumed(12000);
    const ev = await waitFor(async () => {
      const s = await readWebState(cdp);
      const e = (s.events || []).find((x) => x && x.action === 'click' && x.notificationKey === expectedKey);
      return e ? s : null;
    }, 8000, 250, 'hot click event in WebView');
    const click = ev.events.find((x) => x && x.action === 'click' && x.notificationKey === expectedKey);
    assert(click.source === 'activity' && click.action === 'click', '点击事件来源/动作异常', click);
    assert(click.via === 'onNewIntent', '热启应走 onNewIntent，实际 ' + click.via, click);
    assert(click.route && click.route.kind === 'chapter' && click.route.chapterNumber === 3 && click.route.view === 'review', '点击事件 route JSON 异常', click.route);
    assert(click.chapterNumber === 3 && click.title === '第 3 章审稿完成' && click.text === '回到书童查看结果。', '点击事件字段异常', click);
    assert(/^stage-\d+:click:\d+:\d+$/.test(click.deliveryId || ''), 'deliveryId 异常', click.deliveryId);
    const domHit = (ev.domEvents || []).find((x) => x && x.notificationKey === expectedKey && x.action === 'click');
    assert(domHit && domHit.route && domHit.route.chapterNumber === 3, 'DOM CustomEvent(pagekin:notification-action) 未收到', ev.domEvents);
    const resumed = resumedActivity();
    assert(resumed && resumed.pkg === PKG, '点击后应用未回前台', resumed);
    const diag = await waitFor(async () => {
      const d = await getDiag(cdp);
      return d.notifyActions.some((a) => a.action === 'click' && a.notificationKey === expectedKey) ? d : null;
    }, 6000, 250, 'host diagnostics notifyActions click');
    const hostAction = diag.notifyActions.find((a) => a.action === 'click' && a.notificationKey === expectedKey);
    assert(hostAction.chapterNumber === 3 && hostAction.route && hostAction.route.kind === 'chapter' && hostAction.route.chapterNumber === 3, '宿主 notifyActions route 异常', hostAction);
    const dump = dumpsysNotifications();
    assert(!findPagekinRecord(dump, '第 3 章审稿完成'), '点击后通知应自动消失（autoCancel）');
    assert(ev.notifications.actions.received >= 1 && ev.notifications.actions.dispatched >= 1, '桥接收件/分发计数未增加', ev.notifications.actions);
    results.environment.hotClick = { click, hostAction, resumed: resumed.activity, events: ev.events.length, domEvents: ev.domEvents.length, shotAfter: await cdp.shot('p2-13-notify-hot-return') };
    return results.environment.hotClick;
  });

  await step('contract.explicit_fields_and_inference', 'D3 结构化契约直通（显式 route/runId/channel/actions 不经推断、停止按钮）→ 点击送达 runId；批量/英文推断；失败通知「第 5 章修稿没完成」→ generation_failed HIGH(4) dumpsys 校验；取消动作', async () => {
    // Explicit structured notice (what D3 will send once StageNotice is extended).
    const explicit = await cdp.evalJson(`window.aiNovelAPI.invoke('window:notify-stage', {
      title: '第 7 章定稿完成', body: '回到书童查看结果。',
      route: { kind: 'chapter', chapterNumber: 7, postProcess: true },
      runId: 'run-p213-77', channel: 'generation_done', actions: [{ id: 'stop', label: '停止' }, { id: 'open', label: '打开' }]
    })`);
    assert(explicit && explicit.shown === true, '显式契约通知调用失败', explicit);
    const diag1 = await waitFor(async () => {
      const d = await getDiag(cdp);
      const last = d.notifications[d.notifications.length - 1];
      return last && last.delivered === true && last.runId === 'run-p213-77' ? d : null;
    }, 8000, 250, 'explicit notice delivered');
    const lastExplicit = diag1.notifications[diag1.notifications.length - 1];
    assert(lastExplicit.routeInferred === false && lastExplicit.route.kind === 'chapter' && lastExplicit.route.chapterNumber === 7 && lastExplicit.route.postProcess === true, '显式 route 被改写或误标推断', lastExplicit);
    assert(lastExplicit.chapterNumber === 7 && lastExplicit.channel === 'generation_done' && lastExplicit.actions.length === 2 && lastExplicit.actions[0].id === 'stop', '显式 channel/actions 异常', lastExplicit);
    const recExplicit = parseRecord(findPagekinRecord(dumpsysNotifications(), '第 7 章定稿完成'));
    assert(recExplicit && recExplicit.channel === 'generation_done' && recExplicit.importance === 3, '显式通知 dumpsys 异常', recExplicit && { channel: recExplicit.channel, importance: recExplicit.importance });
    const explicitKey = lastExplicit.native.notificationKey;
    await clickNotification('第 7 章定稿完成');
    const ev = await waitFor(async () => {
      const s = await readWebState(cdp);
      return (s.events || []).find((x) => x && x.notificationKey === explicitKey) ? s : null;
    }, 8000, 250, 'explicit click event');
    const click = ev.events.find((x) => x && x.notificationKey === explicitKey);
    assert(click.action === 'click' && click.runId === 'run-p213-77' && click.chapterNumber === 7 && click.route && click.route.postProcess === true && click.channelId === 'generation_done', '显式契约点击事件字段缺失', click);

    // Failed stage notice via real upstream channel → generation_failed HIGH.
    const failedShown = await cdp.evalJson(`window.aiNovelAPI.invoke('window:notify-stage', { title: '第 5 章修稿没完成', body: '回到书童查看原因。' })`);
    assert(failedShown && failedShown.shown === true, '失败通知调用失败', failedShown);
    const diag2 = await waitFor(async () => {
      const d = await getDiag(cdp);
      const last = d.notifications[d.notifications.length - 1];
      return last && last.title === '第 5 章修稿没完成' && last.delivered === true ? d : null;
    }, 8000, 250, 'failed notice delivered');
    const lastFailed = diag2.notifications[diag2.notifications.length - 1];
    assert(lastFailed.channel === 'generation_failed' && lastFailed.kind === 'failed' && lastFailed.route && lastFailed.route.kind === 'run' && lastFailed.route.facet === 'output', '失败通知渠道/路由推断异常', lastFailed);
    const recFailed = parseRecord(findPagekinRecord(dumpsysNotifications(), '第 5 章修稿没完成'));
    assert(recFailed && recFailed.channel === 'generation_failed' && recFailed.importance === 4, '失败通知应为 generation_failed importance=4', recFailed && { channel: recFailed.channel, importance: recFailed.importance });
    assert(/android\.title=String \(第 5 章修稿没完成\)/.test(recFailed.block) && /CATEGORY_ERROR|category=err/i.test(recFailed.block), '失败通知标题/分类异常');
    await openShade();
    await waitNotificationInShade('第 5 章修稿没完成');
    const shotFailed = await dumpShadeEvidence('p2-13-notify-failed');
    await clearShade();
    const failedKey = lastFailed.native.notificationKey;
    const canceled = await invokeHost(cdp, 'host:notify-probe', { action: 'cancel', params: { id: failedKey } });
    assert(canceled && canceled.ok === true && canceled.result && canceled.result.canceled === true, '取消失败通知失败', canceled);
    await sleep(500);
    assert(!findPagekinRecord(dumpsysNotifications(), '第 5 章修稿没完成'), '取消后失败通知仍在通知栏');

    // Batch + English inference via upstream channel (quick delivery, then cancel).
    const inferred = [];
    for (const notice of [
      { title: '第 5 至 7 章批量创作完成', body: '回到书童查看结果。', expectChannel: 'generation_done', expectRoute: { kind: 'run', facet: 'tasks' } },
      { title: 'Chapter 2 draft finished', body: 'Return to Pagekin to see the result.', expectChannel: 'generation_done', expectRoute: { kind: 'chapter', chapterNumber: 2, view: 'draft' } },
      { title: 'Batch writing stopped at chapter 6', body: '1 chapter is done. Return to Pagekin to see why.', expectChannel: 'generation_failed', expectRoute: { kind: 'run', facet: 'tasks' } },
    ]) {
      await cdp.evalJson(`window.aiNovelAPI.invoke('window:notify-stage', ${JSON.stringify({ title: notice.title, body: notice.body })})`);
      const d = await waitFor(async () => {
        const x = await getDiag(cdp);
        const last = x.notifications[x.notifications.length - 1];
        return last && last.title === notice.title && last.delivered === true ? x : null;
      }, 8000, 200, 'inferred notice ' + notice.title);
      const last = d.notifications[d.notifications.length - 1];
      assert(last.channel === notice.expectChannel, `推断渠道错误: ${notice.title} → ${last.channel}`, last);
      assert(JSON.stringify(last.route) === JSON.stringify(notice.expectRoute), `推断路由错误: ${notice.title} → ${JSON.stringify(last.route)}`, last.route);
      inferred.push({ title: notice.title, channel: last.channel, route: last.route, key: last.native.notificationKey });
      await invokeHost(cdp, 'host:notify-probe', { action: 'cancel', params: { id: last.native.notificationKey } });
    }
    results.environment.contract = { explicitKey, explicitRoute: lastExplicit.route, explicitActions: lastExplicit.actions, click, failedKey, failedChannel: recFailed.channel, failedImportance: recFailed.importance, shotFailed, inferred };
    return results.environment.contract;
  });

  await step('cold.process_restart_click', '冷启点击：发「第 8 章写作完成」→ HOME → am kill（旧进程死、通知保留）→ 通知栏点击 → 新进程启动 → 待处理动作/事件带回 route(chapter 8/draft) 与 chapterNumber=8，宿主 diagnostics.notifyActions 记录 click', async () => {
    const posted = await cdp.evalJson(`window.aiNovelAPI.invoke('window:notify-stage', { title: '第 8 章写作完成', body: '回到书童查看结果。' })`);
    assert(posted && posted.shown === true, '冷启前发通知失败', posted);
    const diagBefore = await waitFor(async () => {
      const d = await getDiag(cdp);
      const last = d.notifications[d.notifications.length - 1];
      return last && last.title === '第 8 章写作完成' && last.delivered === true ? d : null;
    }, 8000, 250, 'cold notification delivered');
    const last = diagBefore.notifications[diagBefore.notifications.length - 1];
    const key = last.native.notificationKey;
    const oldPid = pid;
    await clearShade();
    adbOk('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    await sleep(900);
    adbOk('shell', 'am', 'kill', PKG);
    await sleep(1300);
    assert(!getPid(), 'am kill 后进程应已退出，仍为 ' + getPid());
    const dumpBefore = dumpsysNotifications();
    const rec = parseRecord(findPagekinRecord(dumpBefore, '第 8 章写作完成'));
    assert(rec && rec.channel === 'generation_done' && rec.importance === 3, '进程被杀后通知应保留在通知栏', rec && rec.head);
    await openShade();
    const titleNode = await waitNotificationInShade('第 8 章写作完成');
    const shotColdShade = await dumpShadeEvidence('p2-13-notify-cold-shade');
    adbOk('shell', 'input', 'tap', '720', String(titleNode.cy + 12));
    const newPid = await waitFor(() => { const p = getPid(); return p && p !== oldPid ? p : null; }, 20000, 250, 'new process after cold notification click');
    await waitAppResumed(12000);
    try { cdp.close(); } catch (_) { /* ignore */ }
    cdp = await attachCdp(newPid, CDP_PORT + 1);
    await waitUpstreamShell(cdp, 30000);
    // D3-4o: upstream renderer consumes pending inbox on startup (notification-actions module) →
    // the cold-click action may already be drained from pending; verify via lastAction/seen when absent.
    const state = await waitFor(async () => {
      const s = await readWebState(cdp);
      const actions = s.notifications.actions || {};
      const last = actions.lastAction;
      return last && last.notificationKey === key && last.action === 'click' ? s : null;
    }, 12000, 300, 'cold click action recorded (lastAction)');
    const actionsState = state.notifications.actions || {};
    const pendingBefore = actionsState.pending || [];
    const click = pendingBefore.find((a) => a && a.notificationKey === key && a.action === 'click') || actionsState.lastAction;
    assert(click && click.action === 'click' && click.source === 'activity', '冷启动动作字段异常', click);
    assert(click.route && click.route.kind === 'chapter' && click.route.chapterNumber === 8 && click.route.view === 'draft', '冷启动 route JSON 异常', click.route);
    assert(click.chapterNumber === 8 && click.title === '第 8 章写作完成' && (click.deliveryId || '').startsWith(key + ':click:' + click.notificationId + ':'), '冷启动动作字段缺失', click);
    assert(actionsState.listenersAttached === true, '冷启动后原生监听未挂载');
    // consumePending() drains whatever is left for D3 startup consumption (upstream may already have consumed it).
    const consumed = await cdp.evalJson(`window.__pkBridge.notifications.consumePending()`);
    const hadPending = pendingBefore.some((a) => a && a.notificationKey === key && a.route && a.route.chapterNumber === 8);
    assert(Array.isArray(consumed), 'consumePending 应返回数组', consumed);
    if (hadPending) assert(consumed.some((a) => a && a.notificationKey === key && a.route && a.route.chapterNumber === 8), 'consumePending 未返回待处理冷启动动作', consumed);
    const pendingAfter = await cdp.evalJson(`window.__pkBridge.notifications.actions().pending.length`);
    assert(pendingAfter === 0, 'consumePending 后待处理队列应清空');
    const consumedByUpstream = !hadPending;
    const diag = await waitFor(async () => {
      const d = await getDiag(cdp);
      return d.notifyActions.some((a) => a.action === 'click' && a.notificationKey === key) ? d : null;
    }, 8000, 250, 'host diagnostics cold click');
    const hostAction = diag.notifyActions.find((a) => a.action === 'click' && a.notificationKey === key);
    assert(hostAction.chapterNumber === 8 && hostAction.route && hostAction.route.chapterNumber === 8, '冷启动宿主 notifyActions 异常', hostAction);
    assert(!findPagekinRecord(dumpsysNotifications(), '第 8 章写作完成'), '冷启动点击后通知应消失');
    pid = newPid;
    results.meta.pid = newPid;
    results.environment.coldClick = { oldPid: Number(oldPid), newPid: Number(newPid), key, click, hostAction, consumedCount: consumed.length, shotColdShade, shotAfter: await cdp.shot('p2-13-notify-cold-relaunch') };
    return results.environment.coldClick;
  });

  await step('action.stop', '停止动作：host:notify-probe show(background_task ongoing + actions:[stop] + runId=run-p213-stop) → dumpsys ongoing+importance=2 → HOME → 通知栏展开通知 → 点「停止」→ 通知取消 + {runId, action:"stop", route} 送回 WebView 与宿主 diagnostics', async () => {
    await cdp.evalJson(`(() => {
      window.__p213NotifyEvents = [];
      window.__p213DomEvents = [];
      if (!window.__p213NotifyListenerAttached) {
        window.__p213NotifyListenerAttached = true;
        window.aiNovelAPI.on('notification:action', function (a) { window.__p213NotifyEvents.push(a); });
        window.addEventListener('pagekin:notification-action', function (e) { window.__p213DomEvents.push(e && e.detail ? e.detail : null); });
      }
      return true;
    })()`);
    const shown = await invokeHost(cdp, 'host:notify-probe', { action: 'show', params: {
      id: 'run-stop-p213', channel: 'background_task', title: '正在生成第 4 章', text: '后台任务进行中',
      runId: 'run-p213-stop', chapterNumber: 4, route: { kind: 'chapter', chapterNumber: 4 },
      ongoing: true, actions: [{ id: 'stop', label: '停止' }],
    } });
    assert(shown && shown.ok === true && shown.result && shown.result.shown === true && shown.result.delivered === true, 'notify-probe show 失败', shown);
    const result = shown.result;
    assert(result.channelId === 'background_task' && result.importance === 2 && result.ongoing === true && result.autoCancel === false, '后台通知渠道/ongoing 字段异常', result);
    assert(result.runId === 'run-p213-stop' && result.chapterNumber === 4 && result.actions.length === 1 && result.actions[0].id === 'stop', '动作/runId 字段异常', result);
    const rec = parseRecord(findPagekinRecord(dumpsysNotifications(), '正在生成第 4 章'));
    assert(rec && rec.channel === 'background_task' && rec.importance === 2, 'dumpsys 后台通知渠道/重要级异常', rec && { channel: rec.channel, importance: rec.importance });
    assert((rec.flags & 0x2) !== 0, 'ongoing flag(0x2) 缺失: flags=0x' + rec.flags.toString(16));
    adbOk('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    await sleep(900);
    await openShade();
    const titleNode = await waitNotificationInShade('正在生成第 4 章');
    // Expand the collapsed notification to reveal action buttons (Android 9 chevron above the title row).
    let nodes2 = await dumpUiAsync();
    let stopBtn = nodes2.find((n) => n.text === '停止' && n.clickable);
    if (!stopBtn) {
      const expandBtn = nodes2
        .filter((n) => /expand_button$/.test(n.rid) && n.clickable && n.bounds.y1 <= titleNode.bounds.y1 && n.bounds.y2 >= titleNode.bounds.y1 - 30 && n.bounds.x2 <= 500)
        .sort((a, b) => b.bounds.y1 - a.bounds.y1)[0];
      assert(expandBtn, '未找到通知展开按钮（展开）', nodes2.filter((n) => /expand_button$/.test(n.rid)).map((n) => ({ rid: n.rid, desc: n.desc, b: n.bounds })));
      H.tapNode(expandBtn);
      await sleep(1300);
      nodes2 = await dumpUiAsync();
      stopBtn = nodes2.find((n) => n.text === '停止' && n.clickable);
    }
    assert(stopBtn, '通知展开后未找到「停止」动作按钮', nodes2.filter((n) => n.text).map((n) => n.text).slice(0, 20));
    const shotStop = await dumpShadeEvidence('p2-13-notify-stop-action');
    H.tapNode(stopBtn);
    await sleep(2000);
    const dumpAfter = dumpsysNotifications();
    assert(!findPagekinRecord(dumpAfter, '正在生成第 4 章'), '点击停止后通知应被取消');
    // Android 9 pauses WebView JS while the app is in background: the stop action is persisted in
    // NotificationActionStore and delivered to WebView (live listener/poll/visibilitychange) once the app resumes.
    adbOk('shell', 'am', 'start', '-n', H.ACTIVITY);
    await waitAppResumed(10000);
    const events = await waitFor(async () => {
      const s = await readWebState(cdp);
      const hit = (s.events || []).find((x) => x && x.action === 'stop' && x.runId === 'run-p213-stop');
      return hit ? s : null;
    }, 10000, 300, 'stop action delivered to WebView');
    const stopEvent = events.events.find((x) => x && x.action === 'stop' && x.runId === 'run-p213-stop');
    assert(stopEvent.notificationKey === 'run-stop-p213' && stopEvent.chapterNumber === 4 && stopEvent.route && stopEvent.route.chapterNumber === 4, '停止动作字段异常', stopEvent);
    assert(stopEvent.source === 'action_receiver' && stopEvent.action === 'stop', '停止动作来源异常', stopEvent);
    const domHit = (events.domEvents || []).find((x) => x && x.action === 'stop' && x.runId === 'run-p213-stop');
    assert(domHit, '停止动作未触发 DOM CustomEvent');
    const diag = await waitFor(async () => {
      const d = await getDiag(cdp);
      return d.notifyActions.some((a) => a.action === 'stop' && a.runId === 'run-p213-stop') ? d : null;
    }, 8000, 250, 'host diagnostics stop action');
    const hostAction = diag.notifyActions.find((a) => a.action === 'stop' && a.runId === 'run-p213-stop');
    assert(hostAction.notificationKey === 'run-stop-p213' && hostAction.chapterNumber === 4 && hostAction.route && hostAction.route.chapterNumber === 4, '宿主 stop 动作字段异常', hostAction);
    // Bring app back to foreground for the next step and confirm UI healthy.
    adbOk('shell', 'am', 'start', '-n', H.ACTIVITY);
    await waitAppResumed(10000);
    await sleep(800);
    results.environment.stopAction = { notificationId: result.notificationId, actions: result.actions, stopEvent, hostAction, shotStop };
    return results.environment.stopAction;
  });

  await step('permission.denied_degrade', '拒权降级：setDebugBootFlags(simulateNotificationDenied=true)（仅 debug，模拟 Android 13+ POST_NOTIFICATIONS 未授予）→ 上游 window:notify-stage 不崩溃不投递，宿主 diagnostics 记 NOTIFICATION_PERMISSION_DENIED/fallback=memory_only；notify-probe 返回结构化未投递；恢复后正常投递并可取消', async () => {
    const flagOn = await cdp.evalJson(`window.Capacitor.Plugins.PagekinPlatform.setDebugBootFlags({ simulateNotificationDenied: true })`);
    assert(flagOn && flagOn.ok === true && flagOn.simulateNotificationDenied === true, 'setDebugBootFlags(simulateNotificationDenied) 失败', flagOn);
    const shown = await cdp.evalJson(`window.aiNovelAPI.invoke('window:notify-stage', { title: '第 9 章审稿完成', body: '回到书童查看结果。' })`);
    assert(shown && shown.shown === true, '上游 window:notify-stage 契约应仍返回 {shown:true}', shown);
    const diag = await waitFor(async () => {
      const d = await getDiag(cdp);
      const last = d.notifications[d.notifications.length - 1];
      return last && last.title === '第 9 章审稿完成' && last.delivered === false ? d : null;
    }, 8000, 250, 'denied diagnostics recorded');
    const last = diag.notifications[diag.notifications.length - 1];
    assert(last.native && last.native.shown === false && last.native.reason === 'NOTIFICATION_PERMISSION_DENIED' && last.native.fallback === 'memory_only', '拒权诊断字段异常', last.native);
    assert(diag.notifyBridge.denied >= 1 && diag.notifyBridge.fallback >= 1 && diag.notifyBridge.lastDeniedReason === 'NOTIFICATION_PERMISSION_DENIED', 'notifyBridge 拒权计数/原因异常', { denied: diag.notifyBridge.denied, fallback: diag.notifyBridge.fallback, lastDeniedReason: diag.notifyBridge.lastDeniedReason });
    assert(!findPagekinRecord(dumpsysNotifications(), '第 9 章审稿完成'), '拒权时不应投递系统通知');
    const probe = await invokeHost(cdp, 'host:notify-probe', { action: 'show', params: { id: 'denied-probe', channel: 'generation_failed', title: '拒权探针', text: '不应投递', runId: 'run-denied' } });
    assert(probe && probe.ok === true && probe.result && probe.result.shown === false && probe.result.delivered === false && probe.result.reason === 'NOTIFICATION_PERMISSION_DENIED' && probe.result.fallback === 'memory_only' && probe.result.permissionGranted === false, 'notify-probe 拒权结果异常', probe);
    assert(!findPagekinRecord(dumpsysNotifications(), '拒权探针'), '拒权探针不应投递');
    const logRaw = adb('logcat', '-d', '-s', 'PagekinPlatformPlugin:W').out;
    assert(/showStageNotification denied|showStageNotification denied reason/.test(logRaw), 'logcat 缺少拒权降级日志');
    const flagOff = await cdp.evalJson(`window.Capacitor.Plugins.PagekinPlatform.setDebugBootFlags({ simulateNotificationDenied: false })`);
    assert(flagOff && flagOff.ok === true && flagOff.simulateNotificationDenied === false, '恢复 simulateNotificationDenied=false 失败', flagOff);
    await cdp.evalJson(`window.aiNovelAPI.invoke('window:notify-stage', { title: '第 10 章写作完成', body: '回到书童查看结果。' })`);
    const recovered = await waitFor(async () => {
      const d = await getDiag(cdp);
      const last = d.notifications[d.notifications.length - 1];
      return last && last.title === '第 10 章写作完成' && last.delivered === true ? d : null;
    }, 8000, 250, 'notification delivered after denial reset');
    const lastOk = recovered.notifications[recovered.notifications.length - 1];
    assert(findPagekinRecord(dumpsysNotifications(), '第 10 章写作完成'), '恢复后通知应出现在通知栏');
    const cancel = await invokeHost(cdp, 'host:notify-probe', { action: 'cancel', params: { id: lastOk.native.notificationKey } });
    assert(cancel && cancel.ok === true && cancel.result.canceled === true, '恢复后取消通知失败', cancel);
    results.environment.denied = { upstreamShown: shown, nativeDenied: last.native, bridgeDenied: diag.notifyBridge.denied, bridgeFallback: diag.notifyBridge.fallback, lastDeniedReason: diag.notifyBridge.lastDeniedReason, probe: probe.result, logDenied: /showStageNotification denied/.test(logRaw), recoveredReason: null, recoveredNotificationId: lastOk.native.notificationId, recoveredKey: lastOk.native.notificationKey };
    return results.environment.denied;
  });

  await step('logcat.health_diagnostics', 'logcat 健康（无 FATAL / hostBootFailed / uncaughtException / bridge:node-error）+ 宿主 notifyBridge/notifyActions 汇总 + 0 页面异常 / 0 console.error', async () => {
    const errs = collectFrom(cdp, 0);
    assert(errs.exceptions.length === 0, '页面异常: ' + JSON.stringify(errs.exceptions.slice(0, 2)), errs.exceptions);
    assert(errs.consoleErrors.length === 0 && errs.logErrors.length === 0, 'console.error/Log error: ' + JSON.stringify({ consoleErrors: errs.consoleErrors.slice(0, 2), logErrors: errs.logErrors.slice(0, 2) }), errs);
    const unknown = unknownChannelsIn(errs.warnings);
    assert(unknown.length === 0, '出现未知通道: ' + unknown.join(','), errs.warnings);
    const diag = await getDiag(cdp);
    assert((diag.hostErrors || []).length === 0, '存在 hostErrors', diag.hostErrors);
    const log = adb('logcat', '-d').out;
    const fatal = (log.match(/FATAL EXCEPTION[^\n]*/g) || []).slice(0, 3);
    const bootFailed = (log.match(/hostBootFailed|host 启动失败/g) || []).slice(0, 3);
    const uncaught = (log.match(/uncaughtException|unhandledRejection/g) || []).slice(0, 3);
    const nodeErr = (log.match(/bridge:node-error/g) || []).slice(0, 3);
    assert(fatal.length === 0 && bootFailed.length === 0 && uncaught.length === 0 && nodeErr.length === 0, 'logcat 异常', { fatal, bootFailed, uncaught, nodeErr });
    const pendingPending = await cdp.evalJson(`window.__pkBridge.notifications.actions().pending.length`);
    const summary = {
      hostErrors: diag.hostErrors,
      notifyBridge: diag.notifyBridge,
      notifyActions: diag.notifyActions.map((a) => ({ action: a.action, key: a.notificationKey, runId: a.runId, chapterNumber: a.chapterNumber, route: a.route, source: a.source })),
      webPending: pendingPending,
      channels: diag.channels ? { total: diag.channels.total, upstream: diag.channels.upstream, test: diag.channels.test } : null,
      warnings: errs.warnings.length,
    };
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
