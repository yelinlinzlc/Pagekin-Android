package com.pagekin.shutong;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import androidx.core.app.NotificationCompat;

/**
 * 前台服务：dataSync 类型，每 1 秒推进一次进度并更新通知，直到 total 后保持前台，等待停止指令。
 * 兼容 Android 8–15（minSdk 26，targetSdk 37）。
 */
public class TaskForegroundService extends Service {

    public static final String TAG = "PagekinTaskService";

    public static final String CHANNEL_BACKGROUND = "background_task";
    public static final String CHANNEL_DONE = "generation_done";
    public static final String CHANNEL_FAILED = "generation_failed";

    public static final int NOTIF_ID_TASK = 4201;
    public static final int NOTIF_ID_DONE = 4202;
    // P2-13 F-02：舞台通知 id 起点（与 4201/4202 不冲突，按 notificationKey 哈希分配 4300..4899）。
    public static final int NOTIF_ID_STAGE_BASE = 4300;
    public static final int NOTIF_ID_STAGE_RANGE = 600;

    public static final String ACTION_START = "com.pagekin.shutong.action.START_TASK";
    public static final String ACTION_STOP = "com.pagekin.shutong.action.STOP_TASK";
    public static final String ACTION_TASK_STOPPED = "com.pagekin.shutong.action.TASK_STOPPED";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_TEXT = "text";
    public static final String EXTRA_TOTAL = "total";
    public static final String EXTRA_STOP_REASON = "stopReason";

    public static final String PREFS = "pagekin_task_state";

    private static volatile boolean running = false;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wakeLock;

    private String title = "书童后台任务";
    private String text = "正在处理";
    private int total = 20;
    private int progress = 0;
    private int updates = 0;
    private long startedAt = 0L;
    private long startedElapsed = 0L;
    private long nextTickAt = 0L;
    private long completedAt = 0L;

    public static boolean isRunning() {
        return running;
    }

    public static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 按系统语言返回中/英文案（zh* → 中文，其余 → 英文）。 */
    public static boolean isChineseLocale() {
        try {
            String lang = java.util.Locale.getDefault().getLanguage();
            return lang != null && lang.toLowerCase(java.util.Locale.ROOT).startsWith("zh");
        } catch (Exception ignored) {
            return false;
        }
    }

    /**
     * 创建/更新三个通知渠道（幂等，重复调用会更新系统语言对应的名称与说明）：
     * - background_task：低重要度、静音（前台服务进度）
     * - generation_done：默认重要度（写作/审稿/修稿/定稿/批量完成）
     * - generation_failed：高重要度（失败或部分未完成，P2-13 新增）
     */
    public static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = context.getApplicationContext().getSystemService(NotificationManager.class);
        if (nm == null) return;
        boolean zh = isChineseLocale();

        NotificationChannel bg = new NotificationChannel(
            CHANNEL_BACKGROUND,
            zh ? "后台任务" : "Background tasks",
            NotificationManager.IMPORTANCE_LOW);
        bg.setDescription(zh ? "长任务运行期间的常驻进度通知（低重要度，不发声）" : "Ongoing progress notification while a long task runs (low importance, silent)");
        bg.setShowBadge(false);
        bg.enableVibration(false);
        bg.setSound(null, null);
        nm.createNotificationChannel(bg);

        NotificationChannel done = new NotificationChannel(
            CHANNEL_DONE,
            zh ? "生成完成" : "Generation finished",
            NotificationManager.IMPORTANCE_DEFAULT);
        done.setDescription(zh ? "写作、审稿、修稿、定稿与批量创作完成提醒" : "Notifications when writing, review, revision, finalization or batch runs finish");
        done.setShowBadge(true);
        nm.createNotificationChannel(done);

