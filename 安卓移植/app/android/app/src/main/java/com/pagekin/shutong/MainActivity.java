package com.pagekin.shutong;

import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Looper;
import android.util.Log;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;

import org.json.JSONObject;

import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

import java.lang.ref.WeakReference;

/**
 * 书童 Pagekin 开发壳主 Activity。
 *
 * 返回键分层（P1-4）：
 * - 原生 @capacitor/app 的 AppPlugin 在 load() 时注册了 OnBackPressedCallback（默认 enabled），
 *   当 JS 侧通过 App.addListener('backButton', ...) 注册监听后，按返回键会通知 JS；由 bridge-shim.js 调用
 *   window.__pkBack() 完成「关抽屉 → 回上一屏 → 书房根页退出」。
 * - 但 AppPlugin 的实现在「没有任何 JS 监听」时会吞掉返回键（仅在 WebView.canGoBack() 时 goBack()，
 *   冷启动 / 页面 reload 期间 canGoBack=false 时表现为按了没反应）。因此这里追加一个后注册（LIFO 优先级更高）
 *   的兜底 OnBackPressedCallback：在 JS 返回键处理器尚未就绪时直接 finish() 结束 Activity 一次；
 *   bridge-shim 注册好 App 监听后调用 PagekinPlatform.setBackHandlerReady({ready:true}) 关闭兜底，
 *   让 AppPlugin 的回调把返回键交给 JS。页面 reload（onPageStarted → bridge.reset() 清空 JS 监听）时
 *   兜底会重新启用，直到新页面再次上报就绪。
 * - 非 Android / 桌面原型不会加载本 Activity，也不受影响。
 */
public class MainActivity extends BridgeActivity {

    private static final String TAG = "PagekinMain";

    private static WeakReference<MainActivity> current;

    private OnBackPressedCallback backFallback;
    private volatile boolean jsBackReady = false;
    private volatile int pageStartedCount = 0;

    /**
     * P2-13 F-02：通知点击 intent（PendingIntent.getActivity，带 pagekin.notify.* extras）。
     * 冷启（onCreate）与热启（onNewIntent，Activity singleTask）都写入 NotificationActionStore，
     * bridge-shim 既可通过插件事件实时收到，也会在启动/轮询时 consumePendingNotificationAction() 取走。
     */
    private void handleNotificationIntent(Intent intent, String via, boolean coldStart) {
        JSONObject action = NotificationActionStore.actionFromIntent(intent, "activity", via, coldStart);
        if (action == null) return;
        Log.i(TAG, "notification intent via=" + via + " action=" + action.optString("action", "") + " key=" + action.optString("notificationKey", ""));
        NotificationActionStore.push(this, action);
    }

    /** 启动默认：状态栏与浅色纸面（mobile --surface #F7F6F2）融合 + 深色图标；WebView 就绪后由 bridge-shim 按实际主题/页面底色同步。 */
    private void applyInitialSystemBars() {
        try {
            Window window = getWindow();
            int surface = Color.parseColor("#F7F6F2");
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
            window.setStatusBarColor(surface);
            window.getDecorView().setBackgroundColor(surface);
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            controller.setAppearanceLightStatusBars(true);
        } catch (Exception ignored) { }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PagekinPlatformPlugin.class);
        handleNotificationIntent(getIntent(), "onCreate", savedInstanceState == null);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        applyInitialSystemBars();

        current = new WeakReference<>(this);

        // 后注册的 OnBackPressedCallback 在 OnBackPressedDispatcher 中后进先出（优先执行）。
        // 仅在 JS 返回键处理器未 ready 时启用：冷启动 / reload 窗口内按返回键 → 直接结束 Activity 一次。
        backFallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                Log.i(TAG, "back fallback (JS handler not ready) -> finish()");
                finish();
            }
        };
        getOnBackPressedDispatcher().addCallback(this, backFallback);

        if (getBridge() != null) {
            getBridge().addWebViewListener(new WebViewListener() {
                @Override
                public void onPageStarted(WebView webView) {
                    // BridgeWebViewClient.onPageStarted 已调用 bridge.reset() 清空全部 JS 插件监听，
                    // 新页面脚本尚未注册 App backButton 监听：重新打开原生兜底，避免窗口期返回键无响应。
                    pageStartedCount++;
                    setJsBackReady(false);
                }
            });
        }
    }

    /**
     * 由 PagekinPlatformPlugin.setBackHandlerReady 调用：JS 返回键处理器是否已就绪。
     * OnBackPressedCallback.setEnabled 必须在主线程执行；插件调用线程不一定是主线程，
     * 因此非主线程时切到主线程并等待生效后再返回实际兜底状态，避免 JS 侧读到旧值反复重试。
     */
    boolean setJsBackReady(final boolean ready) {
        Runnable apply = () -> {
            jsBackReady = ready;
            if (backFallback != null) {
                backFallback.setEnabled(!ready);
            }
            Log.i(TAG, "setJsBackReady=" + ready + " fallbackEnabled=" + (backFallback != null && backFallback.isEnabled()));
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            apply.run();
        } else {
            final java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
            runOnUiThread(() -> {
                apply.run();
                latch.countDown();
            });
            try {
                latch.await(1500, java.util.concurrent.TimeUnit.MILLISECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        return isBackFallbackEnabled();
    }

    boolean isJsBackReady() {
        return jsBackReady;
    }

    boolean isBackFallbackEnabled() {
        return backFallback != null && backFallback.isEnabled();
    }

    int getPageStartedCount() {
        return pageStartedCount;
    }

    static MainActivity getCurrent() {
        return current != null ? current.get() : null;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent != null) setIntent(intent);
        handleNotificationIntent(intent, "onNewIntent", false);
    }

    @Override
    public void onDestroy() {
        if (current != null && current.get() == this) {
            current = null;
        }
        super.onDestroy();
    }
}
