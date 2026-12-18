package com.pagekin.shutong;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * P2-13 F-02：舞台通知点击 / 动作按钮的持久化收件箱（应用私有 SharedPreferences）。
 *
 * 数据流：
 *   - 通知点击 → PendingIntent.getActivity → MainActivity.onCreate/onNewIntent → push()
 *   - 通知「停止」按钮 → PendingIntent.getBroadcast → TaskActionReceiver → push()
 *   - WebView bridge-shim 轮询 / 启动调用 PagekinPlatform.consumePendingNotificationAction() → drain()
 *   - 进程存活时 PagekinPlatformPlugin 通过 Listener 直接 notifyListeners("notificationAction", action)
 * dedupe 依据 deliveryId，避免 Activity 重建/多次轮询重复投递同一次点击。
 */
public final class NotificationActionStore {

    private static final String TAG = "PagekinNotifyAction";
    private static final String PREFS = "pagekin_notify_actions";
    private static final String KEY_PENDING = "pending_actions_v1";
    private static final String KEY_RECENT = "recent_delivery_ids_v1";
    private static final int MAX_PENDING = 30;
    private static final int MAX_RECENT = 60;

    public static final String EXTRA_ACTION = "pagekin.notify.action";
    public static final String EXTRA_KEY = "pagekin.notify.key";
    public static final String EXTRA_NOTIFICATION_ID = "pagekin.notify.notificationId";
    public static final String EXTRA_CHANNEL = "pagekin.notify.channel";
    public static final String EXTRA_TITLE = "pagekin.notify.title";
    public static final String EXTRA_TEXT = "pagekin.notify.text";
    public static final String EXTRA_RUN_ID = "pagekin.notify.runId";
    public static final String EXTRA_CHAPTER = "pagekin.notify.chapterNumber";
    public static final String EXTRA_ROUTE = "pagekin.notify.route";
    public static final String EXTRA_DELIVERY_ID = "pagekin.notify.deliveryId";
    public static final String EXTRA_STOP_FGS = "pagekin.notify.stopForegroundService";

    public interface Listener {
        void onNotificationAction(JSONObject action);
    }

    private static final List<Listener> listeners = new ArrayList<>();

    private NotificationActionStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static synchronized void addListener(Listener listener) {
        if (listener != null && !listeners.contains(listener)) listeners.add(listener);
    }

    public static synchronized void removeListener(Listener listener) {
        listeners.remove(listener);
    }

    private static JSONArray readArray(SharedPreferences p, String key) {
        String raw = p.getString(key, null);
        if (raw == null || raw.isEmpty()) return new JSONArray();
        try {
            JSONArray arr = new JSONArray(raw);
            return arr == null ? new JSONArray() : arr;
        } catch (Exception e) {
            Log.w(TAG, "解析 " + key + " 失败，忽略旧数据", e);
            return new JSONArray();
        }
    }

    /** 将一次点击/停止动作写入收件箱并通知进程内监听者；重复 deliveryId 返回 null。 */
    public static JSONObject push(Context context, JSONObject action) {
        if (context == null || action == null) return null;
        JSONObject stored;
        List<Listener> snapshot;
        synchronized (NotificationActionStore.class) {
            SharedPreferences p = prefs(context);
            JSONArray pending = readArray(p, KEY_PENDING);
            JSONArray recent = readArray(p, KEY_RECENT);
            String deliveryId = action.optString("deliveryId", "");
            if (!deliveryId.isEmpty()) {
                for (int i = 0; i < recent.length(); i++) {
                    if (deliveryId.equals(recent.optString(i, ""))) {
                        Log.i(TAG, "忽略重复通知动作 deliveryId=" + deliveryId);
                        return null;
                    }
                }
                for (int i = 0; i < pending.length(); i++) {
                    JSONObject existing = pending.optJSONObject(i);
                    if (existing != null && deliveryId.equals(existing.optString("deliveryId", ""))) {
                        return null;
                    }
                }
            }
            try {
                action.put("receivedAt", System.currentTimeMillis());
            } catch (Exception ignored) {
            }
            pending.put(action);
            while (pending.length() > MAX_PENDING) {
                pending.remove(0);
            }
            if (!deliveryId.isEmpty()) {
                recent.put(deliveryId);
                while (recent.length() > MAX_RECENT) {
                    recent.remove(0);
                }
            }
            p.edit().putString(KEY_PENDING, pending.toString()).putString(KEY_RECENT, recent.toString()).commit();
            stored = action;
            snapshot = new ArrayList<>(listeners);
        }
        Log.i(TAG, "收到通知动作 action=" + stored.optString("action", "") + " deliveryId=" + stored.optString("deliveryId", ""));
        for (Listener listener : snapshot) {
            try {
                listener.onNotificationAction(stored);
            } catch (Exception e) {
                Log.w(TAG, "通知动作监听器异常", e);
            }
        }
        return stored;
    }