        NotificationChannel failed = new NotificationChannel(
            CHANNEL_FAILED,
            zh ? "生成失败" : "Generation failed",
            NotificationManager.IMPORTANCE_HIGH);
        failed.setDescription(zh ? "写作、审稿、修稿、定稿或批量创作未完成提醒（高重要度）" : "High-importance notifications when a writing stage or batch run does not finish");
        failed.setShowBadge(true);
        nm.createNotificationChannel(failed);
    }

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            if (progress < total) {
                progress++;
                updates++;
                if (progress >= total) {
                    completedAt = System.currentTimeMillis();
                    releaseWakeLock();
                }
                writeState("");
                postProgressNotification();
                Log.d(TAG, "tick " + progress + "/" + total + " updates=" + updates + " elapsed=" + (SystemClock.elapsedRealtime() - startedElapsed) + "ms");
                if (progress >= total) {
                    Log.i(TAG, "reached total, holding foreground until stop requested");
                    return;
                }
            }
            nextTickAt += 1000L;
            long delay = Math.max(0L, nextTickAt - SystemClock.elapsedRealtime());
            handler.postDelayed(this, delay);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannels(this);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        Log.i(TAG, "onStartCommand action=" + action + " startId=" + startId);

        if (ACTION_STOP.equals(action)) {
            String reason = intent.getStringExtra(EXTRA_STOP_REASON);
            stopTaskAndSelf(reason != null ? reason : "stop_action", startId);
            return START_NOT_STICKY;
        }
        if (intent == null) {
            // 系统重建服务时无原始 Intent：PoC 不自动续跑
            stopTaskAndSelf("restarted_with_null_intent", startId);
            return START_NOT_STICKY;
        }

        // ACTION_START（或未知 action 按 START 处理）：支持运行中重入，重置进度
        handler.removeCallbacks(tick);
        title = nonNull(intent.getStringExtra(EXTRA_TITLE), "书童后台任务");
        text = nonNull(intent.getStringExtra(EXTRA_TEXT), "正在处理");
        total = Math.max(1, Math.min(3600, intent.getIntExtra(EXTRA_TOTAL, 20)));
        progress = 0;
        updates = 0;
        completedAt = 0L;
        startedAt = System.currentTimeMillis();
        startedElapsed = SystemClock.elapsedRealtime();
        running = true;

        try {
            // Android 10+ 显式传 dataSync 类型；Android 14+ 要求 manifest 声明 foregroundServiceType 与 FOREGROUND_SERVICE_DATA_SYNC
            Notification initial = buildTaskNotification();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIF_ID_TASK, initial, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIF_ID_TASK, initial);
            }
        } catch (Exception e) {
            Log.e(TAG, "startForeground failed", e);
            running = false;
            writeState("start_foreground_failed: " + e.getClass().getSimpleName() + ": " + e.getMessage());
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        acquireWakeLock();
        writeState("");
        nextTickAt = SystemClock.elapsedRealtime() + 1000L;
        handler.postDelayed(tick, 1000L);
        Log.i(TAG, "task started total=" + total + " pid=" + android.os.Process.myPid());
        return START_NOT_STICKY;
    }

    /** Android 15（API 35+）dataSync 前台服务超过 6 小时/24 小时配额时回调，优雅收尾。 */
    @Override
    public void onTimeout(int startId, int fgsType) {
        Log.w(TAG, "onTimeout startId=" + startId + " fgsType=" + fgsType);
        stopTaskAndSelf("fgs_timeout", startId);
        super.onTimeout(startId, fgsType);
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(tick);
        releaseWakeLock();
        if (running) {
            running = false;
            writeState("service_destroyed");
            cancelTaskNotification();
        }
        Log.i(TAG, "onDestroy progress=" + progress + "/" + total);
        super.onDestroy();
    }

    private void stopTaskAndSelf(String reason, int startId) {
        handler.removeCallbacks(tick);
        boolean wasRunning = running;
        running = false;
        releaseWakeLock();
        writeState(reason);
        stopForeground(STOP_FOREGROUND_REMOVE);
        cancelTaskNotification();
        Log.i(TAG, "task stopped reason=" + reason + " progress=" + progress + "/" + total + " updates=" + updates + " wasRunning=" + wasRunning);
        stopSelf(startId);
    }

    private void cancelTaskNotification() {
        try {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.cancel(NOTIF_ID_TASK);
        } catch (Exception e) {
            Log.w(TAG, "cancel notification failed", e);
        }
    }

    private void postProgressNotification() {
        try {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.notify(NOTIF_ID_TASK, buildTaskNotification());
        } catch (Exception e) {
            Log.w(TAG, "notify failed", e);
        }
    }

    private Notification buildTaskNotification() {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
            this, 41, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent stop = new Intent(this, TaskActionReceiver.class).setAction(TaskActionReceiver.ACTION_STOP_FROM_NOTIFICATION);
        PendingIntent stopIntent = PendingIntent.getBroadcast(
            this, 42, stop, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        int pct = total > 0 ? (progress * 100 / total) : 0;
        String line = text + " · " + progress + "/" + total + "（" + pct + "%）";

        return new NotificationCompat.Builder(this, CHANNEL_BACKGROUND)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setContentText(line)
            .setProgress(total, progress, false)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(contentIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "停止", stopIntent)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build();
    }

    private void acquireWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            releaseWakeLock();
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pagekin:task");
            wakeLock.setReferenceCounted(false);
            // 上限 10 分钟，避免异常路径泄漏；正常停止/到达 total 时释放
            wakeLock.acquire(10 * 60 * 1000L);
            Log.d(TAG, "wakeLock acquired");
        } catch (Exception e) {
            Log.w(TAG, "acquireWakeLock failed", e);
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
                Log.d(TAG, "wakeLock released");
            }
        } catch (Exception e) {
            Log.w(TAG, "releaseWakeLock failed", e);
        } finally {
            wakeLock = null;
        }
    }

    private void writeState(String stopReason) {
        prefs(this)
            .edit()
            .putBoolean("running", running)
            .putInt("progress", progress)
            .putInt("total", total)
            .putInt("updates", updates)
            .putString("title", title)
            .putString("text", text)
            .putLong("startedAt", startedAt)
            .putLong("updatedAt", System.currentTimeMillis())
            .putLong("startedElapsed", startedElapsed)
            .putLong("lastTickElapsed", SystemClock.elapsedRealtime())
            .putLong("lastTickAt", System.currentTimeMillis())
            .putLong("completedAt", completedAt)
            .putInt("pid", android.os.Process.myPid())
            .putString("stopReason", stopReason == null ? "" : stopReason)
            .commit();
    }

    private static String nonNull(String v, String fallback) {
        return v == null || v.isEmpty() ? fallback : v;
    }
}
