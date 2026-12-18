package com.pagekin.shutong;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import org.json.JSONObject;

/**
 * 通知动作按钮接收器：
 * - 后台前台服务通知「停止」：停止前台服务并发送应用内广播通知 WebView 层（既有 P0 行为）。
 * - P2-13 F-02 舞台通知动作按钮（如「停止」）：取消对应通知、可选停止前台服务，并把
 *   {runId, action:'stop', route?, ...} 写入 NotificationActionStore 后送回 WebView/宿主。
 */
public class TaskActionReceiver extends BroadcastReceiver {

    public static final String ACTION_STOP_FROM_NOTIFICATION = "com.pagekin.shutong.action.STOP_FROM_NOTIFICATION";
    public static final String ACTION_STOP_STAGE = "com.pagekin.shutong.action.STOP_STAGE_NOTIFICATION";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent != null ? intent.getAction() : null;
        Log.i(TaskForegroundService.TAG, "TaskActionReceiver onReceive action=" + action);
        if (context == null || intent == null) return;

        boolean fgsStop = ACTION_STOP_FROM_NOTIFICATION.equals(action);
        boolean stageStop = ACTION_STOP_STAGE.equals(action);
        if (!fgsStop && !stageStop) return;

        String notificationKey = intent.getStringExtra(NotificationActionStore.EXTRA_KEY);
        int notificationId = intent.getIntExtra(NotificationActionStore.EXTRA_NOTIFICATION_ID, -1);

        if (stageStop && notificationId > 0) {
            try {
                NotificationManager nm = context.getSystemService(NotificationManager.class);
                if (nm != null) nm.cancel(notificationId);
            } catch (Exception e) {
                Log.w(TaskForegroundService.TAG, "cancel stage notification failed", e);
            }
        }

        boolean stopForegroundService = fgsStop
            || intent.getBooleanExtra(NotificationActionStore.EXTRA_STOP_FGS, false);
        if (stopForegroundService && TaskForegroundService.isRunning()) {
            try {
                Intent stop = new Intent(context, TaskForegroundService.class)
                    .setAction(TaskForegroundService.ACTION_STOP)
                    .putExtra(TaskForegroundService.EXTRA_STOP_REASON, "notification_action");
                context.startService(stop);
            } catch (Exception e) {
                Log.w(TaskForegroundService.TAG, "startService(STOP) failed, fallback stopService", e);
                context.stopService(new Intent(context, TaskForegroundService.class));
            }
        }

        if (fgsStop) {
            // Preserve the P0 foreground-service stop action as a stop notification action too so bridge-shim/host
            // see {action:'stop'} consistently (no runId unless the caller attached one).
            JSONObject fromFgs = NotificationActionStore.actionFromIntent(intent, "action_receiver", "broadcast", false);
            if (fromFgs != null) {
                try { fromFgs.put("action", "stop"); } catch (Exception ignored) { }
                NotificationActionStore.push(context, fromFgs);
            }
        } else {
            JSONObject stageAction = NotificationActionStore.actionFromIntent(intent, "action_receiver", "broadcast", false);
            if (stageAction != null) {
                try { stageAction.put("action", "stop"); } catch (Exception ignored) { }
                NotificationActionStore.push(context, stageAction);
            } else {
                Log.w(TaskForegroundService.TAG, "stage stop broadcast missing notification extras key=" + notificationKey);
            }
        }

        Intent stopped = new Intent(TaskForegroundService.ACTION_TASK_STOPPED)
            .setPackage(context.getPackageName())
            .putExtra("reason", "notification_action")
            .putExtra("action", "stop")
            .putExtra("at", System.currentTimeMillis());
        if (notificationKey != null) stopped.putExtra("notificationKey", notificationKey);
        if (notificationId > 0) stopped.putExtra("notificationId", notificationId);
        String runId = intent.getStringExtra(NotificationActionStore.EXTRA_RUN_ID);
        if (runId != null && !runId.isEmpty()) stopped.putExtra("runId", runId);
        context.sendBroadcast(stopped);
    }
}