    /** 取出并清空全部待处理动作（按到达顺序）。 */
    public static JSONArray drain(Context context) {
        if (context == null) return new JSONArray();
        synchronized (NotificationActionStore.class) {
            SharedPreferences p = prefs(context);
            JSONArray pending = readArray(p, KEY_PENDING);
            if (pending.length() > 0) {
                p.edit().putString(KEY_PENDING, new JSONArray().toString()).commit();
            }
            return pending;
        }
    }

    public static JSONArray peek(Context context) {
        if (context == null) return new JSONArray();
        synchronized (NotificationActionStore.class) {
            return readArray(prefs(context), KEY_PENDING);
        }
    }

    /**
     * 从通知 PendingIntent 的 extras 构造动作对象：
     * { action:'click'|'stop'|'open', notificationKey, notificationId, channelId, title, text, runId?, chapterNumber?,
     *   route?, deliveryId, source, via, coldStart, at }
     */
    public static JSONObject actionFromIntent(Intent intent, String source, String via, boolean coldStart) {
        if (intent == null) return null;
        Bundle extras = intent.getExtras();
        if (extras == null) return null;
        String action = extras.getString(EXTRA_ACTION);
        if (action == null || action.isEmpty()) return null;
        JSONObject out = new JSONObject();
        try {
            out.put("action", action);
            out.put("notificationKey", extras.getString(EXTRA_KEY, null));
            out.put("notificationId", extras.getInt(EXTRA_NOTIFICATION_ID, -1));
            out.put("channelId", extras.getString(EXTRA_CHANNEL, null));
            out.put("title", extras.getString(EXTRA_TITLE, null));
            out.put("text", extras.getString(EXTRA_TEXT, null));
            String runId = extras.getString(EXTRA_RUN_ID, null);
            if (runId != null && !runId.isEmpty()) out.put("runId", runId);
            int chapter = extras.getInt(EXTRA_CHAPTER, -1);
            if (chapter > 0) out.put("chapterNumber", chapter);
            String routeRaw = extras.getString(EXTRA_ROUTE, null);
            if (routeRaw != null && !routeRaw.isEmpty()) {
                try {
                    Object parsed = new org.json.JSONTokener(routeRaw).nextValue();
                    if (parsed instanceof JSONObject) {
                        JSONObject route = (JSONObject) parsed;
                        out.put("route", route);
                        // 回退字段：若 D3/宿主未单独传 runId/chapterNumber，则从 route 中补全。
                        if (!out.has("runId") && route.optString("runId", "").length() > 0) out.put("runId", route.optString("runId", ""));
                        if (!out.has("chapterNumber") && route.optInt("chapterNumber", 0) > 0) out.put("chapterNumber", route.optInt("chapterNumber", 0));
                    }
                } catch (Exception e) {
                    Log.w(TAG, "route extra 不是合法 JSON 对象，忽略: " + e.getMessage());
                }
            } else {
                out.put("route", JSONObject.NULL);
            }
            String deliveryId = extras.getString(EXTRA_DELIVERY_ID, null);
            if (deliveryId == null || deliveryId.isEmpty()) {
                deliveryId = (extras.getString(EXTRA_KEY, "stage") + ":" + action + ":" + (extras.getInt(EXTRA_NOTIFICATION_ID, 0)));
            }
            out.put("deliveryId", deliveryId);
            out.put("source", source != null ? source : "activity");
            out.put("via", via != null ? via : "unknown");
            out.put("coldStart", coldStart);
            out.put("at", System.currentTimeMillis());
        } catch (Exception e) {
            Log.w(TAG, "构造通知动作失败", e);
            return null;
        }
        return out;
    }
}
