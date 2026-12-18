package com.pagekin.shutong;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import android.view.PixelCopy;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.MimeTypeMap;
import android.webkit.WebView;

import androidx.activity.result.ActivityResult;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.Locale;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 书童 Pagekin 平台能力本地插件（不依赖任何第三方 Capacitor 插件包；captureScreen 仅开发壳调试用）。
 *
 * 能力：设备信息 / Android Keystore AES-256-GCM 加解密 / 前台服务与通知 / 通知权限 / SAF 文本文件读写。
 */
@CapacitorPlugin(
    name = "PagekinPlatform",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class PagekinPlatformPlugin extends Plugin {

    private static final String TAG = "PagekinPlatformPlugin";

    // ---- Keystore ----
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "pagekin_master_aes256_gcm";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;
    private static final int GCM_TAG_BYTES = GCM_TAG_BITS / 8;
    private static final int IV_BYTES = 12;
    private static final String PREF_CRYPTO = "pagekin_crypto_prefs";
    private static final String CRYPTO_LAST_CIPHER = "last_cipher";
    private static final String CRYPTO_LAST_AT = "last_cipher_at";
    // P2-2b: 32 字节宿主主密钥（用于 Node 侧 safeStorage 同步 AES-256-GCM），
    // 以 AndroidKeyStore AES-256-GCM 包装（iv||ct Base64）后存 SharedPreferences，仅应用私有可读。
    private static final String CRYPTO_MASTER_KEY_WRAPPED = "master_key_wrapped_v1";
    private static final String CRYPTO_MASTER_KEY_CREATED_AT = "master_key_created_at";
    private static final int MASTER_KEY_BYTES = 32;
    // P2-12 T3：主密钥原始字节不经 WebView：由 prepareMasterKeyForNode 写入应用私有一次性文件，Node 读取后立即删除。
    private static final String MASTER_KEY_BOOT_DIR = ".pk-boot";
    private static final String MASTER_KEY_BOOT_FILE = "master.key";
    // P2-12 T3：仅 debug 构建可调节的启动开关（release 恒为：测试通道关闭、主密钥正常注入、不启用测试 keystore）。
    private static final String DEBUG_PREFS = "pagekin_debug_prefs";
    private static final String DEBUG_PREF_INJECT_MASTER_KEY = "inject_master_key";
    private static final String DEBUG_PREF_TEST_CHANNELS = "test_channels";
    private static final String DEBUG_PREF_UPDATE_FEED_URL = "update_feed_url";
    // P2-13：仅 debug 构建的拒权模拟开关（MEmu Android 9 无 POST_NOTIFICATIONS 运行时权限，用于 e2e 验证降级分支）
    private static final String DEBUG_PREF_SIMULATE_NOTIFY_DENIED = "simulate_notification_denied";

    // ---- SAF ----
    private static final int SAF_READ_LIMIT_BYTES = 64 * 1024;

    private BroadcastReceiver stopReceiver;
    private boolean stopReceiverRegistered = false;
    // P2-13 F-02：通知点击/停止动作的进程内监听（→ notifyListeners("notificationAction")）。
    private NotificationActionStore.Listener notificationActionListener;

    // ---- 应用更新（P1-7）----
    private static final String UPDATE_DEFAULT_OWNER = "yelinlinzlc";
    private static final String UPDATE_DEFAULT_REPO = "Pagekin-Android";
    private static final String UPDATE_API_BASE = "https://api.github.com/repos/";
    private static final String UPDATE_DEFAULT_ASSET_PATTERN = "*android*arm64*.apk";
    private static final int UPDATE_CONNECT_TIMEOUT_MS = 10000;
    private static final int UPDATE_READ_TIMEOUT_MS = 12000;
    private static final int UPDATE_MAX_REDIRECTS = 5;
    private static final int UPDATE_FEED_MAX_BYTES = 2 * 1024 * 1024;
    private static final int UPDATE_NOTES_MAX_CHARS = 1500;
    private static final int UPDATE_MAX_FILENAME_LEN = 120;
    // P2-12 T2：下载累计上限 300 MiB（Content-Length 预检 + 流式累计双重限制）
    private static final long UPDATE_MAX_DOWNLOAD_BYTES = 300L * 1024 * 1024;
    private ExecutorService updateExecutor;
    private final AtomicBoolean updateBusy = new AtomicBoolean(false);
    private final UpdateStatus updateStatus = new UpdateStatus();
    private volatile File lastDownloadedUpdateFile;
    private volatile String lastDownloadedUpdateSha;
    private volatile String lastDownloadedUpdateExpectedSha;

    /** P2-12 T2：构建渠道是唯一权威渠道（忽略调用方传入的 channel）；仅允许构建配置的 github/play。 */
    private static String effectiveUpdateChannel() {
        String configured = BuildConfig.UPDATE_CHANNEL == null ? "github" : BuildConfig.UPDATE_CHANNEL.trim().toLowerCase(Locale.ROOT);
        return "play".equals(configured) ? "play" : "github";
    }

    @Override
    public void load() {
        TaskForegroundService.ensureChannels(getContext());
        stopReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String reason = intent.getStringExtra("reason");
                JSObject data = new JSObject();
                data.put("reason", reason != null ? reason : "unknown");
                data.put("at", System.currentTimeMillis());
                SharedPreferences p = TaskForegroundService.prefs(getContext());
                data.put("prefsRunning", p.getBoolean("running", false));
                data.put("progress", p.getInt("progress", 0));
                data.put("total", p.getInt("total", 0));
                // P2-13: 通知动作（停止）附带 runId / notificationKey，供 bridge-shim 同步给宿主与 WebView。
                String action = intent.getStringExtra("action");
                if (action != null) data.put("action", action);
                String runId = intent.getStringExtra("runId");
                if (runId != null && !runId.isEmpty()) data.put("runId", runId);
                String notificationKey = intent.getStringExtra("notificationKey");
                if (notificationKey != null) data.put("notificationKey", notificationKey);
                int notificationId = intent.getIntExtra("notificationId", -1);
                if (notificationId > 0) data.put("notificationId", notificationId);
                notifyListeners("taskStopped", data);
            }
        };
        ContextCompat.registerReceiver(
            getContext(),
            stopReceiver,
            new IntentFilter(TaskForegroundService.ACTION_TASK_STOPPED),
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
        stopReceiverRegistered = true;
        // P2-13 F-02: 通知点击（MainActivity）与动作按钮（TaskActionReceiver）写入的动作 → 实时通知 WebView。
        notificationActionListener = new NotificationActionStore.Listener() {
            @Override
            public void onNotificationAction(JSONObject action) {
                try {
                    notifyListeners("notificationAction", toJSObject(action));
                } catch (Exception e) {
                    Log.w(TAG, "notifyListeners(notificationAction) failed: " + e.getClass().getSimpleName());
                }
            }
        };
        NotificationActionStore.addListener(notificationActionListener);
        // P2-12 T4/L-04: age-based cleanup of SAF staging (inbox/saves older than 24h + orphan .part files).
        try { cleanupOldSafStaging(getContext().getApplicationContext()); } catch (Exception ignored) { }
        Log.i(TAG, "plugin loaded, channels ensured");
    }

    @Override
    protected void handleOnDestroy() {
        if (notificationActionListener != null) {
            NotificationActionStore.removeListener(notificationActionListener);
            notificationActionListener = null;
        }
        if (stopReceiverRegistered && stopReceiver != null) {
            try {
                getContext().unregisterReceiver(stopReceiver);
            } catch (Exception ignored) {
            }
            stopReceiverRegistered = false;
        }
        if (updateExecutor != null) {
            try {
                updateExecutor.shutdownNow();
            } catch (Exception ignored) {
            }
        }
        shutdownSafExecutor();
        safPickerBusy.set(false);
        super.handleOnDestroy();
    }

    // ------------------------------------------------------------------
    // 1. 设备信息
    // ------------------------------------------------------------------

    @PluginMethod
    public void getDeviceInfo(PluginCall call) {
        try {
            Context ctx = getContext();
            JSObject res = new JSObject();

            res.put("manufacturer", Build.MANUFACTURER);
            res.put("brand", Build.BRAND);
            res.put("model", Build.MODEL);
            res.put("device", Build.DEVICE);
            res.put("hardware", Build.HARDWARE);
            res.put("androidRelease", Build.VERSION.RELEASE);
            res.put("sdkInt", Build.VERSION.SDK_INT);
            res.put("abis", new JSONArray(Arrays.asList(Build.SUPPORTED_ABIS)));
            res.put("supported64BitAbis", new JSONArray(Arrays.asList(Build.SUPPORTED_64_BIT_ABIS)));

            // WebView 版本：优先 PackageManager 查询 com.google.android.webview / com.android.chrome，再与 WebView.getCurrentWebViewPackage 交叉核对
            PackageManager pm = ctx.getPackageManager();
            String pmPkg = null;
            String pmVer = null;
            for (String pkg : new String[] { "com.google.android.webview", "com.android.chrome", "com.android.webview" }) {
                try {
                    PackageInfo pi = pm.getPackageInfo(pkg, 0);
                    pmPkg = pkg;
                    pmVer = pi.versionName;
                    break;
                } catch (PackageManager.NameNotFoundException ignored) {
                }
            }
            res.put("webViewPackageManagerPackage", pmPkg);
            res.put("webViewPackageManagerVersion", pmVer);

            String curPkg = null;
            String curVer = null;
            try {
                PackageInfo cur = WebView.getCurrentWebViewPackage();
                if (cur != null) {
                    curPkg = cur.packageName;
                    curVer = cur.versionName;
                }
            } catch (Exception e) {
                Log.w(TAG, "getCurrentWebViewPackage failed", e);
            }
            res.put("webViewPackage", curPkg != null ? curPkg : pmPkg);
            res.put("webViewVersion", curVer != null ? curVer : pmVer);

            // 私有目录
            res.put("filesDir", ctx.getFilesDir().getAbsolutePath());
            res.put("cacheDir", ctx.getCacheDir().getAbsolutePath());

            // 通知权限
            boolean needs = Build.VERSION.SDK_INT >= 33;
            boolean notifGranted = !needs
                || ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
            res.put("needsNotificationPermission", needs);
            res.put("notificationPermissionGranted", notifGranted);
            res.put("notificationsEnabled", NotificationManagerCompat.from(ctx).areNotificationsEnabled());

            // 应用版本
            try {
                PackageInfo app = pm.getPackageInfo(ctx.getPackageName(), 0);
                res.put("appPackage", ctx.getPackageName());
                res.put("appVersionName", app.versionName);
                long vc = Build.VERSION.SDK_INT >= 28 ? app.getLongVersionCode() : app.versionCode;
                res.put("appVersionCode", vc);
            } catch (Exception ignored) {
            }

            // 显示与安全区
            android.util.DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
            res.put("screenWidthPx", dm.widthPixels);
            res.put("screenHeightPx", dm.heightPixels);
            res.put("density", (double) dm.density);
            res.put("densityDpi", dm.densityDpi);
            res.put("statusBarHeightPx", dimenPx(ctx, "status_bar_height"));
            res.put("navigationBarHeightPx", dimenPx(ctx, "navigation_bar_height"));

            int insetTop = 0, insetBottom = 0, insetLeft = 0, insetRight = 0, imeBottom = 0, cutoutTop = 0;
            boolean insetsAvailable = false;
            Activity activity = getActivity();
            if (activity != null) {
                try {
                    View decor = activity.getWindow().getDecorView();
                    WindowInsetsCompat wi = ViewCompat.getRootWindowInsets(decor);
                    if (wi != null) {
                        Insets bars = wi.getInsets(WindowInsetsCompat.Type.systemBars());
                        Insets ime = wi.getInsets(WindowInsetsCompat.Type.ime());
                        Insets cut = wi.getInsets(WindowInsetsCompat.Type.displayCutout());
                        insetTop = bars.top;
                        insetBottom = bars.bottom;
                        insetLeft = bars.left;
                        insetRight = bars.right;
                        imeBottom = ime.bottom;
                        cutoutTop = cut.top;
                        insetsAvailable = true;
                    }
                } catch (Exception e) {
                    Log.w(TAG, "read insets failed", e);
                }
            }
            JSObject insets = new JSObject();
            insets.put("available", insetsAvailable);
            insets.put("top", insetTop);
            insets.put("bottom", insetBottom);
            insets.put("left", insetLeft);
            insets.put("right", insetRight);
            insets.put("imeBottom", imeBottom);
            insets.put("cutoutTop", cutoutTop);
            res.put("insets", insets);

            // edge-to-edge 实测：比较 WebView 在屏幕上的真实位置与系统栏 insets，判断内容是否真的铺到系统栏下方
            // - Android 9（非 edge-to-edge）：WebView 已从状态栏下方开始（topOnScreen=54=insets.top），不重叠 → false，避免双重留白
            // - Android 15（targetSdk 35+ 强制 edge-to-edge）：WebView 从 y=0 铺到屏幕底部 → overlapsTop/Bottom=true
            JSObject webViewInfo = new JSObject();
            boolean wvGeomOk = false;
            int wvTopScreen = 0, wvBottomScreen = 0, wvHeightPx = 0;
            int displayHeightPx = dm.heightPixels;
            if (activity != null) {
                try {
                    if (Build.VERSION.SDK_INT >= 30) {
                        displayHeightPx = activity.getWindowManager().getCurrentWindowMetrics().getBounds().height();
                    } else {
                        android.util.DisplayMetrics realDm = new android.util.DisplayMetrics();
                        activity.getWindowManager().getDefaultDisplay().getRealMetrics(realDm);
                        displayHeightPx = realDm.heightPixels;
                    }
                } catch (Exception e) {
                    Log.w(TAG, "read display metrics failed", e);
                }
            }
            boolean overlapsTop = false, overlapsBottom = false;
            try {
                WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                if (wv != null && wv.getHeight() > 0) {
                    int[] loc = new int[2];
                    wv.getLocationOnScreen(loc);
                    wvTopScreen = loc[1];
                    wvHeightPx = wv.getHeight();
                    wvBottomScreen = wvTopScreen + wvHeightPx;
                    wvGeomOk = true;
                    overlapsTop = insetsAvailable && insetTop > 0 && wvTopScreen < insetTop;
                    overlapsBottom = insetsAvailable && insetBottom > 0 && (displayHeightPx - wvBottomScreen) < insetBottom;
                }
            } catch (Exception e) {
                Log.w(TAG, "read webview geometry failed", e);
            }
            webViewInfo.put("geometryAvailable", wvGeomOk);
            webViewInfo.put("topOnScreenPx", wvTopScreen);
            webViewInfo.put("bottomOnScreenPx", wvBottomScreen);
            webViewInfo.put("heightPx", wvHeightPx);
            webViewInfo.put("displayHeightPx", displayHeightPx);
            webViewInfo.put("overlapsTopInset", overlapsTop);
            webViewInfo.put("overlapsBottomInset", overlapsBottom);
            res.put("webView", webViewInfo);
            boolean edgeToEdgeActive;
            if (insetsAvailable && wvGeomOk) {
                edgeToEdgeActive = overlapsTop || overlapsBottom;
            } else {
                // 取不到 WebView 几何时退化为版本启发式：Android 15+ 强制 edge-to-edge
                edgeToEdgeActive = Build.VERSION.SDK_INT >= 35 && insetsAvailable && (insetTop > 0 || insetBottom > 0);
            }
            res.put("edgeToEdgeActive", edgeToEdgeActive);
            res.put("edgeToEdgeLikely", edgeToEdgeActive);

            call.resolve(res);
        } catch (Exception e) {
            call.reject("getDeviceInfo 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "DEVICE_INFO_FAILED", e);
        }
    }

    private int dimenPx(Context ctx, String name) {
        try {
            int id = ctx.getResources().getIdentifier(name, "dimen", "android");
            return id > 0 ? ctx.getResources().getDimensionPixelSize(id) : 0;
        } catch (Exception e) {
            return 0;
        }
    }

    // ------------------------------------------------------------------
    // 2. Android Keystore AES-256-GCM
    // ------------------------------------------------------------------

    private synchronized SecretKey getOrCreateAesKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (!ks.containsAlias(KEY_ALIAS)) {
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
            KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(false)
                .setRandomizedEncryptionRequired(true)
                .build();
            kg.init(spec);
            kg.generateKey();
            Log.i(TAG, "generated new AndroidKeyStore AES-256-GCM key alias=" + KEY_ALIAS);
        }
        KeyStore.SecretKeyEntry entry = (KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null);
        if (entry == null) {
            throw new IllegalStateException("AndroidKeyStore entry missing: " + KEY_ALIAS);
        }
        return entry.getSecretKey();
    }

    @PluginMethod
    public void encrypt(PluginCall call) {
        String plain = call.getString("plain");
        if (plain == null) {
            call.reject("缺少 plain 参数", "INVALID_ARGUMENT");
            return;
        }
        try {
            SecretKey key = getOrCreateAesKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            // 让 AndroidKeyStore 生成随机 12 字节 IV（setRandomizedEncryptionRequired(true) 禁止调用方指定 IV）
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] plainBytes = plain.getBytes(StandardCharsets.UTF_8);
            byte[] ct = cipher.doFinal(plainBytes);
            if (iv == null || iv.length != IV_BYTES) {
                throw new IllegalStateException("unexpected IV length: " + (iv == null ? -1 : iv.length));
            }
            byte[] combined = new byte[iv.length + ct.length];
            System.arraycopy(iv, 0, combined, 0, iv.length);
            System.arraycopy(ct, 0, combined, iv.length, ct.length);
            String b64 = Base64.encodeToString(combined, Base64.NO_WRAP);

            long now = System.currentTimeMillis();
            getContext().getSharedPreferences(PREF_CRYPTO, Context.MODE_PRIVATE)
                .edit()
                .putString(CRYPTO_LAST_CIPHER, b64)
                .putLong(CRYPTO_LAST_AT, now)
                .commit();

            JSObject res = new JSObject();
            res.put("cipher", b64);
            res.put("alias", KEY_ALIAS);
            res.put("keyAlgorithm", key.getAlgorithm());
            res.put("ivLength", iv.length);
            res.put("ciphertextLength", ct.length);
            res.put("tagLength", GCM_TAG_BYTES);
            res.put("plainUtf8Bytes", plainBytes.length);
            res.put("plainChars", plain.length());
            res.put("combinedBytes", combined.length);
            res.put("savedAt", now);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("加密失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "ENCRYPT_FAILED", e);
        }
    }

    @PluginMethod
    public void decrypt(PluginCall call) {
        String b64 = call.getString("b64");
        if (b64 == null || b64.isEmpty()) {
            call.reject("缺少 b64 参数", "INVALID_ARGUMENT");
            return;
        }
        byte[] combined;
        try {
            combined = Base64.decode(b64, Base64.NO_WRAP);
        } catch (IllegalArgumentException e) {
            call.reject("非法 Base64: " + e.getMessage(), "INVALID_BASE64", e);
            return;
        }
        if (combined.length < IV_BYTES + GCM_TAG_BYTES) {
            call.reject("密文过短：需要至少 " + (IV_BYTES + GCM_TAG_BYTES) + " 字节（12 IV + 16 tag），实际 " + combined.length, "CIPHER_TOO_SHORT");
            return;
        }
        byte[] iv = Arrays.copyOfRange(combined, 0, IV_BYTES);
        byte[] ct = Arrays.copyOfRange(combined, IV_BYTES, combined.length);
        try {
            SecretKey key = getOrCreateAesKey();
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            byte[] plainBytes = cipher.doFinal(ct);
            String plain = new String(plainBytes, StandardCharsets.UTF_8);
            JSObject res = new JSObject();
            res.put("plain", plain);
            res.put("plainChars", plain.length());
            res.put("plainUtf8Bytes", plainBytes.length);
            res.put("alias", KEY_ALIAS);
            call.resolve(res);
        } catch (AEADBadTagException e) {
            call.reject("GCM 认证标签校验失败（AEADBadTagException）：密文被篡改、IV 错误或密钥不匹配", "DECRYPT_AUTH_FAILED", e);
        } catch (Exception e) {
            call.reject("解密失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "DECRYPT_FAILED", e);
        }
    }

    @PluginMethod
    public void getLastCipher(PluginCall call) {
        try {
            Context ctx = getContext();
            SharedPreferences p = ctx.getSharedPreferences(PREF_CRYPTO, Context.MODE_PRIVATE);
            String c = p.getString(CRYPTO_LAST_CIPHER, null);

            KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
            ks.load(null);
            boolean keyPresent = ks.containsAlias(KEY_ALIAS);

            JSObject res = new JSObject();
            res.put("hasCipher", c != null && !c.isEmpty());
            if (c != null) {
                res.put("cipher", c);
                res.put("savedAt", p.getLong(CRYPTO_LAST_AT, 0L));
            }
            res.put("alias", KEY_ALIAS);
            res.put("keyPresentInKeystore", keyPresent);
            res.put("pid", Process.myPid());
            call.resolve(res);
        } catch (Exception e) {
            call.reject("getLastCipher 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "KEYSTORE_INFO_FAILED", e);
        }
    }

    private String gcmWrap(SecretKey key, byte[] plainBytes) throws Exception {
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] iv = cipher.getIV();
        byte[] ct = cipher.doFinal(plainBytes);
        if (iv == null || iv.length != IV_BYTES) {
            throw new IllegalStateException("unexpected IV length: " + (iv == null ? -1 : iv.length));
        }
        byte[] combined = new byte[iv.length + ct.length];
        System.arraycopy(iv, 0, combined, 0, iv.length);
        System.arraycopy(ct, 0, combined, iv.length, ct.length);
        return Base64.encodeToString(combined, Base64.NO_WRAP);
    }

    private byte[] gcmUnwrap(SecretKey key, String b64) throws Exception {
        byte[] combined = Base64.decode(b64, Base64.NO_WRAP);
        if (combined.length < IV_BYTES + GCM_TAG_BYTES) {
            throw new IllegalStateException("wrapped key too short: " + combined.length);
        }
        byte[] iv = Arrays.copyOfRange(combined, 0, IV_BYTES);
        byte[] ct = Arrays.copyOfRange(combined, IV_BYTES, combined.length);
        Cipher cipher = Cipher.getInstance(TRANSFORMATION);
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
        return cipher.doFinal(ct);
    }

    private static final class MasterKeyMaterial {
        byte[] raw;
        boolean created;
    }

    private static String bytesToSha256Hex(byte[] data) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(data);
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private static String masterKeyFingerprint(byte[] raw) {
        return bytesToSha256Hex(Base64.encodeToString(raw, Base64.NO_WRAP).getBytes(StandardCharsets.UTF_8));
    }

    /** Loads or creates the 32-byte host master key (Keystore-wrapped in SharedPreferences). Caller must zero raw. */
    private synchronized MasterKeyMaterial loadOrCreateMasterKeyMaterial(Context ctx) throws Exception {
        SharedPreferences p = ctx.getSharedPreferences(PREF_CRYPTO, Context.MODE_PRIVATE);
        SecretKey key = getOrCreateAesKey();
        String wrapped = p.getString(CRYPTO_MASTER_KEY_WRAPPED, null);
        MasterKeyMaterial material = new MasterKeyMaterial();
        if (wrapped != null && !wrapped.isEmpty()) {
            material.raw = gcmUnwrap(key, wrapped);
            if (material.raw.length != MASTER_KEY_BYTES) {
                throw new IllegalStateException("stored master key has unexpected length: " + material.raw.length);
            }
            material.created = false;
            return material;
        }
        byte[] raw = new byte[MASTER_KEY_BYTES];
        new java.security.SecureRandom().nextBytes(raw);
        String newWrapped = gcmWrap(key, raw);
        long now = System.currentTimeMillis();
        boolean saved = p.edit()
            .putString(CRYPTO_MASTER_KEY_WRAPPED, newWrapped)
            .putLong(CRYPTO_MASTER_KEY_CREATED_AT, now)
            .commit();
        if (!saved) {
            Arrays.fill(raw, (byte) 0);
            throw new IllegalStateException("failed to persist wrapped master key");
        }
        Log.i(TAG, "generated new host master key (32 bytes, wrapped by AndroidKeyStore alias=" + KEY_ALIAS + ")");
        material.raw = raw;
        material.created = true;
        return material;
    }

    /**
     * P2-12 T3：主密钥不经 WebView。生成/解包 32 字节主密钥并写入应用私有一次性文件
     * `filesDir/.pk-boot/master.key`（0600，内容为 base64 文本，每次启动覆盖）。返回值只含元数据
     * （bytes/created/alias/fingerprint），绝不返回主密钥原始字节或 base64。Node 入口 index.js 读取后
     * 立即覆写并删除该文件。debug 构建可经 setDebugBootFlags({ injectMasterKey:false }) 模拟缺密钥的
     * fail-closed 启动（e2e 验证用）；release 恒为正常注入。
     */
    @PluginMethod
    public synchronized void prepareMasterKeyForNode(PluginCall call) {
        try {
            Context ctx = getContext();
            boolean inject = true;
            if (BuildConfig.DEBUG) {
                SharedPreferences dp = ctx.getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE);
                inject = dp.getBoolean(DEBUG_PREF_INJECT_MASTER_KEY, true);
            }
            File dir = new File(ctx.getFilesDir(), MASTER_KEY_BOOT_DIR);
            File file = new File(dir, MASTER_KEY_BOOT_FILE);
            if (!inject) {
                try { if (file.exists()) file.delete(); } catch (Exception ignored) { }
                JSObject skipped = new JSObject();
                skipped.put("prepared", false);
                skipped.put("skipped", true);
                skipped.put("bytes", MASTER_KEY_BYTES);
                skipped.put("alias", KEY_ALIAS);
                call.resolve(skipped);
                return;
            }
            MasterKeyMaterial material = loadOrCreateMasterKeyMaterial(ctx);
            try {
                if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建主密钥引导目录");
                try { android.system.Os.chmod(dir.getAbsolutePath(), 0700); } catch (Exception ignored) { }
                File tmp = new File(dir, MASTER_KEY_BOOT_FILE + ".tmp");
                byte[] encoded = Base64.encode(material.raw, Base64.NO_WRAP);
                try (FileOutputStream fos = new FileOutputStream(tmp)) {
                    fos.write(encoded);
                    fos.flush();
                    try { fos.getFD().sync(); } catch (Exception ignored) { }
                }
                Arrays.fill(encoded, (byte) 0x30);
                try { android.system.Os.chmod(tmp.getAbsolutePath(), 0600); } catch (Exception ignored) { }
                if (file.exists() && !file.delete()) throw new IOException("无法替换旧主密钥引导文件");
                if (!tmp.renameTo(file)) throw new IOException("无法发布主密钥引导文件");
                try { android.system.Os.chmod(file.getAbsolutePath(), 0600); } catch (Exception ignored) { }
                JSObject res = new JSObject();
                res.put("prepared", true);
                res.put("bytes", material.raw.length);
                res.put("created", material.created);
                res.put("alias", KEY_ALIAS);
                res.put("fingerprint", masterKeyFingerprint(material.raw));
                res.put("file", MASTER_KEY_BOOT_DIR + "/" + MASTER_KEY_BOOT_FILE);
                call.resolve(res);
            } finally {
                Arrays.fill(material.raw, (byte) 0);
            }
        } catch (AEADBadTagException e) {
            call.reject("主密钥包装密文认证失败（AEADBadTagException）：AndroidKeyStore 密钥不匹配或密文被篡改", "MASTER_KEY_AUTH_FAILED", e);
        } catch (Exception e) {
            call.reject("prepareMasterKeyForNode 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "MASTER_KEY_FAILED", e);
        }
    }

    /**
     * P2-12 T3 诊断方法：只返回主密钥元数据与 SHA-256 指纹（sha256(base64(raw))），不返回原始密钥字节。
     * 旧版曾返回 masterKeyBase64，自 P2-12 起彻底移除。
     */
    @PluginMethod
    public synchronized void getOrCreateMasterKey(PluginCall call) {
        try {
            Context ctx = getContext();
            MasterKeyMaterial material = loadOrCreateMasterKeyMaterial(ctx);
            try {
                JSObject res = new JSObject();
                res.put("bytes", material.raw.length);
                res.put("created", material.created);
                res.put("alias", KEY_ALIAS);
                res.put("fingerprint", masterKeyFingerprint(material.raw));
                call.resolve(res);
            } finally {
                Arrays.fill(material.raw, (byte) 0);
            }
        } catch (AEADBadTagException e) {
            call.reject("主密钥包装密文认证失败（AEADBadTagException）：AndroidKeyStore 密钥不匹配或密文被篡改", "MASTER_KEY_AUTH_FAILED", e);
        } catch (Exception e) {
            call.reject("getOrCreateMasterKey 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "MASTER_KEY_FAILED", e);
        }
    }

    /** P2-12 T3：Node/桥启动配置。debug 构建测试通道默认开启；release 恒为关闭、正常注入主密钥、无测试 keystore。 */
    @PluginMethod
    public void getBootConfig(PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        boolean debug = BuildConfig.DEBUG;
        boolean testChannels = false;
        boolean inject = true;
        if (debug) {
            SharedPreferences dp = ctx.getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE);
            testChannels = dp.getBoolean(DEBUG_PREF_TEST_CHANNELS, true);
            inject = dp.getBoolean(DEBUG_PREF_INJECT_MASTER_KEY, true);
        }
        JSObject res = new JSObject();
        res.put("debug", debug);
        res.put("testChannels", debug && testChannels);
        res.put("injectMasterKey", inject);
        res.put("allowTestKeystore", false);
        res.put("channel", BuildConfig.UPDATE_CHANNEL);
        res.put("versionName", currentVersionName(ctx));
        res.put("versionCode", currentVersionCode(ctx));
        call.resolve(res);
    }

    /** P2-12 T3（仅 debug）：e2e 可切换启动开关（例如注入主密钥=false 以验证宿主 fail-closed）。 */
    @PluginMethod
    public void setDebugBootFlags(PluginCall call) {
        if (!BuildConfig.DEBUG) {
            call.reject("setDebugBootFlags 仅调试构建可用", "DEBUG_ONLY");
            return;
        }
        Context ctx = getContext().getApplicationContext();
        SharedPreferences prefs = ctx.getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor ed = prefs.edit();
        JSObject data = call.getData();
        if (data.has("injectMasterKey") && !data.isNull("injectMasterKey")) {
            ed.putBoolean(DEBUG_PREF_INJECT_MASTER_KEY, data.optBoolean("injectMasterKey", true));
        }
        if (data.has("testChannels") && !data.isNull("testChannels")) {
            ed.putBoolean(DEBUG_PREF_TEST_CHANNELS, data.optBoolean("testChannels", true));
        }
        if (data.has("updateFeedUrl")) {
            String feed = data.isNull("updateFeedUrl") ? "" : data.optString("updateFeedUrl", "").trim();
            if (feed.isEmpty()) ed.remove(DEBUG_PREF_UPDATE_FEED_URL); else ed.putString(DEBUG_PREF_UPDATE_FEED_URL, feed);
        }
        if (data.has("simulateNotificationDenied") && !data.isNull("simulateNotificationDenied")) {
            ed.putBoolean(DEBUG_PREF_SIMULATE_NOTIFY_DENIED, data.optBoolean("simulateNotificationDenied", false));
        }
        ed.commit();
        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("debug", true);
        res.put("injectMasterKey", prefs.getBoolean(DEBUG_PREF_INJECT_MASTER_KEY, true));
        res.put("testChannels", prefs.getBoolean(DEBUG_PREF_TEST_CHANNELS, true));
        res.put("simulateNotificationDenied", prefs.getBoolean(DEBUG_PREF_SIMULATE_NOTIFY_DENIED, false));
        call.resolve(res);
    }

    // ------------------------------------------------------------------
    // 3. 通知权限与通知状态
    // ------------------------------------------------------------------

    /**
     * 通知权限（Android 13+ / API 33+ 的 POST_NOTIFICATIONS 运行时权限）。
     * - SDK < 33：POST_NOTIFICATIONS 不是运行时权限（安装即授予），直接返回 granted=true，不弹任何对话框。
     * - SDK >= 33：已授权直接返回 granted=true；未授权走 Capacitor 的 @Permission(alias="notifications") +
     *   requestPermissionForAlias("notifications", call, "notificationPermissionCallback") 弹系统对话框，
     *   结果在 @PermissionCallback 中回传（granted / state / notificationsEnabled）。
     * JS 侧推荐先调用 window.__pkPlatform.startForegroundTask(opts)（内部先 ensureNotificationPermission 再起 FGS）。
     */
    @PluginMethod
    public void ensureNotificationPermission(PluginCall call) {
        Context ctx = getContext();
        JSObject res = new JSObject();
        res.put("sdkInt", Build.VERSION.SDK_INT);
        res.put("permission", "POST_NOTIFICATIONS");
        if (Build.VERSION.SDK_INT < 33) {
            res.put("granted", true);
            res.put("needsRuntimePermission", false);
            res.put("alreadyGranted", true);
            res.put("requested", false);
            res.put("reason", "SDK_INT < 33：POST_NOTIFICATIONS 不是运行时权限（安装即授予）");
            res.put("notificationsEnabled", NotificationManagerCompat.from(ctx).areNotificationsEnabled());
            call.resolve(res);
            return;
        }
        boolean granted = ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        if (granted) {
            res.put("granted", true);
            res.put("needsRuntimePermission", true);
            res.put("alreadyGranted", true);
            res.put("requested", false);
            res.put("state", "granted");
            res.put("notificationsEnabled", NotificationManagerCompat.from(ctx).areNotificationsEnabled());
            call.resolve(res);
            return;
        }
        res.put("needsRuntimePermission", true);
        res.put("alreadyGranted", false);
        res.put("requesting", true);
        res.put("requested", true);
        // Android 13+ 弹出系统运行时权限对话框；结果在 notificationPermissionCallback 中返回
        requestPermissionForAlias("notifications", call, "notificationPermissionCallback");
    }

    @PermissionCallback
    private void notificationPermissionCallback(PluginCall call) {
        if (call == null) return;
        PermissionState state = getPermissionState("notifications");
        boolean granted = state == PermissionState.GRANTED;
        JSObject res = new JSObject();
        res.put("sdkInt", Build.VERSION.SDK_INT);
        res.put("permission", "POST_NOTIFICATIONS");
        res.put("granted", granted);
        res.put("needsRuntimePermission", true);
        res.put("alreadyGranted", false);
        res.put("requested", true);
        res.put("state", state != null ? state.toString() : "UNKNOWN");
        res.put("notificationsEnabled", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
        call.resolve(res);
    }

    /**
     * 探测 @capacitor/app 的 AppPlugin 原生侧当前是否仍挂有 JS 的 backButton 监听。
     * 页面 reload 时 Capacitor BridgeWebViewClient.onPageStarted 会调用 bridge.reset() 清空全部插件监听；
     * 由于 WebView 事件时序，新页面的 App.addListener('backButton') 可能先注册成功、随后才被 reset 清掉，
     * 仅靠 JS 侧标记无法发现。这里读取 AppPlugin 的真实 hasListeners("backButton") 作为权威状态。
     * Capacitor 9.2.0 / @capacitor/app 9.0.2 的 Plugin.hasListeners(String) 为 protected，用反射读取；
     * 若未来版本反射失败返回 null，JS 侧退化为只依赖 jsBackReady/fallbackEnabled。
     */
    private Boolean hasAppBackButtonListener() {
        try {
            if (getBridge() == null) return null;
            com.getcapacitor.PluginHandle handle = getBridge().getPlugin("App");
            if (handle == null) return false;
            com.getcapacitor.Plugin app = handle.getInstance();
            if (app == null) return false;
            Method m = com.getcapacitor.Plugin.class.getDeclaredMethod("hasListeners", String.class);
            m.setAccessible(true);
            Object r = m.invoke(app, "backButton");
            return (r instanceof Boolean) ? (Boolean) r : null;
        } catch (Throwable t) {
            Log.w(TAG, "reflect AppPlugin.hasListeners failed: " + t.getClass().getSimpleName());
            return null;
        }
    }

    private void putAppBackListenerState(JSObject res) {
        Boolean present = hasAppBackButtonListener();
        if (present != null) {
            res.put("appBackListenerPresent", present.booleanValue());
            res.put("appBackListenerCheck", "ok");
        } else {
            res.put("appBackListenerCheck", "unavailable");
        }
    }

    /**
     * 返回键分层（P1-4）配合 @capacitor/app：bridge-shim 注册好 App.addListener('backButton', ...) 后调用本方法，
     * 关闭 MainActivity 的原生兜底返回键回调，让 AppPlugin 的回调把返回键交给 JS 分层处理。
     * 页面 reload 时 MainActivity 的 WebViewListener.onPageStarted 会重新启用兜底，直到新页面再次上报 ready。
     */
    @PluginMethod
    public void setBackHandlerReady(PluginCall call) {
        boolean ready = call.getBoolean("ready", true);
        MainActivity activity = MainActivity.getCurrent();
        JSObject res = new JSObject();
        res.put("jsBackReady", ready);
        if (activity == null) {
            res.put("ok", false);
            res.put("fallbackEnabled", true);
            res.put("reason", "MainActivity 不可用");
        } else {
            boolean fallbackEnabled = activity.setJsBackReady(ready);
            res.put("ok", true);
            res.put("fallbackEnabled", fallbackEnabled);
        }
        putAppBackListenerState(res);
        res.put("at", System.currentTimeMillis());
        call.resolve(res);
    }

    /** 返回键处理器诊断（bridge-shim 在页面 reload 竞态后校验是否需要重挂 App backButton 监听）。 */
    @PluginMethod
    public void getBackHandlerState(PluginCall call) {
        MainActivity activity = MainActivity.getCurrent();
        JSObject res = new JSObject();
        if (activity == null) {
            res.put("ok", false);
            res.put("jsBackReady", false);
            res.put("fallbackEnabled", true);
        } else {
            res.put("ok", true);
            res.put("jsBackReady", activity.isJsBackReady());
            res.put("fallbackEnabled", activity.isBackFallbackEnabled());
            res.put("pageStartedCount", activity.getPageStartedCount());
        }
        putAppBackListenerState(res);
        res.put("at", System.currentTimeMillis());
        call.resolve(res);
    }

    @PluginMethod
    public void getNotificationStatus(PluginCall call) {
        try {
            Context ctx = getContext();
            JSObject res = new JSObject();
            res.put("sdkInt", Build.VERSION.SDK_INT);
            res.put("needsRuntimePermission", Build.VERSION.SDK_INT >= 33);
            boolean permGranted = Build.VERSION.SDK_INT < 33
                || ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
            res.put("permissionGranted", permGranted);
            res.put("notificationsEnabled", NotificationManagerCompat.from(ctx).areNotificationsEnabled());

            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            JSONArray channels = new JSONArray();
            if (nm != null) {
                String[] ids = new String[] { TaskForegroundService.CHANNEL_BACKGROUND, TaskForegroundService.CHANNEL_DONE, TaskForegroundService.CHANNEL_FAILED };
                int[] expected = new int[] { NotificationManager.IMPORTANCE_LOW, NotificationManager.IMPORTANCE_DEFAULT, NotificationManager.IMPORTANCE_HIGH };
                for (int i = 0; i < ids.length; i++) {
                    NotificationChannel ch = nm.getNotificationChannel(ids[i]);
                    JSONObject o = new JSONObject();
                    o.put("id", ids[i]);
                    o.put("exists", ch != null);
                    if (ch != null) {
                        o.put("name", ch.getName());
                        o.put("importance", ch.getImportance());
                        o.put("expectedImportance", expected[i]);
                    }
                    channels.put(o);
                }
            }
            res.put("channels", channels);
            res.put("pendingActions", NotificationActionStore.peek(ctx).length());
            call.resolve(res);
        } catch (Exception e) {
            call.reject("getNotificationStatus 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "NOTIF_STATUS_FAILED", e);
        }
    }

    /**
     * H-02 打开系统通知设置页（本项目 minSdk 26，Settings.ACTION_APP_NOTIFICATION_SETTINGS 自 API 26 可用）。
     * 使用 EXTRA_APP_PACKAGE 指向本应用的通知设置；启动失败 reject OPEN_NOTIFICATION_SETTINGS_FAILED。
     */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            JSObject res = new JSObject();
            res.put("opened", true);
            res.put("action", Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            res.put("packageName", ctx.getPackageName());
            call.resolve(res);
        } catch (Exception e) {
            call.reject("openNotificationSettings 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "OPEN_NOTIFICATION_SETTINGS_FAILED", e);
        }
    }

    /**
     * 外部链接：仅允许 http/https，用系统浏览器（Intent.ACTION_VIEW）打开，不在应用内 WebView 加载。
     * 由 host shell.openExternal → bridge-shim `host:open-external-request` 调用（仅用户显式点击触发）。
     * 非法/缺失 URL reject OPEN_EXTERNAL_URL_INVALID；无可用浏览器 reject OPEN_EXTERNAL_URL_NO_BROWSER。
     */
    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null) url = "";
        url = url.trim();
        if (url.isEmpty() || url.length() > 4096) {
            call.reject("openExternalUrl: URL 为空或过长", "OPEN_EXTERNAL_URL_INVALID");
            return;
        }
        Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (Exception e) {
            call.reject("openExternalUrl: URL 无法解析", "OPEN_EXTERNAL_URL_INVALID", e);
            return;
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!("https".equals(scheme) || "http".equals(scheme))) {
            call.reject("openExternalUrl: 仅允许 http/https 链接", "OPEN_EXTERNAL_URL_INVALID");
            return;
        }
        if (uri.getHost() == null || uri.getHost().isEmpty()) {
            call.reject("openExternalUrl: URL 缺少主机名", "OPEN_EXTERNAL_URL_INVALID");
            return;
        }
        try {
            Context ctx = getContext();
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            JSObject res = new JSObject();
            res.put("opened", true);
            res.put("url", url);
            res.put("scheme", scheme);
            call.resolve(res);
        } catch (ActivityNotFoundException e) {
            call.reject("openExternalUrl: 没有可用浏览器", "OPEN_EXTERNAL_URL_NO_BROWSER", e);
        } catch (Exception e) {
            call.reject("openExternalUrl 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "OPEN_EXTERNAL_URL_FAILED", e);
        }
    }

    /** 解析 JS 侧 getComputedStyle 返回的颜色（rgb()/rgba()/#RRGGBB/#AARRGGBB）。 */
    private static Integer parseCssColor(String value) {
        if (value == null) return null;
        String s = value.trim().toLowerCase();
        if (s.isEmpty()) return null;
        try {
            if (s.startsWith("#")) {
                if (s.length() == 7) return Integer.valueOf(Color.parseColor(s));
                if (s.length() == 9) return Integer.valueOf(Color.parseColor("#" + s.substring(3) + s.substring(1, 3))); // CSS #RRGGBBAA -> #AARRGGBB
                return null;
            }
            java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)(?:\\s*,\\s*([0-9.]+))?\\s*\\)")
                .matcher(s);
            if (m.find()) {
                int r = Math.min(255, Integer.parseInt(m.group(1)));
                int g = Math.min(255, Integer.parseInt(m.group(2)));
                int b = Math.min(255, Integer.parseInt(m.group(3)));
                double alpha = 1d;
                if (m.group(4) != null) alpha = Double.parseDouble(m.group(4));
                if (alpha < 0d) alpha = 0d;
                if (alpha > 1d) alpha = 1d;
                return Integer.valueOf(Color.argb((int) Math.round(alpha * 255d), r, g, b));
            }
        } catch (Exception ignored) { }
        return null;
    }

    /**
     * 状态栏/系统栏与页面底色融合：JS 传入当前页面顶部实际底色与图标深浅（浅色纸面 → 深色图标；深色主题 → 浅色图标）。
     * 同时设置 window.setStatusBarColor 与 decorView 背景色，兼容 Android 15 上 setStatusBarColor 受限的情况。
     */
    @PluginMethod
    public void setSystemBarsTheme(PluginCall call) {
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("setSystemBarsTheme 需要 Activity", "NO_ACTIVITY");
            return;
        }
        String colorRaw = null;
        if (call.getData().has("statusBarColor") && !call.getData().isNull("statusBarColor")) {
            colorRaw = call.getString("statusBarColor", null);
        }
        Boolean lightIcons = null;
        if (call.getData().has("statusBarLightIcons") && !call.getData().isNull("statusBarLightIcons")) {
            lightIcons = Boolean.valueOf(call.getBoolean("statusBarLightIcons", true));
        }
        final String statusBarColorRaw = colorRaw;
        final Boolean statusBarLightIcons = lightIcons;
        activity.runOnUiThread(() -> {
            try {
                Window window = activity.getWindow();
                Integer color = parseCssColor(statusBarColorRaw);
                if (color != null) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
                    window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS);
                    window.setStatusBarColor(color.intValue());
                    window.getDecorView().setBackgroundColor(color.intValue());
                }
                WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
                if (statusBarLightIcons != null) {
                    controller.setAppearanceLightStatusBars(statusBarLightIcons.booleanValue());
                }
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("statusBarColor", statusBarColorRaw == null ? JSONObject.NULL : statusBarColorRaw);
                if (statusBarLightIcons != null) res.put("statusBarLightIcons", statusBarLightIcons.booleanValue());
                call.resolve(res);
            } catch (Exception e) {
                call.reject("setSystemBarsTheme 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "SET_SYSTEM_BARS_FAILED", e);
            }
        });
    }

    // ------------------------------------------------------------------
    // 4. 前台服务任务与完成通知
    // ------------------------------------------------------------------

    @PluginMethod
    public void startForegroundTask(PluginCall call) {
        String title = call.getString("title", "书童后台任务");
        String text = call.getString("text", "正在处理");
        int total = call.getInt("total", 20);
        if (total < 1) total = 1;
        if (total > 3600) total = 3600;

        Context ctx = getContext();
        // Android 13+：未授予 POST_NOTIFICATIONS 时不自动弹窗、也不静默启动无通知的后台服务，
        // 返回 needsPermission=true 让上层先调 ensureNotificationPermission() 走授权 UX（见 bridge-shim __pkPlatform.startForegroundTask）。
        // Android 9（SDK 28）无运行时通知权限，直接放行。
        if (Build.VERSION.SDK_INT >= 33) {
            boolean notifGranted = ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
            if (!notifGranted) {
                JSObject res = new JSObject();
                res.put("started", false);
                res.put("needsPermission", true);
                res.put("permissionGranted", false);
                res.put("permission", "POST_NOTIFICATIONS");
                res.put("sdkInt", Build.VERSION.SDK_INT);
                res.put("notificationsEnabled", NotificationManagerCompat.from(ctx).areNotificationsEnabled());
                res.put("reason", "Android 13+ 尚未授予 POST_NOTIFICATIONS：请先调用 ensureNotificationPermission() 获授权后再启动前台服务");
                call.resolve(res);
                return;
            }
        }
        TaskForegroundService.ensureChannels(ctx);
        Intent i = new Intent(ctx, TaskForegroundService.class)
            .setAction(TaskForegroundService.ACTION_START)
            .putExtra(TaskForegroundService.EXTRA_TITLE, title)
            .putExtra(TaskForegroundService.EXTRA_TEXT, text)
            .putExtra(TaskForegroundService.EXTRA_TOTAL, total);
        try {
            ContextCompat.startForegroundService(ctx, i);
        } catch (Exception e) {
            call.reject("启动前台服务失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "FGS_START_FAILED", e);
            return;
        }
        JSObject res = new JSObject();
        res.put("started", true);
        res.put("needsPermission", false);
        res.put("permissionGranted", true);
        res.put("title", title);
        res.put("text", text);
        res.put("total", total);
        res.put("channelId", TaskForegroundService.CHANNEL_BACKGROUND);
        res.put("notificationId", TaskForegroundService.NOTIF_ID_TASK);
        res.put("requestedAt", System.currentTimeMillis());
        call.resolve(res);
    }

    @PluginMethod
    public void stopForegroundTask(PluginCall call) {
        Context ctx = getContext();
        boolean wasRunning = TaskForegroundService.isRunning();
        if (wasRunning) {
            try {
                Intent stop = new Intent(ctx, TaskForegroundService.class)
                    .setAction(TaskForegroundService.ACTION_STOP)
                    .putExtra(TaskForegroundService.EXTRA_STOP_REASON, "plugin_call");
                ctx.startService(stop);
            } catch (Exception e) {
                Log.w(TAG, "startService(STOP) failed, fallback stopService", e);
                ctx.stopService(new Intent(ctx, TaskForegroundService.class));
            }
        }
        JSObject res = new JSObject();
        res.put("stopRequested", true);
        res.put("wasRunning", wasRunning);
        res.put("at", System.currentTimeMillis());
        call.resolve(res);
    }

    @PluginMethod
    public void getTaskStatus(PluginCall call) {
        Context ctx = getContext();
        SharedPreferences p = TaskForegroundService.prefs(ctx);
        long now = System.currentTimeMillis();
        long startedAt = p.getLong("startedAt", 0L);
        JSObject res = new JSObject();
        res.put("running", TaskForegroundService.isRunning());
        res.put("prefsRunning", p.getBoolean("running", false));
        res.put("progress", p.getInt("progress", 0));
        res.put("total", p.getInt("total", 0));
        res.put("updates", p.getInt("updates", 0));
        res.put("title", p.getString("title", ""));
        res.put("text", p.getString("text", ""));
        res.put("startedAt", startedAt);
        res.put("updatedAt", p.getLong("updatedAt", 0L));
        res.put("lastTickAt", p.getLong("lastTickAt", 0L));
        res.put("lastTickElapsed", p.getLong("lastTickElapsed", 0L));
        res.put("completedAt", p.getLong("completedAt", 0L));
        res.put("stopReason", p.getString("stopReason", ""));
        res.put("taskPid", p.getInt("pid", 0));
        res.put("currentPid", Process.myPid());
        res.put("elapsedMs", startedAt > 0 ? now - startedAt : 0L);
        res.put("now", now);
        call.resolve(res);
    }

    @PluginMethod
    public void sendDoneNotification(PluginCall call) {
        String title = call.getString("title", "生成完成");
        String text = call.getString("text", "书童的后台任务已完成，点击查看。");
        try {
            Context ctx = getContext();
            TaskForegroundService.ensureChannels(ctx);
            Intent open = new Intent(ctx, MainActivity.class);
            open.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent pi = PendingIntent.getActivity(
                ctx, 43, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            Notification n = new NotificationCompat.Builder(ctx, TaskForegroundService.CHANNEL_DONE)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();

            NotificationManager nm = ctx.getSystemService(NotificationManager.class);
            boolean enabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled();
            if (nm != null) {
                nm.notify(TaskForegroundService.NOTIF_ID_DONE, n);
            }
            JSObject res = new JSObject();
            res.put("sent", nm != null);
            res.put("notificationId", TaskForegroundService.NOTIF_ID_DONE);
            res.put("channelId", TaskForegroundService.CHANNEL_DONE);
            res.put("title", title);
            res.put("text", text);
            res.put("notificationsEnabled", enabled);
            res.put("postedAt", System.currentTimeMillis());
            call.resolve(res);
        } catch (Exception e) {
            call.reject("发送完成通知失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "DONE_NOTIF_FAILED", e);
        }
    }

    // ------------------------------------------------------------------
    // 4b. P2-13 F-02：舞台通知（渠道/路由 extras/动作按钮/权限降级/待处理动作收件箱）
    // ------------------------------------------------------------------

    private static JSObject toJSObject(JSONObject obj) {
        JSObject out = new JSObject();
        if (obj == null) return out;
        java.util.Iterator<String> it = obj.keys();
        while (it.hasNext()) {
            String k = it.next();
            try {
                Object v = obj.get(k);
                if (v instanceof JSONObject) out.put(k, toJSObject((JSONObject) v));
                else out.put(k, v);
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    private static String normalizeStageChannel(String requested) {
        String raw = requested == null ? "" : requested.trim().toLowerCase(Locale.ROOT);
        if (raw.equals("generation_failed") || raw.equals("failed") || raw.equals("error") || raw.equals("high")) {
            return TaskForegroundService.CHANNEL_FAILED;
        }
        if (raw.equals("background_task") || raw.equals("background") || raw.equals("running") || raw.equals("progress")) {
            return TaskForegroundService.CHANNEL_BACKGROUND;
        }
        return TaskForegroundService.CHANNEL_DONE;
    }

    private static int stageNotificationId(String key, int explicit) {
        if (explicit > 0 && explicit < 100000) return explicit;
        int hash = key == null ? 0 : key.hashCode();
        int slot = Math.floorMod(hash, TaskForegroundService.NOTIF_ID_STAGE_RANGE);
        return TaskForegroundService.NOTIF_ID_STAGE_BASE + slot;
    }

    private static JSONObject parseRouteObject(Object raw) {
        if (raw == null || raw == JSONObject.NULL) return null;
        if (raw instanceof JSONObject) return (JSONObject) raw;
        if (raw instanceof String) {
            String text = ((String) raw).trim();
            if (text.isEmpty()) return null;
            try {
                Object parsed = new org.json.JSONTokener(text).nextValue();
                if (parsed instanceof JSONObject) return (JSONObject) parsed;
            } catch (Exception ignored) {
            }
        }
        return null;
    }

    private static Intent buildStageNotificationIntent(
            Context ctx, String action, String key, int notificationId, String channelId,
            String title, String text, String routeJson, String runId, int chapterNumber, long postedToken) {
        Intent intent = new Intent(ctx, MainActivity.class)
            .setAction("com.pagekin.shutong.action.OPEN_STAGE_NOTIFICATION")
            .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        intent.putExtra(NotificationActionStore.EXTRA_ACTION, action);
        intent.putExtra(NotificationActionStore.EXTRA_KEY, key);
        intent.putExtra(NotificationActionStore.EXTRA_NOTIFICATION_ID, notificationId);
        intent.putExtra(NotificationActionStore.EXTRA_CHANNEL, channelId);
        intent.putExtra(NotificationActionStore.EXTRA_TITLE, title);
        intent.putExtra(NotificationActionStore.EXTRA_TEXT, text);
        if (runId != null && !runId.isEmpty()) intent.putExtra(NotificationActionStore.EXTRA_RUN_ID, runId);
        if (chapterNumber > 0) intent.putExtra(NotificationActionStore.EXTRA_CHAPTER, chapterNumber);
        if (routeJson != null && !routeJson.isEmpty()) intent.putExtra(NotificationActionStore.EXTRA_ROUTE, routeJson);
        // postedToken 让同 key/同 id 的重复投递（新通知）拥有不同 deliveryId，同时保留 Activity 重建时同一次点击的去重。
        intent.putExtra(NotificationActionStore.EXTRA_DELIVERY_ID, key + ":" + action + ":" + notificationId + ":" + postedToken);
        return intent;
    }

    private static JSObject stageDeniedResult(Context ctx, String reason, String channelId, String key, int notificationId, boolean permissionGranted, String detail) {
        JSObject res = new JSObject();
        res.put("shown", false);
        res.put("delivered", false);
        res.put("ok", false);
        res.put("reason", reason);
        res.put("code", reason);
        res.put("permissionGranted", permissionGranted);
        boolean enabled = false;
        try { enabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled(); } catch (Exception ignored) { }
        res.put("notificationsEnabled", enabled);
        res.put("channelId", channelId);
        res.put("notificationKey", key);
        res.put("notificationId", notificationId);
        res.put("fallback", "memory_only");
        res.put("degradedTo", "in_app_or_log_only");
        res.put("sdkInt", Build.VERSION.SDK_INT);
        if (detail != null) res.put("detail", detail);
        res.put("at", System.currentTimeMillis());
        return res;
    }

    /**
     * P2-13 F-02：发送舞台通知（上游 window:notify-stage → 宿主 notify 钩子 → host:notify-request → 本方法）。
     * 参数：{ id?, channel?: generation_done|generation_failed|background_task, title, text|body,
     *        route?: NavigationIntent 对象/JSON 字符串, runId?, chapterNumber?, actions?: [{id:'stop'|'open',label?}],
     *        ongoing?, notificationId? }
     * 返回：{ shown, delivered, notificationId, notificationKey, channelId, channelName, importance, title, text,
     *        route, runId, chapterNumber, actions, permissionGranted, notificationsEnabled, postedAt }
     * 权限未授予/通知被关闭：不崩溃、不抛异常，返回 { shown:false, reason:'NOTIFICATION_PERMISSION_DENIED'|'NOTIFICATIONS_DISABLED',
     *        fallback:'memory_only' } 供宿主记入 diagnostics 并保留内存记录。
     */
    @PluginMethod
    public void showStageNotification(PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        JSObject data = call.getData();
        if (data == null) data = new JSObject();
        String key = data.optString("id", "").trim();
        String runId = data.has("runId") && !data.isNull("runId") ? data.optString("runId", "").trim() : "";
        JSONObject routeObj = parseRouteObject(data.opt("route"));
        int chapterNumber = data.optInt("chapterNumber", -1);
        if (chapterNumber <= 0 && routeObj != null) chapterNumber = routeObj.optInt("chapterNumber", -1);
        if (runId.isEmpty() && routeObj != null) runId = routeObj.optString("runId", "").trim();
        if (key.isEmpty()) key = !runId.isEmpty() ? runId : "stage-" + System.currentTimeMillis();
        String title = data.optString("title", "").trim();
        if (title.isEmpty()) title = "书童 Pagekin";
        String text = data.optString("text", "");
        if (text.trim().isEmpty()) text = data.optString("body", "");
        String channelReq = data.optString("channel", "");
        if (channelReq.trim().isEmpty()) channelReq = data.optString("severity", "");
        String channelId = normalizeStageChannel(channelReq);
        boolean ongoing = data.optBoolean("ongoing", false) || TaskForegroundService.CHANNEL_BACKGROUND.equals(channelId);
        int explicitId = data.optInt("notificationId", 0);
        int notificationId = stageNotificationId(key, explicitId);
        String routeJson = routeObj != null ? routeObj.toString() : null;

        TaskForegroundService.ensureChannels(ctx);
        // Debug-only denied simulation (never active in release builds): lets e2e on Android 9 (no runtime
        // POST_NOTIFICATIONS permission) exercise the same degradation branch as an OS-level denial.
        if (BuildConfig.DEBUG && ctx.getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE).getBoolean(DEBUG_PREF_SIMULATE_NOTIFY_DENIED, false)) {
            Log.w(TAG, "showStageNotification denied (debug simulateNotificationDenied) key=" + key);
            call.resolve(stageDeniedResult(ctx, "NOTIFICATION_PERMISSION_DENIED", channelId, key, notificationId, false, "debug simulated denial"));
            return;
        }
        boolean permissionGranted = Build.VERSION.SDK_INT < 33
            || ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        boolean notificationsEnabled;
        try { notificationsEnabled = NotificationManagerCompat.from(ctx).areNotificationsEnabled(); } catch (Exception e) { notificationsEnabled = false; }
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        if (nm == null) {
            Log.w(TAG, "showStageNotification: NotificationManager unavailable key=" + key);
            call.resolve(stageDeniedResult(ctx, "NOTIFICATION_SERVICE_UNAVAILABLE", channelId, key, notificationId, permissionGranted, null));
            return;
        }
        if (!permissionGranted || !notificationsEnabled) {
            String reason = !permissionGranted ? "NOTIFICATION_PERMISSION_DENIED" : "NOTIFICATIONS_DISABLED";
            Log.w(TAG, "showStageNotification denied reason=" + reason + " key=" + key + " sdk=" + Build.VERSION.SDK_INT);
            call.resolve(stageDeniedResult(ctx, reason, channelId, key, notificationId, permissionGranted, "通知将被降级为仅内存记录/应用内提示"));
            return;
        }
        try {
            boolean zh = TaskForegroundService.isChineseLocale();
            boolean failed = TaskForegroundService.CHANNEL_FAILED.equals(channelId);
            boolean background = TaskForegroundService.CHANNEL_BACKGROUND.equals(channelId);
            int iconRes = failed ? android.R.drawable.stat_notify_error
                : background ? android.R.drawable.stat_sys_download
                : android.R.drawable.ic_dialog_info;
            int priority = failed ? NotificationCompat.PRIORITY_HIGH
                : background ? NotificationCompat.PRIORITY_LOW
                : NotificationCompat.PRIORITY_DEFAULT;
            String category = failed ? NotificationCompat.CATEGORY_ERROR
                : background ? NotificationCompat.CATEGORY_PROGRESS
                : NotificationCompat.CATEGORY_STATUS;
            boolean autoCancel = !ongoing;

            final long postedToken = System.currentTimeMillis();
            Intent openIntent = buildStageNotificationIntent(ctx, "click", key, notificationId, channelId, title, text, routeJson, runId, chapterNumber, postedToken);
            PendingIntent contentIntent = PendingIntent.getActivity(
                ctx, notificationId, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, channelId)
                .setSmallIcon(iconRes)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
                .setPriority(priority)
                .setCategory(category)
                .setAutoCancel(autoCancel)
                .setOngoing(ongoing)
                .setOnlyAlertOnce(false)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setShowWhen(true)
                .setWhen(System.currentTimeMillis())
                .setContentIntent(contentIntent);

            // Action buttons: stop → TaskActionReceiver broadcast (cancels notification, delivers {runId, action:'stop'});
            // open → same as click content intent.
            JSONArray actionsOut = new JSONArray();
            Object actionsRaw = data.opt("actions");
            if (actionsRaw instanceof String) {
                try { actionsRaw = new JSONArray((String) actionsRaw); } catch (Exception ignored) { actionsRaw = null; }
            }
            if (actionsRaw instanceof JSONArray) {
                JSONArray arr = (JSONArray) actionsRaw;
                Set<String> seen = new HashSet<>();
                for (int i = 0; i < arr.length() && actionsOut.length() < 3; i++) {
                    Object rawItem = arr.opt(i);
                    String actionId = null;
                    String label = null;
                    if (rawItem instanceof String) {
                        actionId = ((String) rawItem).trim();
                    } else if (rawItem instanceof JSONObject) {
                        JSONObject obj = (JSONObject) rawItem;
                        actionId = obj.optString("id", "").trim();
                        label = obj.optString("label", "").trim();
                    }
                    if (actionId == null || actionId.isEmpty() || seen.contains(actionId)) continue;
                    if (!actionId.equals("stop") && !actionId.equals("open")) continue;
                    seen.add(actionId);
                    if (label == null || label.isEmpty()) {
                        label = actionId.equals("stop") ? (zh ? "停止" : "Stop") : (zh ? "打开" : "Open");
                    }
                    if (actionId.equals("stop")) {
                        Intent stopIntent = new Intent(ctx, TaskActionReceiver.class)
                            .setAction(TaskActionReceiver.ACTION_STOP_STAGE);
                        stopIntent.putExtra(NotificationActionStore.EXTRA_ACTION, "stop");
                        stopIntent.putExtra(NotificationActionStore.EXTRA_KEY, key);
                        stopIntent.putExtra(NotificationActionStore.EXTRA_NOTIFICATION_ID, notificationId);
                        stopIntent.putExtra(NotificationActionStore.EXTRA_CHANNEL, channelId);
                        stopIntent.putExtra(NotificationActionStore.EXTRA_TITLE, title);
                        stopIntent.putExtra(NotificationActionStore.EXTRA_TEXT, text);
                        if (!runId.isEmpty()) stopIntent.putExtra(NotificationActionStore.EXTRA_RUN_ID, runId);
                        if (chapterNumber > 0) stopIntent.putExtra(NotificationActionStore.EXTRA_CHAPTER, chapterNumber);
                        if (routeJson != null) stopIntent.putExtra(NotificationActionStore.EXTRA_ROUTE, routeJson);
                        stopIntent.putExtra(NotificationActionStore.EXTRA_DELIVERY_ID, key + ":stop:" + notificationId + ":" + postedToken);
                        PendingIntent stopPi = PendingIntent.getBroadcast(
                            ctx, notificationId + 40, stopIntent,
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                        builder.addAction(android.R.drawable.ic_menu_close_clear_cancel, label, stopPi);
                    } else {
                        Intent openActionIntent = buildStageNotificationIntent(ctx, "open", key, notificationId, channelId, title, text, routeJson, runId, chapterNumber, postedToken);
                        PendingIntent openPi = PendingIntent.getActivity(
                            ctx, notificationId + 20, openActionIntent,
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                        builder.addAction(iconRes, label, openPi);
                    }
                    JSONObject spec = new JSONObject();
                    spec.put("id", actionId);
                    spec.put("label", label);
                    actionsOut.put(spec);
                }
            }

            Notification notification = builder.build();
            nm.notify(notificationId, notification);

            NotificationChannel ch = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? nm.getNotificationChannel(channelId) : null;
            JSObject res = new JSObject();
            res.put("shown", true);
            res.put("delivered", true);
            res.put("ok", true);
            res.put("notificationId", notificationId);
            res.put("notificationKey", key);
            res.put("channelId", channelId);
            res.put("channelName", ch != null ? ch.getName() : channelId);
            res.put("importance", ch != null ? ch.getImportance() : (failed ? NotificationManager.IMPORTANCE_HIGH : background ? NotificationManager.IMPORTANCE_LOW : NotificationManager.IMPORTANCE_DEFAULT));
            res.put("title", title);
            res.put("text", text);
            res.put("route", routeObj != null ? routeObj : JSONObject.NULL);
            res.put("routeInferred", data.optBoolean("routeInferred", false));
            res.put("runId", runId.isEmpty() ? JSONObject.NULL : runId);
            res.put("chapterNumber", chapterNumber > 0 ? chapterNumber : JSONObject.NULL);
            res.put("actions", actionsOut);
            res.put("ongoing", ongoing);
            res.put("autoCancel", autoCancel);
            res.put("permissionGranted", true);
            res.put("notificationsEnabled", true);
            res.put("fallback", JSONObject.NULL);
            res.put("postedAt", System.currentTimeMillis());
            Log.i(TAG, "showStageNotification posted id=" + notificationId + " key=" + key + " channel=" + channelId + " actions=" + actionsOut.length());
            call.resolve(res);
        } catch (SecurityException se) {
            Log.w(TAG, "showStageNotification SecurityException key=" + key, se);
            call.resolve(stageDeniedResult(ctx, "NOTIFICATION_PERMISSION_DENIED", channelId, key, notificationId, false, se.getMessage()));
        } catch (Exception e) {
            Log.w(TAG, "showStageNotification failed key=" + key, e);
            JSObject res = new JSObject();
            res.put("shown", false);
            res.put("delivered", false);
            res.put("ok", false);
            res.put("reason", "NOTIFICATION_FAILED");
            res.put("code", "NOTIFICATION_FAILED");
            res.put("message", e.getClass().getSimpleName() + ": " + e.getMessage());
            res.put("channelId", channelId);
            res.put("notificationKey", key);
            res.put("notificationId", notificationId);
            res.put("fallback", "memory_only");
            call.resolve(res);
        }
    }

    /** P2-13 F-02：取消指定舞台通知（{id|key|notificationId} 任一）。 */
    @PluginMethod
    public void cancelStageNotification(PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        JSObject data = call.getData();
        if (data == null) data = new JSObject();
        String key = data.optString("id", data.optString("key", "")).trim();
        int notificationId = data.optInt("notificationId", 0);
        if (notificationId <= 0 && !key.isEmpty()) notificationId = stageNotificationId(key, 0);
        boolean canceled = false;
        if (notificationId > 0) {
            try {
                NotificationManager nm = ctx.getSystemService(NotificationManager.class);
                if (nm != null) { nm.cancel(notificationId); canceled = true; }
            } catch (Exception e) {
                Log.w(TAG, "cancelStageNotification failed id=" + notificationId, e);
            }
        }
        JSObject res = new JSObject();
        res.put("canceled", canceled);
        res.put("notificationId", notificationId);
        res.put("notificationKey", key.isEmpty() ? JSONObject.NULL : key);
        call.resolve(res);
    }

    /** P2-13 F-02：取出并清空待处理的通知动作（点击/停止），供 bridge-shim 启动/轮询消费。 */
    @PluginMethod
    public void consumePendingNotificationAction(PluginCall call) {
        JSONArray pending = NotificationActionStore.drain(getContext().getApplicationContext());
        JSArray actions = new JSArray();
        for (int i = 0; i < pending.length(); i++) {
            JSONObject obj = pending.optJSONObject(i);
            if (obj != null) actions.put(toJSObject(obj));
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("count", pending.length());
        res.put("actions", actions);
        res.put("action", pending.length() > 0 && pending.optJSONObject(0) != null ? toJSObject(pending.optJSONObject(0)) : JSONObject.NULL);
        call.resolve(res);
    }

    /** P2-13 F-02：只读查看待处理通知动作（诊断用）。 */
    @PluginMethod
    public void getPendingNotificationActions(PluginCall call) {
        JSONArray pending = NotificationActionStore.peek(getContext().getApplicationContext());
        JSArray actions = new JSArray();
        for (int i = 0; i < pending.length(); i++) {
            JSONObject obj = pending.optJSONObject(i);
            if (obj != null) actions.put(toJSObject(obj));
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("count", pending.length());
        res.put("actions", actions);
        call.resolve(res);
    }

    // ------------------------------------------------------------------
    // 5b. 本机截图（MEmu 上 adb screencap 截 WebView 白屏、CDP Page.captureScreenshot 超时时的兜底）
    //     同时尝试 webView.draw(Bitmap) 与 PixelCopy(window)，按非白像素占比择优保存 PNG 到应用外部 files 目录
    // ------------------------------------------------------------------

    private static double[] sampleStats(Bitmap bmp) {
        int w = bmp.getWidth();
        int h = bmp.getHeight();
        int stepX = Math.max(4, w / 60);
        int stepY = Math.max(4, h / 60);
        int total = 0;
        int nonWhite = 0;
        HashSet<Integer> colors = new HashSet<>();
        for (int y = stepY / 2; y < h; y += stepY) {
            for (int x = stepX / 2; x < w; x += stepX) {
                int p = bmp.getPixel(x, y);
                int a = (p >>> 24) & 0xff;
                int r = (p >> 16) & 0xff;
                int g = (p >> 8) & 0xff;
                int b = p & 0xff;
                total++;
                if (a > 0 && !(r > 244 && g > 244 && b > 244)) nonWhite++;
                colors.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
            }
        }
        return new double[] { total > 0 ? (double) nonWhite / total : 0d, colors.size(), total };
    }

    @PluginMethod
    public void captureScreen(PluginCall call) {
        // 仅 debug 构建可用的截图兜底（MEmu 上 adb screencap 截 WebView 白屏、CDP Page.captureScreenshot 超时）。
        // release 构建直接拒绝 DEBUG_ONLY，不执行任何 WebView.draw / PixelCopy / 写文件。
        if (!BuildConfig.DEBUG) {
            call.reject("captureScreen 仅在 debug 构建可用（release 已禁用）", "DEBUG_ONLY");
            return;
        }
        final String rawName = call.getString("name", "shot");
        final String name = rawName.replaceAll("[^a-zA-Z0-9_\\-]", "_");
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("activity 不可用", "NO_ACTIVITY");
            return;
        }
        final WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        activity.runOnUiThread(() -> {
            try {
                final int w = webView != null ? webView.getWidth() : 0;
                final int h = webView != null ? webView.getHeight() : 0;
                if (webView == null || w <= 0 || h <= 0) {
                    call.reject("WebView 尺寸异常: " + w + "x" + h, "NO_VIEW");
                    return;
                }
                final Bitmap drawBmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(drawBmp);
                webView.draw(canvas);
                final double[] drawStats = sampleStats(drawBmp);

                final View decor = activity.getWindow().getDecorView();
                final int dw = decor.getWidth();
                final int dh = decor.getHeight();
                final Bitmap pcBmp = Bitmap.createBitmap(dw > 0 ? dw : w, dh > 0 ? dh : h, Bitmap.Config.ARGB_8888);
                try {
                    PixelCopy.request(activity.getWindow(), pcBmp, copyResult -> {
                        try {
                            double[] pcStats = copyResult == PixelCopy.SUCCESS ? sampleStats(pcBmp) : null;
                            call.resolve(saveCapture(name, drawBmp, drawStats, pcBmp, pcStats, copyResult));
                        } catch (Exception e) {
                            call.reject("保存截图失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "CAPTURE_SAVE_FAILED", e);
                        }
                    }, new Handler(Looper.getMainLooper()));
                } catch (Exception e) {
                    Log.w(TAG, "PixelCopy.request failed, fallback to webView.draw", e);
                    call.resolve(saveCapture(name, drawBmp, drawStats, null, null, -1));
                }
            } catch (Exception e) {
                call.reject("captureScreen 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "CAPTURE_FAILED", e);
            }
        });
    }

    private JSObject saveCapture(String name, Bitmap drawBmp, double[] drawStats, Bitmap pcBmp, double[] pcStats, int pcResult) throws Exception {
        boolean pcOk = pcStats != null && pcStats.length >= 2 && pcStats[0] >= 0;
        boolean usePc = pcOk && (drawStats[1] < 3 || pcStats[0] > drawStats[0] + 0.01);
        Bitmap chosen = usePc ? pcBmp : drawBmp;
        String source = usePc ? "pixelcopy" : "webview.draw";
        double[] chosenStats = usePc ? pcStats : drawStats;

        File dir = getContext().getExternalFilesDir(Environment.DIRECTORY_PICTURES);
        if (dir == null) dir = getContext().getFilesDir();
        if (!dir.exists()) dir.mkdirs();
        File out = new File(dir, name + ".png");
        try (FileOutputStream fos = new FileOutputStream(out)) {
            chosen.compress(Bitmap.CompressFormat.PNG, 100, fos);
        }

        JSObject res = new JSObject();
        res.put("ok", out.length() > 0);
        res.put("source", source);
        res.put("path", out.getAbsolutePath());
        res.put("bytes", out.length());
        res.put("width", chosen.getWidth());
        res.put("height", chosen.getHeight());
        res.put("chosenNonWhiteRatio", chosenStats[0]);
        res.put("chosenDistinctColors", (int) chosenStats[1]);
        res.put("drawNonWhiteRatio", drawStats[0]);
        res.put("drawDistinctColors", (int) drawStats[1]);
        res.put("pixelCopyResult", pcResult);
        res.put("pixelCopySuccess", pcOk);
        if (pcOk) {
            res.put("pixelCopyNonWhiteRatio", pcStats[0]);
            res.put("pixelCopyDistinctColors", (int) pcStats[1]);
        }
        if (pcBmp != null && chosen != pcBmp) pcBmp.recycle();
        if (chosen != drawBmp) drawBmp.recycle();
        return res;
    }

    // ------------------------------------------------------------------
    // 5. SAF：pickTextFile / exportTextFile
    // ------------------------------------------------------------------

    @PluginMethod
    public void pickTextFile(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("text/plain");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivityForResult(call, intent, "pickTextFileResult");
        } catch (Exception e) {
            call.reject("拉起系统文件选择器失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "OPEN_DOCUMENT_FAILED", e);
        }
    }

    @ActivityCallback
    private void pickTextFileResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        try {
            if (result == null || result.getResultCode() != Activity.RESULT_OK) {
                call.reject("用户取消选择文件", "CANCELLED");
                return;
            }
            Intent data = result.getData();
            Uri uri = data != null ? data.getData() : null;
            if (uri == null) {
                call.reject("系统未返回文件 URI", "NO_URI");
                return;
            }
            ContentResolver cr = getContext().getContentResolver();
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            int total = 0;
            try (InputStream in = cr.openInputStream(uri)) {
                if (in == null) {
                    call.reject("无法打开输入流: " + uri, "OPEN_STREAM_FAILED");
                    return;
                }
                byte[] buf = new byte[4096];
                int n;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                    if (total > SAF_READ_LIMIT_BYTES) {
                        call.reject("文件超过 64KB 限制（已读取超过 " + SAF_READ_LIMIT_BYTES + " 字节）", "FILE_TOO_LARGE");
                        return;
                    }
                    bos.write(buf, 0, n);
                }
            }
            byte[] bytes = bos.toByteArray();
            JSObject res = new JSObject();
            res.put("name", queryDisplayName(cr, uri));
            res.put("size", bytes.length);
            res.put("mime", cr.getType(uri));
            res.put("uri", uri.toString());
            res.put("content", new String(bytes, StandardCharsets.UTF_8));
            res.put("limitBytes", SAF_READ_LIMIT_BYTES);
            res.put("truncated", false);
            call.resolve(res);
        } catch (Exception e) {
            call.reject("读取文件失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "READ_FAILED", e);
        }
    }

    @PluginMethod
    public void exportTextFile(PluginCall call) {
        String name = call.getString("name", "pagekin-export.txt");
        String content = call.getString("content", "");
        if (name == null || name.trim().isEmpty()) name = "pagekin-export.txt";
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("text/plain");
        intent.putExtra(Intent.EXTRA_TITLE, name);
        intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        try {
            call.getData().put("_exportContent", content);
            call.getData().put("_exportName", name);
            startActivityForResult(call, intent, "exportTextFileResult");
        } catch (Exception e) {
            call.reject("拉起系统保存对话框失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "CREATE_DOCUMENT_FAILED", e);
        }
    }

    @ActivityCallback
    private void exportTextFileResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        try {
            String content = call.getString("_exportContent", "");
            String requestedName = call.getString("_exportName", "pagekin-export.txt");
            if (result == null || result.getResultCode() != Activity.RESULT_OK) {
                call.reject("用户取消保存文件", "CANCELLED");
                return;
            }
            Intent data = result.getData();
            Uri uri = data != null ? data.getData() : null;
            if (uri == null) {
                call.reject("系统未返回目标 URI", "NO_URI");
                return;
            }
            ContentResolver cr = getContext().getContentResolver();
            byte[] bytes = content.getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = cr.openOutputStream(uri, "wt")) {
                if (out == null) {
                    call.reject("无法打开输出流: " + uri, "OPEN_STREAM_FAILED");
                    return;
                }
                out.write(bytes);
                out.flush();
            }
            JSObject res = new JSObject();
            res.put("saved", true);
            res.put("requestedName", requestedName);
            res.put("name", queryDisplayName(cr, uri));
            res.put("uri", uri.toString());
            res.put("bytes", bytes.length);
            res.put("chars", content.length());
            call.resolve(res);
        } catch (Exception e) {
            call.reject("写入文件失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "WRITE_FAILED", e);
        }
    }

    private String queryDisplayName(ContentResolver cr, Uri uri) {
        try (Cursor c = cr.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String v = c.getString(idx);
                    if (v != null && !v.isEmpty()) return v;
                }
            }
        } catch (Exception ignored) {
        }
        String last = uri.getLastPathSegment();
        return last != null ? last : "unknown";
    }

    // ------------------------------------------------------------------
    // 6. 应用更新机制（P1-7）：检查更新 → 下载 → SHA-256 校验 → 调起系统安装器
    //    渠道：BuildConfig.UPDATE_CHANNEL（Gradle -PpagekinChannel=play → "play"，默认 "github"）
    //    - play：直接返回 { channel:"play", storeManaged:true }，不下载、不调起安装器
    //    - github：URL 仅允许 https 或本机回环 http（127.0.0.1/localhost/::1，本地 mock 用）；
    //      后台线程流式下载到 cacheDir/updates/<name>.part → 改名为目标文件 → SHA-256 校验 →
    //      FileProvider + ACTION_VIEW(application/vnd.android.package-archive) 调起系统安装器
    //    进度：notifyListeners("updateProgress", {phase, received, total, percent, fileName, url})（主线程投递）
    //          + getUpdateState() 轮询（state: idle/downloading/verifying/ready/installing/error）
    // ------------------------------------------------------------------

    private static final class UpdateStatus {
        String state = "idle";
        String phase = "idle";
        String url = null;
        String fileName = null;
        String filePath = null;
        String channel = null;
        long received = 0L;
        long total = -1L;
        double percent = 0d;
        long size = 0L;
        String sha256Expected = null;
        String sha256Actual = null;
        String error = null;
        String errorCode = null;
        boolean installing = false;
        boolean needsInstallPermission = false;
        boolean cacheHit = false;
        long startedAt = 0L;
        long updatedAt = 0L;
        long downloadMs = 0L;
        long verifyMs = 0L;
        long finishedAt = 0L;
        int eventsEmitted = 0;
    }

    private static final class UpdateHttpException extends Exception {
        final int status;

        UpdateHttpException(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    private void ensureUpdateExecutor() {
        synchronized (updateStatus) {
            if (updateExecutor == null || updateExecutor.isShutdown()) {
                updateExecutor = Executors.newSingleThreadExecutor(r -> {
                    Thread t = new Thread(r, "PagekinUpdate");
                    t.setDaemon(true);
                    return t;
                });
            }
        }
    }

    private String currentVersionName(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (pi != null && pi.versionName != null && !pi.versionName.isEmpty()) return pi.versionName;
        } catch (Exception ignored) {
        }
        return "1.0";
    }

    /** P2-13 G-12：真实 versionCode（与 getBootConfig.versionName 一起经 bridge-shim 传给 Node app:get-info）。 */
    private long currentVersionCode(Context ctx) {
        try {
            PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
            if (pi != null) {
                return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : (long) pi.versionCode;
            }
        } catch (Exception ignored) {
        }
        return 1L;
    }

    private String updateUserAgent(Context ctx) {
        return "Pagekin-Android-Update/" + currentVersionName(ctx) + " (" + Build.MODEL + "; Android " + Build.VERSION.RELEASE + ")";
    }

    private static void putNullable(JSObject o, String key, String value) {
        if (value == null) o.put(key, JSONObject.NULL);
        else o.put(key, value);
    }

    private JSObject updateError(String code, String message) {
        JSObject o = new JSObject();
        o.put("error", message != null ? message : code);
        o.put("code", code);
        return o;
    }

    private static boolean isLoopbackHost(String host) {
        if (host == null) return false;
        String h = host.trim().toLowerCase(Locale.ROOT);
        return h.equals("127.0.0.1") || h.equals("localhost") || h.equals("::1") || h.equals("[::1]");
    }

    /** URL 白名单：https；或 http 且主机为回环地址（127.0.0.1/localhost/::1，供本地 mock 与自动化测试）。 */
    private static String checkUpdateUrl(String urlStr) {
        if (urlStr == null || urlStr.trim().isEmpty()) return "缺少 URL";
        try {
            URL u = new URL(urlStr.trim());
            String proto = u.getProtocol() == null ? "" : u.getProtocol().toLowerCase(Locale.ROOT);
            String host = u.getHost();
            if (host == null || host.isEmpty()) return "URL 缺少主机名";
            if ("https".equals(proto)) return null;
            if ("http".equals(proto) && isLoopbackHost(host)) return null;
            return "仅允许 https 或本机回环 http 地址（127.0.0.1/localhost）：" + proto + "://" + host;
        } catch (Exception e) {
            return "URL 非法: " + e.getClass().getSimpleName() + ": " + e.getMessage();
        }
    }

    private static String readLimited(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) != -1) {
            if (bos.size() + n > maxBytes) throw new IOException("响应超过大小上限 " + maxBytes + " 字节");
            bos.write(buf, 0, n);
        }
        return new String(bos.toByteArray(), StandardCharsets.UTF_8);
    }

    /** 打开 GET 连接并手动跟随最多 UPDATE_MAX_REDIRECTS 次重定向（每一跳都重新做 URL 白名单校验）。 */
    private HttpURLConnection openUpdateConnection(Context ctx, String urlStr, String accept, int connectTimeoutMs, int readTimeoutMs) throws Exception {
        String current = urlStr;
        for (int hop = 0; hop <= UPDATE_MAX_REDIRECTS; hop++) {
            String bad = checkUpdateUrl(current);
            if (bad != null) throw new IllegalArgumentException("URL_NOT_ALLOWED: " + bad);
            URL u = new URL(current);
            HttpURLConnection conn = (HttpURLConnection) u.openConnection();
            try {
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(connectTimeoutMs);
                conn.setReadTimeout(readTimeoutMs);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("User-Agent", updateUserAgent(ctx));
                conn.setRequestProperty("Accept", accept);
                conn.setRequestProperty("Accept-Encoding", "identity");
                int code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null || loc.trim().isEmpty()) throw new UpdateHttpException(code, "HTTP " + code + " 重定向缺少 Location");
                    URL next = new URL(u, loc.trim());
                    current = next.toString();
                    continue;
                }
                if (code < 200 || code >= 300) {
                    String msg = "";
                    try (InputStream es = conn.getErrorStream()) {
                        if (es != null) msg = readLimited(es, 300);
                    } catch (Exception ignored) {
                    }
                    conn.disconnect();
                    throw new UpdateHttpException(code, "HTTP " + code + (msg.isEmpty() ? "" : " " + msg.replaceAll("\\s+", " ").trim()));
                }
                return conn;
            } catch (UpdateHttpException | IllegalArgumentException e) {
                try { conn.disconnect(); } catch (Exception ignored) {}
                throw e;
            } catch (Exception e) {
                try { conn.disconnect(); } catch (Exception ignored) {}
                throw e;
            }
        }
        throw new UpdateHttpException(310, "重定向次数过多（>" + UPDATE_MAX_REDIRECTS + "）");
    }

    private static String normalizeVersionTag(String tag) {
        String s = tag == null ? "" : tag.trim();
        while (s.startsWith("v") || s.startsWith("V")) s = s.substring(1);
        return s;
    }

    /** 只取数字与点的前缀（忽略 -android.N / -beta / +build 等后缀），用于数字比较。 */
    private static int[] parseVersionNumbers(String v) {
        if (v == null) return new int[] { 0 };
        String s = v.trim();
        while (s.startsWith("v") || s.startsWith("V")) s = s.substring(1);
        int end = 0;
        while (end < s.length()) {
            char c = s.charAt(end);
            if ((c >= '0' && c <= '9') || c == '.') end++;
            else break;
        }
        String numeric = s.substring(0, end);
        if (numeric.isEmpty()) return new int[] { 0 };
        String[] parts = numeric.split("\\.");
        int[] out = new int[Math.max(parts.length, 1)];
        for (int i = 0; i < parts.length; i++) {
            try {
                out[i] = parts[i].isEmpty() ? 0 : Integer.parseInt(parts[i]);
            } catch (NumberFormatException e) {
                out[i] = 0;
            }
        }
        return out;
    }

    private static int compareVersions(String a, String b) {
        int[] x = parseVersionNumbers(a);
        int[] y = parseVersionNumbers(b);
        int n = Math.max(x.length, y.length);
        for (int i = 0; i < n; i++) {
            int xa = i < x.length ? x[i] : 0;
            int yb = i < y.length ? y[i] : 0;
            if (xa != yb) return xa < yb ? -1 : 1;
        }
        return 0;
    }

    private static String globToRegex(String glob) {
        StringBuilder sb = new StringBuilder("^");
        for (int i = 0; i < glob.length(); i++) {
            char c = glob.charAt(i);
            switch (c) {
                case '*': sb.append(".*"); break;
                case '?': sb.append('.'); break;
                case '.': case '\\': case '+': case '(': case ')': case '[': case ']':
                case '{': case '}': case '^': case '$': case '|':
                    sb.append('\\').append(c); break;
                default: sb.append(c);
            }
        }
        sb.append('$');
        return sb.toString();
    }

    private static String summarizeNotes(String raw) {
        if (raw == null) return "";
        String s = raw.replace("\r\n", "\n").replace('\r', '\n').trim();
        if (s.length() <= UPDATE_NOTES_MAX_CHARS) return s;
        return s.substring(0, UPDATE_NOTES_MAX_CHARS) + "…(truncated " + (s.length() - UPDATE_NOTES_MAX_CHARS) + " chars)";
    }

    private static String resolveUpdateFileName(String fileNameParam, String urlStr) {
        String name = null;
        if (fileNameParam != null && !fileNameParam.trim().isEmpty()) {
            name = fileNameParam.trim();
        } else {
            try {
                URL u = new URL(urlStr);
                String p = u.getPath();
                if (p != null) {
                    int idx = p.lastIndexOf('/');
                    name = idx >= 0 ? p.substring(idx + 1) : p;
                }
            } catch (Exception ignored) {
            }
        }
        if (name == null) return null;
        name = name.replace('\\', '_').replace('/', '_');
        name = name.replaceAll("[^A-Za-z0-9._-]", "_");
        while (name.contains("..")) name = name.replace("..", ".");
        while (name.startsWith(".")) name = name.substring(1);
        if (name.isEmpty()) return null;
        if (name.length() > UPDATE_MAX_FILENAME_LEN) name = name.substring(name.length() - UPDATE_MAX_FILENAME_LEN);
        if (!name.toLowerCase(Locale.ROOT).endsWith(".apk")) name = name + ".apk";
        return name;
    }

    private static String normalizeSha256(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.toLowerCase(Locale.ROOT).startsWith("sha256:")) s = s.substring(7).trim();
        if (s.isEmpty()) return null;
        String token = s.split("\\s+")[0].trim().toLowerCase(Locale.ROOT);
        return token.matches("[0-9a-f]{64}") ? token : null;
    }

    private static String extractSha256FromText(String text) {
        if (text == null) return null;
        Matcher m = Pattern.compile("(?i)\\b([0-9a-f]{64})\\b").matcher(text);
        return m.find() ? m.group(1).toLowerCase(Locale.ROOT) : null;
    }

    private static String sha256File(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[65536];
        try (InputStream in = new FileInputStream(f)) {
            int n;
            while ((n = in.read(buf)) != -1) md.update(buf, 0, n);
        }
        byte[] d = md.digest();
        StringBuilder sb = new StringBuilder(d.length * 2);
        for (byte b : d) sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return sb.toString();
    }

    private boolean canRequestPackageInstalls(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        try {
            return ctx.getPackageManager().canRequestPackageInstalls();
        } catch (Exception e) {
            return false;
        }
    }

    private JSObject runOnMainSync(final Callable<JSObject> task) throws Exception {
        if (Looper.myLooper() == Looper.getMainLooper()) return task.call();
        final AtomicReference<JSObject> ref = new AtomicReference<>();
        final AtomicReference<Throwable> err = new AtomicReference<>();
        final CountDownLatch latch = new CountDownLatch(1);
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                ref.set(task.call());
            } catch (Throwable t) {
                err.set(t);
            } finally {
                latch.countDown();
            }
        });
        boolean done = latch.await(8000, TimeUnit.MILLISECONDS);
        if (!done) throw new IllegalStateException("主线程执行超时");
        if (err.get() != null) throw new Exception(err.get());
        JSObject r = ref.get();
        return r != null ? r : new JSObject();
    }

    private void emitUpdateProgress(final String phase, final long received, final long total, final String fileName, final String url) {
        double pct = total > 0 ? Math.min(100d, received * 100d / total) : -1d;
        final JSObject data = new JSObject();
        data.put("phase", phase);
        data.put("received", received);
        data.put("total", total);
        data.put("percent", Math.round(pct * 10d) / 10d);
        putNullable(data, "fileName", fileName);
        putNullable(data, "url", url);
        data.put("at", System.currentTimeMillis());
        synchronized (updateStatus) {
            updateStatus.eventsEmitted++;
        }
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                notifyListeners("updateProgress", data);
            } catch (Throwable t) {
                Log.w(TAG, "notifyListeners(updateProgress) failed: " + t.getClass().getSimpleName());
            }
        });
    }

    private void setUpdateError(Context ctx, String code, String message, String url, String fileName, String channel) {
        synchronized (updateStatus) {
            updateStatus.state = "error";
            updateStatus.phase = "error";
            updateStatus.error = message;
            updateStatus.errorCode = code;
            updateStatus.installing = false;
            updateStatus.finishedAt = System.currentTimeMillis();
            updateStatus.updatedAt = updateStatus.finishedAt;
            if (url != null) updateStatus.url = url;
            if (fileName != null) updateStatus.fileName = fileName;
            if (channel != null) updateStatus.channel = channel;
        }
    }

    private JSObject buildUpdateStateSnapshot(Context ctx) {
        JSObject res = new JSObject();
        synchronized (updateStatus) {
            res.put("state", updateStatus.state);
            res.put("phase", updateStatus.phase);
            putNullable(res, "url", updateStatus.url);
            putNullable(res, "fileName", updateStatus.fileName);
            putNullable(res, "filePath", updateStatus.filePath);
            putNullable(res, "channel", updateStatus.channel);
            res.put("received", updateStatus.received);
            res.put("total", updateStatus.total);
            res.put("percent", Math.round(updateStatus.percent * 10d) / 10d);
            res.put("size", updateStatus.size);
            putNullable(res, "sha256Expected", updateStatus.sha256Expected);
            putNullable(res, "sha256Actual", updateStatus.sha256Actual);
            putNullable(res, "sha256", updateStatus.sha256Actual);
            putNullable(res, "error", updateStatus.error);
            putNullable(res, "errorCode", updateStatus.errorCode);
            res.put("installing", updateStatus.installing);
            res.put("needsInstallPermission", updateStatus.needsInstallPermission);
            res.put("cacheHit", updateStatus.cacheHit);
            res.put("startedAt", updateStatus.startedAt);
            res.put("updatedAt", updateStatus.updatedAt);
            res.put("downloadMs", updateStatus.downloadMs);
            res.put("verifyMs", updateStatus.verifyMs);
            res.put("finishedAt", updateStatus.finishedAt);
            res.put("eventsEmitted", updateStatus.eventsEmitted);
        }
        res.put("configuredChannel", BuildConfig.UPDATE_CHANNEL);
        res.put("versionName", currentVersionName(ctx));
        res.put("canInstallPackages", canRequestPackageInstalls(ctx));
        res.put("updateDir", new File(ctx.getCacheDir(), "updates").getAbsolutePath());
        putNullable(res, "lastDownloadedPath", lastDownloadedUpdateFile != null ? lastDownloadedUpdateFile.getAbsolutePath() : null);
        res.put("now", System.currentTimeMillis());
        return res;
    }

    /** 最后更新状态（供 JS 轮询；与 updateProgress 事件互补）。state: idle/downloading/verifying/ready/installing/error */
    @PluginMethod
    public void getUpdateState(PluginCall call) {
        call.resolve(buildUpdateStateSnapshot(getContext().getApplicationContext()));
    }

    /**
     * 检查更新：后台线程拉取 GitHub latest release JSON（或 feedUrl 指定的同结构 JSON），
     * 解析 tag_name/name/assets/body，按 assetPattern（默认 *android*arm64*.apk，不区分大小写）筛选 APK 资产，
     * 用当前 versionName（可含 -android.N 后缀，仅比数字部分）与 latest 版本号做数字比较。
     * 失败 resolved { error, code }（URL_NOT_ALLOWED / HTTP_xxx / TIMEOUT / NETWORK_ERROR / JSON_PARSE_ERROR / INVALID_RELEASE）。
     */
    @PluginMethod
    public void checkForUpdate(PluginCall call) {
        final Context ctx = getContext().getApplicationContext();
        final String feedUrlParam = call.getString("feedUrl");
        final String ownerParam = call.getString("owner");
        final String repoParam = call.getString("repo");
        final String currentVersionParam = call.getString("currentVersion");
        final String assetPatternParam = call.getString("assetPattern");
        final Integer timeoutParam = call.getInt("timeoutMs");
        ensureUpdateExecutor();
        final ExecutorService exec;
        synchronized (updateStatus) {
            exec = updateExecutor;
        }
        try {
            exec.execute(() -> {
                JSObject res;
                try {
                    res = doCheckForUpdate(ctx, feedUrlParam, ownerParam, repoParam, currentVersionParam, assetPatternParam, timeoutParam);
                } catch (Exception e) {
                    res = updateError("CHECK_FAILED", "checkForUpdate 异常: " + e.getClass().getSimpleName() + ": " + e.getMessage());
                }
                call.resolve(res);
            });
        } catch (Exception e) {
            call.resolve(updateError("UPDATE_EXECUTOR_UNAVAILABLE", "更新线程池不可用: " + e.getMessage()));
        }
    }

    private JSObject doCheckForUpdate(Context ctx, String feedUrlParam, String ownerParam, String repoParam, String currentVersionParam, String assetPatternParam, Integer timeoutParam) throws Exception {
        // P2-12（仅 debug 测试钩子）：android e2e 可通过 setDebugBootFlags({updateFeedUrl}) 指向本地 mock release feed；
        // release 构建 BuildConfig.DEBUG=false，此分支不生效（恒走 GitHub latest / 调用方 feedUrl）。
        if ((feedUrlParam == null || feedUrlParam.trim().isEmpty()) && BuildConfig.DEBUG) {
            String override = ctx.getSharedPreferences(DEBUG_PREFS, Context.MODE_PRIVATE).getString(DEBUG_PREF_UPDATE_FEED_URL, null);
            if (override != null && !override.trim().isEmpty()) feedUrlParam = override.trim();
        }
        String currentVersion = (currentVersionParam != null && !currentVersionParam.trim().isEmpty()) ? currentVersionParam.trim() : currentVersionName(ctx);
        String owner = (ownerParam != null && !ownerParam.trim().isEmpty()) ? ownerParam.trim() : UPDATE_DEFAULT_OWNER;
        String repo = (repoParam != null && !repoParam.trim().isEmpty()) ? repoParam.trim() : UPDATE_DEFAULT_REPO;
        String feedUrl;
        if (feedUrlParam != null && !feedUrlParam.trim().isEmpty()) {
            feedUrl = feedUrlParam.trim();
        } else {
            if (!owner.matches("[A-Za-z0-9_.-]+") || !repo.matches("[A-Za-z0-9_.-]+")) {
                return updateError("INVALID_REPOSITORY", "owner/repo 含非法字符: " + owner + "/" + repo);
            }
            feedUrl = UPDATE_API_BASE + owner + "/" + repo + "/releases/latest";
        }
        String urlErr = checkUpdateUrl(feedUrl);
        if (urlErr != null) {
            JSObject res = updateError("URL_NOT_ALLOWED", urlErr);
            res.put("url", feedUrl);
            return res;
        }
        int readTimeout = timeoutParam != null ? Math.max(1000, Math.min(30000, timeoutParam.intValue())) : UPDATE_READ_TIMEOUT_MS;
        int connectTimeout = Math.min(UPDATE_CONNECT_TIMEOUT_MS, readTimeout);
        long t0 = System.currentTimeMillis();
        HttpURLConnection conn = null;
        String body;
        try {
            conn = openUpdateConnection(ctx, feedUrl, "application/vnd.github+json", connectTimeout, readTimeout);
            try (InputStream in = conn.getInputStream()) {
                body = readLimited(in, UPDATE_FEED_MAX_BYTES);
            }
        } catch (UpdateHttpException uhe) {
            JSObject res = updateError("HTTP_" + uhe.status, uhe.getMessage());
            res.put("httpStatus", uhe.status);
            res.put("url", feedUrl);
            return res;
        } catch (SocketTimeoutException ste) {
            JSObject res = updateError("TIMEOUT", "请求超时（" + readTimeout + " ms）: " + ste.getMessage());
            res.put("url", feedUrl);
            return res;
        } catch (IllegalArgumentException iae) {
            JSObject res = updateError("URL_NOT_ALLOWED", iae.getMessage());
            res.put("url", feedUrl);
            return res;
        } catch (IOException ioe) {
            String msg = ioe.getMessage() != null ? ioe.getMessage() : "";
            boolean tooLarge = msg.contains("响应超过大小上限");
            JSObject res = updateError(tooLarge ? "FEED_TOO_LARGE" : "NETWORK_ERROR", (tooLarge ? "" : "网络请求失败: ") + ioe.getClass().getSimpleName() + ": " + msg);
            res.put("url", feedUrl);
            return res;
        } finally {
            if (conn != null) conn.disconnect();
        }
        long fetchMs = System.currentTimeMillis() - t0;
        JSONObject json;
        try {
            json = new JSONObject(body);
        } catch (Exception je) {
            JSObject res = updateError("JSON_PARSE_ERROR", "JSON 解析失败: " + je.getMessage());
            res.put("url", feedUrl);
            return res;
        }
        String tagName = json.optString("tag_name", "").trim();
        if (tagName.isEmpty()) {
            JSObject res = updateError("INVALID_RELEASE", "release JSON 缺少 tag_name");
            res.put("url", feedUrl);
            return res;
        }
        String latestVersion = normalizeVersionTag(tagName);
        String releaseName = json.optString("name", "").trim();
        String htmlUrl = json.optString("html_url", "").trim();
        if (htmlUrl.isEmpty()) htmlUrl = "https://github.com/" + owner + "/" + repo + "/releases/tag/" + tagName;
        String publishedAt = json.optString("published_at", "").trim();
        String notes = summarizeNotes(json.optString("body", ""));
        String pattern = (assetPatternParam != null && !assetPatternParam.trim().isEmpty()) ? assetPatternParam.trim() : UPDATE_DEFAULT_ASSET_PATTERN;
        Pattern re;
        try {
            re = Pattern.compile(globToRegex(pattern), Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
        } catch (Exception pe) {
            re = Pattern.compile(globToRegex(UPDATE_DEFAULT_ASSET_PATTERN), Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
        }
        JSONArray assets = json.optJSONArray("assets");
        String matchedName = null;
        String matchedUrl = null;
        String matchedDigest = null;
        long matchedSize = 0L;
        boolean hasMatch = false;
        String companionShaUrl = null;
        if (assets != null) {
            for (int i = 0; i < assets.length(); i++) {
                JSONObject a = assets.optJSONObject(i);
                if (a == null) continue;
                String an = a.optString("name", "");
                if (an.length() > 0 && re.matcher(an).matches()) {
                    String bu = a.optString("browser_download_url", "").trim();
                    if (!bu.isEmpty()) {
                        hasMatch = true;
                        matchedName = an;
                        matchedUrl = bu;
                        matchedSize = a.optLong("size", 0L);
                        String dg = a.optString("digest", "").trim();
                        if (dg.toLowerCase(Locale.ROOT).startsWith("sha256:")) {
                            matchedDigest = dg.substring(7).trim().toLowerCase(Locale.ROOT);
                            if (!matchedDigest.matches("[0-9a-f]{64}")) matchedDigest = null;
                        }
                        break;
                    }
                }
            }
            // P2-12 T2：伴生 .sha256 资产两遍扫描（与资产顺序无关）
            if (hasMatch && matchedName != null) {
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject a = assets.optJSONObject(i);
                    if (a == null) continue;
                    String an = a.optString("name", "");
                    if (an.equalsIgnoreCase(matchedName + ".sha256") || an.equalsIgnoreCase(matchedName + ".sha256.txt")) {
                        String u = a.optString("browser_download_url", "").trim();
                        if (!u.isEmpty()) { companionShaUrl = u; break; }
                    }
                }
            }
        }
        JSObject res = new JSObject();
        if (!hasMatch) {
            res.put("updateAvailable", false);
            res.put("reason", "NO_ANDROID_ASSET");
            res.put("currentVersion", currentVersion);
            res.put("latestVersion", latestVersion);
            res.put("tagName", tagName);
            res.put("releaseName", releaseName);
            res.put("releaseUrl", htmlUrl);
            res.put("publishedAt", publishedAt);
            res.put("assetPattern", pattern);
            res.put("notes", notes);
            res.put("fetchMs", fetchMs);
            Log.i(TAG, "update check: NO_ANDROID_ASSET tag=" + tagName + " pattern=" + pattern + " fetchMs=" + fetchMs);
            return res;
        }
        boolean updateAvailable = compareVersions(latestVersion, currentVersion) > 0;
        res.put("updateAvailable", updateAvailable);
        res.put("currentVersion", currentVersion);
        res.put("latestVersion", latestVersion);
        res.put("tagName", tagName);
        res.put("releaseName", releaseName);
        res.put("releaseUrl", htmlUrl);
        res.put("publishedAt", publishedAt);
        res.put("assetName", matchedName);
        res.put("assetUrl", matchedUrl);
        res.put("size", matchedSize);
        putNullable(res, "sha256Url", companionShaUrl);
        putNullable(res, "sha256", matchedDigest);
        res.put("assetPattern", pattern);
        res.put("notes", notes);
        res.put("fetchMs", fetchMs);
        Log.i(TAG, "update check: updateAvailable=" + updateAvailable + " current=" + currentVersion + " latest=" + latestVersion + " asset=" + matchedName + " fetchMs=" + fetchMs);
        return res;
    }

    /**
     * 下载并安装更新：
     * - 渠道（参数 channel 覆盖 > BuildConfig.UPDATE_CHANNEL）：play → { channel:"play", storeManaged:true } 直接返回；
     * - github：后台线程流式下载到 cacheDir/updates/<fileName>.part → 改名 → SHA-256 校验（sha256 或 sha256Url 文本）
     *   → 一致后调起系统安装器（未授权「安装未知应用」时打开 ACTION_MANAGE_UNKNOWN_APP_SOURCES 并返回 needsInstallPermission:true）。
     * - 重复调用且缓存文件已存在（sha256 匹配或未提供）时跳过下载直接进入安装。
     */
    @PluginMethod
    public void downloadAndInstallUpdate(PluginCall call) {
        final Context ctx = getContext().getApplicationContext();
        final String urlParam = call.getString("url");
        final String sha256Param = call.getString("sha256");
        final String sha256UrlParam = call.getString("sha256Url");
        final String fileNameParam = call.getString("fileName");
        // P2-12 T2：忽略调用方传入的 channel 参数，构建渠道（BuildConfig.UPDATE_CHANNEL）是唯一权威。
        final String channel = effectiveUpdateChannel();
        if ("play".equals(channel)) {
            JSObject res = new JSObject();
            res.put("channel", "play");
            res.put("storeManaged", true);
            res.put("downloadAndInstall", false);
            res.put("reason", "Play 渠道由应用商店托管更新：不下载、不调起安装器");
            call.resolve(res);
            return;
        }
        if (!"github".equals(channel)) {
            call.resolve(updateError("UNKNOWN_CHANNEL", "未知更新渠道: " + channel));
            return;
        }
        if (urlParam == null || urlParam.trim().isEmpty()) {
            call.resolve(updateError("MISSING_URL", "缺少 url 参数"));
            return;
        }
        final String url = urlParam.trim();
        String urlErr = checkUpdateUrl(url);
        if (urlErr != null) {
            JSObject res = updateError("URL_NOT_ALLOWED", urlErr);
            res.put("url", url);
            call.resolve(res);
            return;
        }
        final String fileName = resolveUpdateFileName(fileNameParam, url);
        if (fileName == null) {
            call.resolve(updateError("INVALID_FILE_NAME", "无法确定下载文件名（fileName 为空且 URL 无路径）"));
            return;
        }
        if (!updateBusy.compareAndSet(false, true)) {
            call.resolve(updateError("UPDATE_BUSY", "已有更新任务进行中"));
            return;
        }
        ensureUpdateExecutor();
        final ExecutorService exec;
        synchronized (updateStatus) {
            exec = updateExecutor;
        }
        try {
            exec.execute(() -> {
                JSObject res;
                try {
                    res = doDownloadVerifyAndInstall(ctx, url, sha256Param, sha256UrlParam, fileName, channel);
                } catch (Throwable t) {
                    String msg = "更新任务异常: " + t.getClass().getSimpleName() + ": " + t.getMessage();
                    Log.w(TAG, "update " + msg);
                    long now = System.currentTimeMillis();
                    synchronized (updateStatus) {
                        updateStatus.state = "error";
                        updateStatus.phase = "error";
                        updateStatus.error = msg;
                        updateStatus.errorCode = "UPDATE_FAILED";
                        updateStatus.installing = false;
                        updateStatus.finishedAt = now;
                        updateStatus.updatedAt = now;
                    }
                    res = updateError("UPDATE_FAILED", msg);
                }
                try {
                    call.resolve(res);
                } catch (Throwable ignored) {
                }
                updateBusy.set(false);
            });
        } catch (Exception e) {
            updateBusy.set(false);
            call.resolve(updateError("UPDATE_EXECUTOR_UNAVAILABLE", "更新线程池不可用: " + e.getMessage()));
        }
    }

    private JSObject doDownloadVerifyAndInstall(Context ctx, String url, String sha256Param, String sha256UrlParam, String fileName, String channel) {
        long startedAt = System.currentTimeMillis();
        String expectedSha = null;
        if (sha256Param != null && !sha256Param.trim().isEmpty()) {
            expectedSha = normalizeSha256(sha256Param);
            if (expectedSha == null) {
                return updateError("INVALID_SHA256", "sha256 参数格式非法（需要 64 位十六进制，可带 sha256: 前缀）");
            }
        }
        String sha256Url = (sha256UrlParam != null && !sha256UrlParam.trim().isEmpty()) ? sha256UrlParam.trim() : null;
        // P2-12 T2 fail-closed：github 渠道必须提供 sha256 或 sha256Url 至少其一，绝不允许跳过校验。
        if (expectedSha == null && sha256Url == null) {
            String msg = "缺少 SHA-256 校验信息：必须提供 sha256 或 sha256Url（fail-closed）";
            setUpdateError(ctx, "UPDATE_SHA256_REQUIRED", msg, url, fileName, channel);
            return updateError("UPDATE_SHA256_REQUIRED", msg);
        }
        File updatesDir = new File(ctx.getCacheDir(), "updates");
        if (!updatesDir.exists() && !updatesDir.mkdirs()) {
            setUpdateError(ctx, "CACHE_DIR_FAILED", "无法创建更新缓存目录: " + updatesDir.getAbsolutePath(), url, fileName, channel);
            return updateError("CACHE_DIR_FAILED", "无法创建更新缓存目录: " + updatesDir.getAbsolutePath());
        }
        if (!updatesDir.isDirectory()) {
            setUpdateError(ctx, "CACHE_DIR_FAILED", "更新缓存路径不是目录: " + updatesDir.getAbsolutePath(), url, fileName, channel);
            return updateError("CACHE_DIR_FAILED", "更新缓存路径不是目录: " + updatesDir.getAbsolutePath());
        }
        File target = new File(updatesDir, fileName);
        File part = new File(updatesDir, fileName + ".part");
        synchronized (updateStatus) {
            updateStatus.state = "downloading";
            updateStatus.phase = "preparing";
            updateStatus.url = url;
            updateStatus.fileName = fileName;
            updateStatus.filePath = target.getAbsolutePath();
            updateStatus.channel = channel;
            updateStatus.received = 0L;
            updateStatus.total = -1L;
            updateStatus.percent = 0d;
            updateStatus.size = 0L;
            updateStatus.sha256Expected = expectedSha;
            updateStatus.sha256Actual = null;
            updateStatus.error = null;
            updateStatus.errorCode = null;
            updateStatus.installing = false;
            updateStatus.needsInstallPermission = false;
            updateStatus.cacheHit = false;
            updateStatus.startedAt = startedAt;
            updateStatus.updatedAt = startedAt;
            updateStatus.downloadMs = 0L;
            updateStatus.verifyMs = 0L;
            updateStatus.finishedAt = 0L;
        }
        // 可选 sha256Url：下载前先取回期望哈希文本（同源 <url>.sha256，如 "<hex>  <file>" 或 "sha256:<hex>"）
        if (expectedSha == null && sha256Url != null) {
            String uErr = checkUpdateUrl(sha256Url);
            if (uErr != null) {
                setUpdateError(ctx, "URL_NOT_ALLOWED", "sha256Url " + uErr, url, fileName, channel);
                return updateError("URL_NOT_ALLOWED", "sha256Url " + uErr);
            }
            HttpURLConnection sc = null;
            try {
                sc = openUpdateConnection(ctx, sha256Url, "text/plain, */*", Math.min(UPDATE_CONNECT_TIMEOUT_MS, UPDATE_READ_TIMEOUT_MS), UPDATE_READ_TIMEOUT_MS);
                String text;
                try (InputStream in = sc.getInputStream()) {
                    text = readLimited(in, 4096);
                }
                expectedSha = extractSha256FromText(text);
                if (expectedSha == null) {
                    setUpdateError(ctx, "SHA256_URL_INVALID", "sha256Url 文本中未找到 64 位十六进制 SHA-256", url, fileName, channel);
                    return updateError("SHA256_URL_INVALID", "sha256Url 文本中未找到 64 位十六进制 SHA-256");
                }
                synchronized (updateStatus) {
                    updateStatus.sha256Expected = expectedSha;
                }
                Log.i(TAG, "update sha256 resolved from sha256Url=" + sha256Url + " sha256=" + expectedSha);
            } catch (UpdateHttpException uhe) {
                String code = "SHA256_URL_FETCH_FAILED";
                setUpdateError(ctx, code, "获取 sha256Url 失败: " + uhe.getMessage(), url, fileName, channel);
                JSObject err = updateError(code, "获取 sha256Url 失败: " + uhe.getMessage());
                err.put("httpStatus", uhe.status);
                return err;
            } catch (Exception e) {
                String code = (e instanceof SocketTimeoutException) ? "TIMEOUT" : "SHA256_URL_FETCH_FAILED";
                String msg = "获取 sha256Url 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage();
                setUpdateError(ctx, code, msg, url, fileName, channel);
                return updateError(code, msg);
            } finally {
                if (sc != null) sc.disconnect();
            }
        }
        // fail-closed 兜底：走到这里 expectedSha 必须已解析（sha256 参数或 sha256Url 文本）
        if (expectedSha == null) {
            String msg = "无法解析 SHA-256 校验值（fail-closed）";
            setUpdateError(ctx, "UPDATE_SHA256_REQUIRED", msg, url, fileName, channel);
            return updateError("UPDATE_SHA256_REQUIRED", msg);
        }
        // 已下载缓存：目标文件存在且哈希与期望一致 → 跳过下载（仍必须哈希一致）
        boolean cacheHit = false;
        if (target.isFile() && target.length() > 0) {
            try {
                String existingSha = sha256File(target);
                cacheHit = expectedSha.equalsIgnoreCase(existingSha);
            } catch (Exception ignored) {
                cacheHit = false;
            }
        }
        if (cacheHit) {
            Log.i(TAG, "update cache hit file=" + target.getName() + " size=" + target.length() + " expectedSha=" + expectedSha);
        } else {
            if (target.exists()) target.delete();
            if (part.exists()) part.delete();
            long dlStart = System.currentTimeMillis();
            HttpURLConnection conn = null;
            long total = -1L;
            long received = 0L;
            try {
                conn = openUpdateConnection(ctx, url, "application/octet-stream, */*", UPDATE_CONNECT_TIMEOUT_MS, UPDATE_READ_TIMEOUT_MS);
                total = conn.getContentLengthLong();
                if (total > UPDATE_MAX_DOWNLOAD_BYTES) {
                    if (part.exists()) part.delete();
                    String msg = "更新包过大（Content-Length=" + total + "，上限 " + UPDATE_MAX_DOWNLOAD_BYTES + " 字节）";
                    setUpdateError(ctx, "DOWNLOAD_TOO_LARGE", msg, url, fileName, channel);
                    JSObject err = updateError("DOWNLOAD_TOO_LARGE", msg);
                    err.put("maxBytes", UPDATE_MAX_DOWNLOAD_BYTES);
                    err.put("total", total);
                    return err;
                }
                Log.i(TAG, "update download start url=" + url + " file=" + fileName + " total=" + total);
                synchronized (updateStatus) {
                    updateStatus.phase = "downloading";
                    updateStatus.total = total;
                    updateStatus.updatedAt = System.currentTimeMillis();
                }
                emitUpdateProgress("downloading", 0L, total, fileName, url);
                long stepBytes = total > 0 ? Math.max(256L * 1024L, total / 50L) : 256L * 1024L;
                long lastEmitAt = 0L;
                long lastEmitBytes = 0L;
                byte[] buf = new byte[65536];
                try (InputStream in = conn.getInputStream(); FileOutputStream fos = new FileOutputStream(part)) {
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        received += n;
                        if (received > UPDATE_MAX_DOWNLOAD_BYTES) {
                            throw new IOException("UPDATE_DOWNLOAD_TOO_LARGE: 下载累计 " + received + " 字节超过上限 " + UPDATE_MAX_DOWNLOAD_BYTES);
                        }
                        fos.write(buf, 0, n);
                        long now = System.currentTimeMillis();
                        boolean last = total > 0 && received >= total;
                        if (last || now - lastEmitAt >= 120L || received - lastEmitBytes >= stepBytes) {
                            lastEmitAt = now;
                            lastEmitBytes = received;
                            synchronized (updateStatus) {
                                updateStatus.received = received;
                                updateStatus.percent = total > 0 ? Math.min(100d, received * 100d / total) : -1d;
                                updateStatus.updatedAt = now;
                            }
                            emitUpdateProgress("downloading", received, total, fileName, url);
                        }
                    }
                    fos.flush();
                }
            } catch (UpdateHttpException uhe) {
                if (part.exists()) part.delete();
                String code = "HTTP_" + uhe.status;
                setUpdateError(ctx, code, uhe.getMessage(), url, fileName, channel);
                JSObject err = updateError(code, uhe.getMessage());
                err.put("httpStatus", uhe.status);
                err.put("fileName", fileName);
                return err;
            } catch (SocketTimeoutException ste) {
                if (part.exists()) part.delete();
                setUpdateError(ctx, "TIMEOUT", "下载超时: " + ste.getMessage(), url, fileName, channel);
                return updateError("TIMEOUT", "下载超时: " + ste.getMessage());
            } catch (IOException ioe) {
                if (part.exists()) part.delete();
                boolean tooLarge = ioe.getMessage() != null && ioe.getMessage().contains("UPDATE_DOWNLOAD_TOO_LARGE");
                String code = tooLarge ? "DOWNLOAD_TOO_LARGE" : "DOWNLOAD_FAILED";
                String msg = tooLarge ? "更新包超过大小上限（" + UPDATE_MAX_DOWNLOAD_BYTES + " 字节）" : "下载失败: " + ioe.getClass().getSimpleName() + ": " + ioe.getMessage();
                setUpdateError(ctx, code, msg, url, fileName, channel);
                return updateError(code, msg);
            } catch (Exception e) {
                if (part.exists()) part.delete();
                String msg = "下载失败: " + e.getClass().getSimpleName() + ": " + e.getMessage();
                setUpdateError(ctx, "DOWNLOAD_FAILED", msg, url, fileName, channel);
                return updateError("DOWNLOAD_FAILED", msg);
            } finally {
                if (conn != null) conn.disconnect();
            }
            if (total >= 0 && received != total) {
                if (part.exists()) part.delete();
                String msg = "下载不完整: 期望 " + total + " 字节，实际 " + received + " 字节";
                setUpdateError(ctx, "DOWNLOAD_INCOMPLETE", msg, url, fileName, channel);
                return updateError("DOWNLOAD_INCOMPLETE", msg);
            }
            if (!part.isFile() || part.length() <= 0) {
                if (part.exists()) part.delete();
                setUpdateError(ctx, "DOWNLOAD_EMPTY", "下载结果为空文件", url, fileName, channel);
                return updateError("DOWNLOAD_EMPTY", "下载结果为空文件");
            }
            if (target.exists()) target.delete();
            if (!part.renameTo(target)) {
                if (part.exists()) part.delete();
                String msg = "临时文件改名失败: " + part.getName() + " -> " + target.getName();
                setUpdateError(ctx, "RENAME_FAILED", msg, url, fileName, channel);
                return updateError("RENAME_FAILED", msg);
            }
            long dlMs = System.currentTimeMillis() - dlStart;
            synchronized (updateStatus) {
                updateStatus.size = target.length();
                updateStatus.received = target.length();
                updateStatus.total = target.length();
                updateStatus.percent = 100d;
                updateStatus.downloadMs = dlMs;
                updateStatus.updatedAt = System.currentTimeMillis();
            }
            Log.i(TAG, "update download complete file=" + target.getAbsolutePath() + " size=" + target.length() + " downloadMs=" + dlMs);
        }
        // 校验阶段
        long vStart = System.currentTimeMillis();
        synchronized (updateStatus) {
            updateStatus.state = "verifying";
            updateStatus.phase = "verifying";
            updateStatus.cacheHit = cacheHit;
            updateStatus.size = target.length();
            updateStatus.updatedAt = System.currentTimeMillis();
        }
        emitUpdateProgress("verifying", target.length(), target.length(), fileName, url);
        String actualSha;
        try {
            actualSha = sha256File(target);
        } catch (Exception e) {
            target.delete();
            String msg = "计算 SHA-256 失败: " + e.getMessage();
            setUpdateError(ctx, "HASH_FAILED", msg, url, fileName, channel);
            return updateError("HASH_FAILED", msg);
        }
        long verifyMs = System.currentTimeMillis() - vStart;
        synchronized (updateStatus) {
            updateStatus.sha256Actual = actualSha;
            updateStatus.verifyMs = verifyMs;
            updateStatus.updatedAt = System.currentTimeMillis();
        }
        if (expectedSha == null) {
            target.delete();
            if (part.exists()) part.delete();
            String msg = "缺少期望 SHA-256 值，拒绝进入安装（fail-closed）";
            setUpdateError(ctx, "UPDATE_SHA256_REQUIRED", msg, url, fileName, channel);
            return updateError("UPDATE_SHA256_REQUIRED", msg);
        }
        if (!expectedSha.equalsIgnoreCase(actualSha)) {
            target.delete();
            if (part.exists()) part.delete();
            synchronized (updateStatus) {
                updateStatus.state = "error";
                updateStatus.phase = "verify_failed";
                updateStatus.error = "UPDATE_SHA256_MISMATCH";
                updateStatus.errorCode = "UPDATE_SHA256_MISMATCH";
                updateStatus.installing = false;
                updateStatus.finishedAt = System.currentTimeMillis();
                updateStatus.updatedAt = updateStatus.finishedAt;
            }
            Log.w(TAG, "update sha256 mismatch expected=" + expectedSha + " actual=" + actualSha + " file deleted");
            JSObject err = new JSObject();
            err.put("error", "UPDATE_SHA256_MISMATCH");
            err.put("code", "UPDATE_SHA256_MISMATCH");
            err.put("expected", expectedSha);
            err.put("actual", actualSha);
            err.put("fileName", fileName);
            err.put("deleted", true);
            return err;
        }
        Log.i(TAG, "update sha256 ok sha256=" + actualSha + " expected=" + expectedSha + " verifyMs=" + verifyMs + " cacheHit=" + cacheHit);
        lastDownloadedUpdateFile = target;
        lastDownloadedUpdateSha = actualSha;
        lastDownloadedUpdateExpectedSha = expectedSha;
        long doneAt = System.currentTimeMillis();
        synchronized (updateStatus) {
            updateStatus.state = "ready";
            updateStatus.phase = "ready";
            updateStatus.size = target.length();
            updateStatus.needsInstallPermission = false;
            updateStatus.installing = false;
            updateStatus.updatedAt = doneAt;
            updateStatus.finishedAt = doneAt;
        }
        final String expectedShaFinal = expectedSha;
        final boolean cacheHitFinal = cacheHit;
        JSObject result;
        try {
            result = runOnMainSync(() -> launchInstallerOnMain(ctx, target, channel, actualSha, expectedShaFinal, cacheHitFinal));
        } catch (Exception e) {
            String msg = "调起安装器异常: " + e.getClass().getSimpleName() + ": " + e.getMessage();
            setUpdateError(ctx, "INSTALL_FAILED", msg, url, fileName, channel);
            return updateError("INSTALL_FAILED", msg);
        }
        if (result.has("error")) return result;
        long dlMs;
        synchronized (updateStatus) {
            dlMs = updateStatus.downloadMs;
        }
        result.put("cacheHit", cacheHit);
        result.put("downloadMs", dlMs);
        result.put("verifyMs", verifyMs);
        result.put("sha256", actualSha);
        result.put("sha256Verified", expectedSha != null);
        result.put("downloadedBytes", target.length());
        return result;
    }

    /**
     * 安装已下载更新：优先使用上次下载的 APK（或 fileName 指定 / cacheDir/updates 下最新 .apk），
     * 不重新下载；同样受渠道控制（play 直接 storeManaged）与「安装未知应用」授权门控。
     */
    @PluginMethod
    public void installDownloadedUpdate(PluginCall call) {
        final Context ctx = getContext().getApplicationContext();
        // P2-12 T2：忽略调用方 channel 参数；构建渠道为唯一权威（play 构建恒 storeManaged）。
        final String channel = effectiveUpdateChannel();
        if ("play".equals(channel)) {
            JSObject res = new JSObject();
            res.put("channel", "play");
            res.put("storeManaged", true);
            res.put("downloadAndInstall", false);
            call.resolve(res);
            return;
        }
        final String fileNameParam = call.getString("fileName");
        final String sha256Param = call.getString("sha256");
        String normalizedParamSha = null;
        if (sha256Param != null && !sha256Param.trim().isEmpty()) {
            normalizedParamSha = normalizeSha256(sha256Param);
            if (normalizedParamSha == null) {
                call.resolve(updateError("INVALID_SHA256", "sha256 参数格式非法（需要 64 位十六进制，可带 sha256: 前缀）"));
                return;
            }
        }
        File updatesDir = new File(ctx.getCacheDir(), "updates");
        File file = null;
        if (fileNameParam != null && !fileNameParam.trim().isEmpty()) {
            String safe = resolveUpdateFileName(fileNameParam, "file:///x/" + fileNameParam);
            if (safe != null) {
                File cand = new File(updatesDir, safe);
                if (cand.isFile() && cand.length() > 0) file = cand;
            }
        }
        if (file == null && lastDownloadedUpdateFile != null && lastDownloadedUpdateFile.isFile() && lastDownloadedUpdateFile.length() > 0) {
            file = lastDownloadedUpdateFile;
        }
        if (file == null && updatesDir.isDirectory()) {
            File[] files = updatesDir.listFiles();
            if (files != null) {
                long best = -1L;
                for (File f : files) {
                    if (f.isFile() && f.getName().toLowerCase(Locale.ROOT).endsWith(".apk") && f.length() > 0 && f.lastModified() > best) {
                        best = f.lastModified();
                        file = f;
                    }
                }
            }
        }
        if (file == null || !file.isFile() || file.length() <= 0) {
            call.resolve(updateError("NO_DOWNLOADED_UPDATE", "没有可安装的已下载更新包，请先调用 downloadAndInstallUpdate"));
            return;
        }
        final File target = file;
        // P2-12 T2：安装前同样强制校验预期哈希（参数或上次已校验下载记录的期望值）；缺失则 fail-closed。
        final String expectedSha = normalizedParamSha != null
            ? normalizedParamSha
            : (lastDownloadedUpdateFile != null && lastDownloadedUpdateFile.getAbsolutePath().equals(target.getAbsolutePath())
                ? lastDownloadedUpdateExpectedSha : null);
        if (expectedSha == null) {
            call.resolve(updateError("UPDATE_SHA256_REQUIRED", "安装已下载更新前缺少预期 SHA-256（fail-closed）：请传入 sha256 或先经 downloadAndInstallUpdate 校验下载"));
            return;
        }
        String cachedSha = null;
        synchronized (updateStatus) {
            if (target.getAbsolutePath().equals(updateStatus.filePath)) cachedSha = updateStatus.sha256Actual;
            updateStatus.sha256Expected = expectedSha;
            updateStatus.fileName = target.getName();
            updateStatus.filePath = target.getAbsolutePath();
            updateStatus.channel = channel;
            updateStatus.size = target.length();
            updateStatus.cacheHit = true;
            updateStatus.error = null;
            updateStatus.errorCode = null;
            updateStatus.finishedAt = 0L;
            updateStatus.updatedAt = System.currentTimeMillis();
        }
        final String actualSha = cachedSha;
        final String cachedShaForLambda = cachedSha;
        if (!updateBusy.compareAndSet(false, true)) {
            call.resolve(updateError("UPDATE_BUSY", "已有更新任务进行中"));
            return;
        }
        ensureUpdateExecutor();
        final ExecutorService exec;
        synchronized (updateStatus) {
            exec = updateExecutor;
        }
        try {
            exec.execute(() -> {
                JSObject res;
                String verifiedSha = cachedShaForLambda;
                try {
                    try {
                        verifiedSha = sha256File(target);
                    } catch (Exception hashErr) {
                        res = updateError("HASH_FAILED", "安装前计算 SHA-256 失败: " + hashErr.getMessage());
                        try { call.resolve(res); } catch (Throwable ignored) { }
                        updateBusy.set(false);
                        return;
                    }
                    if (expectedSha != null && !expectedSha.equalsIgnoreCase(verifiedSha)) {
                        target.delete();
                        if (lastDownloadedUpdateFile != null && lastDownloadedUpdateFile.getAbsolutePath().equals(target.getAbsolutePath())) {
                            lastDownloadedUpdateFile = null;
                            lastDownloadedUpdateSha = null;
                            lastDownloadedUpdateExpectedSha = null;
                        }
                        synchronized (updateStatus) {
                            updateStatus.state = "error";
                            updateStatus.phase = "verify_failed";
                            updateStatus.error = "UPDATE_SHA256_MISMATCH";
                            updateStatus.errorCode = "UPDATE_SHA256_MISMATCH";
                            updateStatus.sha256Actual = verifiedSha;
                            updateStatus.sha256Expected = expectedSha;
                            updateStatus.installing = false;
                            updateStatus.finishedAt = System.currentTimeMillis();
                            updateStatus.updatedAt = updateStatus.finishedAt;
                        }
                        JSObject err = new JSObject();
                        err.put("error", "UPDATE_SHA256_MISMATCH");
                        err.put("code", "UPDATE_SHA256_MISMATCH");
                        err.put("expected", expectedSha);
                        err.put("actual", verifiedSha);
                        err.put("fileName", target.getName());
                        err.put("deleted", true);
                        try { call.resolve(err); } catch (Throwable ignored) { }
                        updateBusy.set(false);
                        return;
                    }
                    final String shaForInstall = verifiedSha;
                    res = runOnMainSync(() -> launchInstallerOnMain(ctx, target, channel, shaForInstall, expectedSha, true));
                    if (!res.has("error")) {
                        res.put("cacheHit", true);
                        res.put("downloadedBytes", target.length());
                        res.put("sha256", shaForInstall);
                        res.put("sha256Verified", true);
                    }
                } catch (Exception e) {
                    res = updateError("INSTALL_FAILED", "调起安装器异常: " + e.getClass().getSimpleName() + ": " + e.getMessage());
                }
                try {
                    call.resolve(res);
                } catch (Throwable ignored) {
                }
                updateBusy.set(false);
            });
        } catch (Exception e) {
            updateBusy.set(false);
            call.resolve(updateError("UPDATE_EXECUTOR_UNAVAILABLE", "更新线程池不可用: " + e.getMessage()));
        }
    }

    private static Set<String> signingDigestsOf(PackageInfo packageInfo) {
        Set<String> out = new HashSet<>();
        if (packageInfo == null) return out;
        Signature[] signatures = null;
        if (Build.VERSION.SDK_INT >= 28) {
            android.content.pm.SigningInfo signingInfo = packageInfo.signingInfo;
            if (signingInfo != null) {
                signatures = signingInfo.hasMultipleSigners()
                    ? signingInfo.getApkContentsSigners()
                    : signingInfo.getSigningCertificateHistory();
                if (signatures == null || signatures.length == 0) signatures = signingInfo.getApkContentsSigners();
            }
        } else {
            signatures = packageInfo.signatures;
        }
        if (signatures == null || signatures.length == 0) {
            // Android 9 上 getPackageArchiveInfo(GET_SIGNING_CERTIFICATES) 的 signingInfo 可能为空：
            // 回退到 legacy signatures（调用方在 API>=28 同时请求 GET_SIGNATURES）。
            try { signatures = packageInfo.signatures; } catch (Exception ignored) { }
        }
        if (signatures != null) {
            for (Signature sig : signatures) {
                if (sig == null) continue;
                byte[] bytes = sig.toByteArray();
                if (bytes == null || bytes.length == 0) continue;
                String hex = bytesToSha256Hex(bytes);
                if (hex != null) out.add(hex.toLowerCase(Locale.ROOT));
            }
        }
        return out;
    }

    /**
     * P2-12 T2：安装前用 PackageManager.getPackageArchiveInfo 校验 APK 的包名与本应用一致、签名证书摘要与
     * 当前已安装应用签名一致。返回 null 表示通过，否则返回错误码。
     */
    private String verifyUpdateApk(Context ctx, File file) {
        try {
            PackageManager pm = ctx.getPackageManager();
            String pkg = ctx.getPackageName();
            int flags = Build.VERSION.SDK_INT >= 28
                ? (PackageManager.GET_SIGNING_CERTIFICATES | PackageManager.GET_SIGNATURES)
                : PackageManager.GET_SIGNATURES;
            PackageInfo archive;
            try {
                archive = pm.getPackageArchiveInfo(file.getAbsolutePath(), flags);
            } catch (Exception e) {
                Log.w(TAG, "update apk verify getPackageArchiveInfo failed: " + e.getClass().getSimpleName());
                return "UPDATE_APK_UNREADABLE";
            }
            if (archive == null) return "UPDATE_APK_UNREADABLE";
            if (!pkg.equals(archive.packageName)) {
                Log.w(TAG, "update apk package mismatch expected=" + pkg + " actual=" + archive.packageName);
                return "UPDATE_APK_PACKAGE_MISMATCH";
            }
            Set<String> apkCerts = signingDigestsOf(archive);
            PackageInfo installed = pm.getPackageInfo(pkg, flags);
            Set<String> currentCerts = signingDigestsOf(installed);
            if (apkCerts.isEmpty() || currentCerts.isEmpty()) return "UPDATE_APK_VERIFY_FAILED";
            // 新 APK 的全部签名者必须都在当前安装包的签名集合中（支持同证书 debug/正式自更新与密钥轮换历史）
            if (!currentCerts.containsAll(apkCerts)) {
                Log.w(TAG, "update apk signature mismatch apkSigners=" + apkCerts.size() + " currentSigners=" + currentCerts.size());
                return "UPDATE_APK_SIGNATURE_MISMATCH";
            }
            return null;
        } catch (Exception e) {
            Log.w(TAG, "update apk verify failed: " + e.getClass().getSimpleName() + ": " + e.getMessage());
            return "UPDATE_APK_VERIFY_FAILED";
        }
    }

    private static Intent buildInstallerIntent(Context ctx, Uri apkUri) {
        Intent base = new Intent(Intent.ACTION_VIEW);
        base.setDataAndType(apkUri, "application/vnd.android.package-archive");
        base.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        PackageManager pm = ctx.getPackageManager();
        for (String pkg : new String[] { "com.android.packageinstaller", "com.google.android.packageinstaller" }) {
            try {
                Intent explicit = new Intent(base);
                explicit.setPackage(pkg);
                if (pm.resolveActivity(explicit, PackageManager.MATCH_DEFAULT_ONLY) != null) return explicit;
            } catch (Exception ignored) {
            }
        }
        return base;
    }

    /** 主线程执行：安装前校验包名+签名 → 检查 canRequestPackageInstalls → 未授权打开设置页；已授权用 FileProvider + ACTION_VIEW 调起系统安装器。 */
    private JSObject launchInstallerOnMain(Context ctx, File file, String channel, String actualSha, String expectedSha, boolean cacheHit) {
        JSObject res = new JSObject();
        // P2-12 T2：包名/签名预检失败时拒绝调起安装器，并删除被拒 APK。
        String verifyFailure = verifyUpdateApk(ctx, file);
        if (verifyFailure != null) {
            String msg;
            if ("UPDATE_APK_PACKAGE_MISMATCH".equals(verifyFailure)) msg = "更新包包名与当前应用不一致，已拒绝安装";
            else if ("UPDATE_APK_SIGNATURE_MISMATCH".equals(verifyFailure)) msg = "更新包签名证书与当前应用不一致，已拒绝安装";
            else if ("UPDATE_APK_UNREADABLE".equals(verifyFailure)) msg = "无法读取更新包（APK 损坏或不可读），已拒绝安装";
            else msg = "更新包校验失败，已拒绝安装";
            try { if (file.exists()) file.delete(); } catch (Exception ignored) { }
            if (lastDownloadedUpdateFile != null && lastDownloadedUpdateFile.getAbsolutePath().equals(file.getAbsolutePath())) {
                lastDownloadedUpdateFile = null;
                lastDownloadedUpdateSha = null;
                lastDownloadedUpdateExpectedSha = null;
            }
            long now = System.currentTimeMillis();
            synchronized (updateStatus) {
                updateStatus.state = "error";
                updateStatus.phase = "install_verify_failed";
                updateStatus.error = verifyFailure;
                updateStatus.errorCode = verifyFailure;
                updateStatus.installing = false;
                updateStatus.finishedAt = now;
                updateStatus.updatedAt = now;
            }
            Log.w(TAG, "update " + verifyFailure + " fileName=" + file.getName() + " deleted=" + !file.exists());
            JSObject err = updateError(verifyFailure, msg);
            err.put("fileName", file.getName());
            err.put("deleted", true);
            return err;
        }
        boolean canInstall = canRequestPackageInstalls(ctx);
        if (!canInstall) {
            boolean launched = false;
            String action = Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES;
            try {
                Intent si = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.getPackageName()));
                si.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(si);
                launched = true;
            } catch (Exception e) {
                Log.w(TAG, "launch ACTION_MANAGE_UNKNOWN_APP_SOURCES failed: " + e.getClass().getSimpleName() + ": " + e.getMessage());
                try {
                    action = Settings.ACTION_APPLICATION_DETAILS_SETTINGS;
                    Intent fb = new Intent(action, Uri.parse("package:" + ctx.getPackageName()));
                    fb.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(fb);
                    launched = true;
                } catch (Exception e2) {
                    Log.w(TAG, "launch APPLICATION_DETAILS_SETTINGS failed: " + e2.getClass().getSimpleName() + ": " + e2.getMessage());
                }
            }
            long now = System.currentTimeMillis();
            synchronized (updateStatus) {
                updateStatus.state = "ready";
                updateStatus.phase = "needs_install_permission";
                updateStatus.installing = false;
                updateStatus.needsInstallPermission = true;
                updateStatus.updatedAt = now;
            }
            Log.i(TAG, "update needs install permission; settingsLaunched=" + launched + " action=" + action + " file=" + file.getAbsolutePath());
            res.put("needsInstallPermission", true);
            res.put("channel", channel);
            res.put("filePath", file.getAbsolutePath());
            res.put("fileName", file.getName());
            res.put("size", file.length());
            res.put("installPermissionGranted", false);
            res.put("settingsLaunched", launched);
            res.put("settingsAction", action);
            res.put("message", "尚未授予「安装未知应用」权限：已打开系统设置页，授权后请重新调用 installDownloadedUpdate 或 downloadAndInstallUpdate");
            return res;
        }
        try {
            String authority = ctx.getPackageName() + ".fileprovider";
            Uri apkUri = FileProvider.getUriForFile(ctx, authority, file);
            Intent intent = buildInstallerIntent(ctx, apkUri);
            try {
                intent.setClipData(ClipData.newRawUri("pagekin-update-apk", apkUri));
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {
            }
            String installerPkg = null;
            try {
                android.content.pm.ResolveInfo ri = ctx.getPackageManager().resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY);
                if (ri != null && ri.activityInfo != null) installerPkg = ri.activityInfo.packageName;
            } catch (Exception ignored) {
            }
            ctx.startActivity(intent);
            long now = System.currentTimeMillis();
            synchronized (updateStatus) {
                updateStatus.state = "installing";
                updateStatus.phase = "installer_started";
                updateStatus.installing = true;
                updateStatus.needsInstallPermission = false;
                updateStatus.updatedAt = now;
            }
            Log.i(TAG, "update installer started uri=" + apkUri + " file=" + file.getAbsolutePath() + " size=" + file.length() + " installerPkg=" + installerPkg);
            res.put("installing", true);
            res.put("channel", channel);
            res.put("filePath", file.getAbsolutePath());
            res.put("fileName", file.getName());
            res.put("size", file.length());
            res.put("uri", apkUri.toString());
            putNullable(res, "installerPackage", installerPkg);
            res.put("installPermissionGranted", true);
            res.put("needsInstallPermission", false);
            return res;
        } catch (Exception e) {
            String code = (e instanceof ActivityNotFoundException) ? "NO_INSTALLER_ACTIVITY" : "INSTALL_INTENT_FAILED";
            String msg = "调起系统安装器失败: " + e.getClass().getSimpleName() + ": " + e.getMessage();
            Log.w(TAG, "update " + msg);
            long now = System.currentTimeMillis();
            synchronized (updateStatus) {
                updateStatus.state = "error";
                updateStatus.phase = "install_failed";
                updateStatus.error = msg;
                updateStatus.errorCode = code;
                updateStatus.installing = false;
                updateStatus.finishedAt = now;
                updateStatus.updatedAt = now;
            }
            JSObject err = updateError(code, msg);
            err.put("filePath", file.getAbsolutePath());
            return err;
        }
    }

    // ------------------------------------------------------------------
    // 7. P2-11 真实 SAF：pickFiles / pickDirectory / saveFile / writeTreeFile / createTreeDirectory /
    //    writeUriFile / getSafState
    //    - 同一时间只允许一个系统选择器请求（safPickerBusy）；用户取消统一返回 {canceled:true}
    //    - pickFiles：ACTION_OPEN_DOCUMENT（可多选/按 MIME 过滤）→ 流式复制到应用私有暂存目录
    //      files/saf-inbox/<session>/<原文件名>，并尽量 takePersistableUriPermission（读）
    //    - pickDirectory：ACTION_OPEN_DOCUMENT_TREE → takePersistableUriPermission（读/写）→ 稳定暂存目录
    //      files/saf-trees/<sha256(treeUri) 前 10 位>/<目录显示名>/，有界复制树内容供上游只读路径使用
    //      （maxCopyFiles / maxCopyBytes / maxCopyDepth；超限标记 truncated）
    //    - saveFile：ACTION_CREATE_DOCUMENT；defer=true 只创建目标文档 URI 返回 {uri,name,...}，
    //      否则立即把 content/base64/sourcePath 写入所选 URI（供导出/项目存档）
    //    - writeTreeFile / createTreeDirectory：导出目录回写——宿主把文件写进暂存目录后，由这里按相对路径
    //      在持久化 treeUri 下逐级建目录、查已有文档、写入/覆盖（openOutputStream "wt"）
    //    - 每次系统选择器回调立刻释放 safPickerBusy；文件复制/回写在单线程守护执行器 PagekinSaf 上流式完成
    //    - 不静态持有 Activity：只用 getContext().getApplicationContext() 与 Capacitor 的 PluginCall
    // ------------------------------------------------------------------

    private static final String SAF_PREFS = "pagekin_saf_prefs";
    private static final String SAF_PREF_GRANTS = "persisted_uris_v1";
    private static final String SAF_PREF_TREES = "tree_staging_v1";
    private static final int SAF_COPY_BUFFER_BYTES = 64 * 1024;
    private static final long SAF_DEFAULT_MAX_FILE_BYTES = 512L * 1024 * 1024;
    private static final long SAF_MAX_SOURCE_COPY_BYTES = 512L * 1024 * 1024;
    private static final int SAF_MAX_RELATIVE_SEGMENTS = 12;
    private final AtomicBoolean safPickerBusy = new AtomicBoolean(false);
    private ExecutorService safExecutor;

    private ExecutorService ensureSafExecutor() {
        synchronized (safPickerBusy) {
            if (safExecutor == null || safExecutor.isShutdown()) {
                safExecutor = Executors.newSingleThreadExecutor(r -> {
                    Thread t = new Thread(r, "PagekinSaf");
                    t.setDaemon(true);
                    return t;
                });
            }
            return safExecutor;
        }
    }

    private void shutdownSafExecutor() {
        synchronized (safPickerBusy) {
            if (safExecutor != null) {
                try {
                    safExecutor.shutdownNow();
                } catch (Exception ignored) {
                }
                safExecutor = null;
            }
        }
    }

    private SharedPreferences safPrefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(SAF_PREFS, Context.MODE_PRIVATE);
    }

    private static String sha256Hex(String value) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(value.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(value.hashCode());
        }
    }

    private void recordPersistedGrant(Context ctx, Uri uri, int flags, String kind) {
        try {
            SharedPreferences prefs = safPrefs(ctx);
            JSONArray arr;
            try {
                arr = new JSONArray(prefs.getString(SAF_PREF_GRANTS, "[]"));
            } catch (Exception e) {
                arr = new JSONArray();
            }
            JSONArray next = new JSONArray();
            String uriText = uri.toString();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null) continue;
                if (uriText.equals(item.optString("uri", ""))) continue;
                next.put(item);
            }
            JSONObject entry = new JSONObject();
            entry.put("uri", uriText);
            entry.put("flags", flags);
            entry.put("kind", kind == null ? "unknown" : kind);
            entry.put("at", System.currentTimeMillis());
            next.put(entry);
            while (next.length() > 100) next.remove(0);
            prefs.edit().putString(SAF_PREF_GRANTS, next.toString()).apply();
        } catch (Exception e) {
            Log.w(TAG, "recordPersistedGrant failed: " + e.getMessage());
        }
    }

    private void recordTreeStaging(Context ctx, String treeUri, String stagingPath, String displayName) {
        try {
            SharedPreferences prefs = safPrefs(ctx);
            JSONObject map;
            try {
                map = new JSONObject(prefs.getString(SAF_PREF_TREES, "{}"));
            } catch (Exception e) {
                map = new JSONObject();
            }
            JSONObject entry = new JSONObject();
            entry.put("stagingPath", stagingPath);
            entry.put("displayName", displayName);
            entry.put("at", System.currentTimeMillis());
            map.put(treeUri, entry);
            SharedPreferences.Editor ed = prefs.edit().putString(SAF_PREF_TREES, map.toString());
            // 清理最旧的映射，最多保留 50 条
            if (map.length() > 50) {
                String oldestKey = null;
                long oldestAt = Long.MAX_VALUE;
                java.util.Iterator<String> it = map.keys();
                while (it.hasNext()) {
                    String k = it.next();
                    JSONObject v = map.optJSONObject(k);
                    long at = v == null ? 0 : v.optLong("at", 0);
                    if (at < oldestAt) { oldestAt = at; oldestKey = k; }
                }
                if (oldestKey != null && !oldestKey.equals(treeUri)) map.remove(oldestKey);
                ed.putString(SAF_PREF_TREES, map.toString());
            }
            ed.apply();
        } catch (Exception e) {
            Log.w(TAG, "recordTreeStaging failed: " + e.getMessage());
        }
    }

    private int takePersistableSafe(ContentResolver cr, Context ctx, Uri uri, int flags, String kind) {
        int takeFlags = flags & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        if (takeFlags == 0) takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION;
        try {
            cr.takePersistableUriPermission(uri, takeFlags);
            recordPersistedGrant(ctx, uri, takeFlags, kind);
            return takeFlags;
        } catch (SecurityException e) {
            Log.w(TAG, "takePersistableUriPermission failed (" + kind + ", flags=" + takeFlags + "): " + e.getMessage());
        } catch (Exception e) {
            Log.w(TAG, "takePersistableUriPermission error (" + kind + "): " + e.getMessage());
        }
        if ((takeFlags & Intent.FLAG_GRANT_WRITE_URI_PERMISSION) != 0) {
            // L-05: saveFile (ACTION_CREATE_DOCUMENT) documents need write-only fallback first; trees keep read-only.
            if ("document".equals(kind)) {
                int writeOnly = takeFlags & ~Intent.FLAG_GRANT_READ_URI_PERMISSION;
                if (writeOnly != 0) {
                    try {
                        cr.takePersistableUriPermission(uri, writeOnly);
                        recordPersistedGrant(ctx, uri, writeOnly, kind);
                        return writeOnly;
                    } catch (Exception e) {
                        Log.w(TAG, "takePersistableUriPermission write-only fallback failed (" + kind + "): " + e.getMessage());
                    }
                }
            }
            int readOnly = takeFlags & ~Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
            try {
                cr.takePersistableUriPermission(uri, readOnly);
                recordPersistedGrant(ctx, uri, readOnly, kind);
                return readOnly;
            } catch (Exception e) {
                Log.w(TAG, "takePersistableUriPermission read-only fallback failed (" + kind + "): " + e.getMessage());
            }
        }
        return 0;
    }

    private boolean hasPersistedPermission(ContentResolver cr, Uri uri, boolean requireWrite) {
        try {
            for (UriPermission p : cr.getPersistedUriPermissions()) {
                if (p.getUri().equals(uri)) {
                    if (!requireWrite || p.isWritePermission()) return true;
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private static String safErrorCode(Throwable e, String fallback) {
        if (e == null) return fallback;
        String msg = e.getMessage();
        if (msg != null) {
            if (msg.contains("SAF_FILE_TOO_LARGE")) return "SAF_FILE_TOO_LARGE";
            if (msg.contains("SAF_TREE_PATH_CONFLICT")) return "SAF_TREE_PATH_CONFLICT";
            if (msg.contains("SAF_RELATIVE_PATH_INVALID")) return "SAF_RELATIVE_PATH_INVALID";
            if (msg.contains("SAF_SOURCE_MISSING")) return "SAF_SOURCE_MISSING";
            // P2-12 T4/M-03：sourcePath 越出白名单根或符号链接 -> 明确拒绝码
            if (msg.contains("SAF_SOURCE_DENIED")) return "SAF_SOURCE_DENIED";
        }
        if (e instanceof SecurityException) return "SAF_PERMISSION_DENIED";
        if (e instanceof java.io.FileNotFoundException) return "SAF_FILE_NOT_FOUND";
        return fallback;
    }

    /** 清理文件名：去掉路径分隔符与控制字符；非法/空返回 fallback（可为 null 表示跳过该条目）。 */
    private static String sanitizeFileName(String raw, String fallback) {
        if (raw == null) return fallback;
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c < 0x20 || c == 0x7f || "/\\:*?\"<>|".indexOf(c) >= 0) sb.append('_');
            else sb.append(c);
        }
        String s = sb.toString().trim();
        while (s.startsWith(".")) s = s.substring(1).trim();
        while (s.endsWith(".") || s.endsWith(" ")) s = s.substring(0, s.length() - 1).trim();
        if (s.isEmpty()) return fallback;
        if (s.length() > 120) {
            int dot = s.lastIndexOf('.');
            if (dot > 0 && dot < s.length() - 1 && s.length() - dot <= 16) {
                int extLen = s.length() - dot;
                s = s.substring(0, Math.max(1, 120 - extLen)) + s.substring(dot);
            } else {
                s = s.substring(0, 120);
            }
        }
        return s;
    }

    /** 校验相对路径并拆段：仅允许 / 分隔、无 . / .. / 空段 / 反斜杠 / 控制字符，最多 12 段。 */
    private static String[] parseSafRelativePath(String relativePath) throws IOException {
        if (relativePath == null) throw new IOException("SAF_RELATIVE_PATH_INVALID: empty");
        String trimmed = relativePath.trim();
        if (trimmed.isEmpty() || trimmed.startsWith("/") || trimmed.indexOf('\\') >= 0) {
            throw new IOException("SAF_RELATIVE_PATH_INVALID: " + relativePath);
        }
        String[] parts = trimmed.split("/");
        if (parts.length == 0 || parts.length > SAF_MAX_RELATIVE_SEGMENTS) {
            throw new IOException("SAF_RELATIVE_PATH_INVALID: segments");
        }
        for (String part : parts) {
            if (part.isEmpty() || ".".equals(part) || "..".equals(part) || part.length() > 120) {
                throw new IOException("SAF_RELATIVE_PATH_INVALID: " + relativePath);
            }
            for (int i = 0; i < part.length(); i++) {
                char c = part.charAt(i);
                if (c < 0x20 || c == 0x7f || c == '\\') {
                    throw new IOException("SAF_RELATIVE_PATH_INVALID: " + relativePath);
                }
            }
        }
        return parts;
    }

    private static File uniqueSafFile(File dir, String name) {
        File candidate = new File(dir, name);
        if (!candidate.exists()) return candidate;
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 2; i < 1000; i++) {
            candidate = new File(dir, stem + "-" + i + ext);
            if (!candidate.exists()) return candidate;
        }
        return new File(dir, stem + "-" + System.currentTimeMillis() + ext);
    }

    private static String safMimeFromName(String name) {
        String lower = name == null ? "" : name.toLowerCase(Locale.ROOT);
        int dot = lower.lastIndexOf('.');
        String ext = dot >= 0 ? lower.substring(dot + 1) : "";
        if ("md".equals(ext) || "markdown".equals(ext)) return "text/markdown";
        if ("txt".equals(ext) || "text".equals(ext)) return "text/plain";
        if ("epub".equals(ext)) return "application/epub+zip";
        if ("json".equals(ext)) return "application/json";
        if ("png".equals(ext)) return "image/png";
        if ("jpg".equals(ext) || "jpeg".equals(ext)) return "image/jpeg";
        if ("webp".equals(ext)) return "image/webp";
        try {
            String mapped = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (mapped != null && !mapped.isEmpty()) return mapped;
        } catch (Exception ignored) {
        }
        return "application/octet-stream";
    }

    private static long copySafStream(InputStream in, OutputStream out, long maxBytes) throws IOException {
        byte[] buf = new byte[SAF_COPY_BUFFER_BYTES];
        long total = 0;
        int n;
        while ((n = in.read(buf)) != -1) {
            total += n;
            if (maxBytes > 0 && total > maxBytes) throw new IOException("SAF_FILE_TOO_LARGE: " + total + " > " + maxBytes);
            out.write(buf, 0, n);
        }
        out.flush();
        return total;
    }

    private static void cleanupSafDir(File dir) {
        if (dir == null || !dir.exists()) return;
        File[] kids = dir.listFiles();
        if (kids != null) {
            for (File k : kids) {
                if (k.isDirectory()) cleanupSafDir(k);
                else k.delete();
            }
        }
        dir.delete();
    }

    /**
     * P2-12 T4/L-04：SAF 暂存清理（插件启动时调用）。
     * - files/saf-inbox/<session> 与 files/saf-saves/<dir>：删除 24 小时前的目录（保留当前会话所需暂存）。
     * - files/saf-trees/<hash>/<name>：可能承载用户已创建/恢复的项目（recent-projects 仍引用），不整目录删除；
     *   仅清理 24 小时前的孤儿 *.part-* 临时文件。
     */
    private static void cleanupOldSafStaging(Context ctx) {
        if (ctx == null) return;
        long cutoff = System.currentTimeMillis() - 24L * 60 * 60 * 1000;
        try {
            File inboxRoot = new File(ctx.getFilesDir(), "saf-inbox");
            File[] sessions = inboxRoot.listFiles();
            if (sessions != null) {
                for (File s : sessions) {
                    if (s.isDirectory() && s.lastModified() < cutoff) cleanupSafDir(s);
                }
            }
            File savesRoot = new File(ctx.getFilesDir(), "saf-saves");
            File[] saves = savesRoot.listFiles();
            if (saves != null) {
                for (File s : saves) {
                    if (s.lastModified() < cutoff) {
                        if (s.isDirectory()) cleanupSafDir(s); else s.delete();
                    }
                }
            }
            cleanupSafOrphanParts(new File(ctx.getFilesDir(), "saf-trees"), cutoff, 0);
        } catch (Exception e) {
            Log.w(TAG, "cleanupOldSafStaging failed: " + e.getMessage());
        }
    }

    private static void cleanupSafOrphanParts(File dir, long cutoff, int depth) {
        if (dir == null || !dir.isDirectory() || depth > 8) return;
        File[] kids = dir.listFiles();
        if (kids == null) return;
        for (File k : kids) {
            if (k.isDirectory()) cleanupSafOrphanParts(k, cutoff, depth + 1);
            else if (k.getName().contains(".part-") && k.lastModified() < cutoff) k.delete();
        }
    }

    private static void resolveSafCanceled(PluginCall call, String action) {
        JSObject res = new JSObject();
        res.put("canceled", true);
        res.put("action", action);
        call.resolve(res);
    }

    // ---- 7.1 pickFiles ----

    @PluginMethod
    public void pickFiles(PluginCall call) {
        if (!safPickerBusy.compareAndSet(false, true)) {
            call.reject("已有系统文件选择器请求进行中", "SAF_PICKER_BUSY");
            return;
        }
        try {
            JSArray mimeArray = call.getArray("mimeTypes");
            List<String> mimes = new ArrayList<>();
            if (mimeArray != null) {
                for (int i = 0; i < mimeArray.length(); i++) {
                    String m = mimeArray.optString(i, "").trim();
                    if (!m.isEmpty()) mimes.add(m);
                }
            }
            if (mimes.isEmpty()) mimes.add("*/*");
            boolean multiple = Boolean.TRUE.equals(call.getBoolean("multiple", false));
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            if (mimes.size() == 1) {
                intent.setType(mimes.get(0));
            } else {
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes.toArray(new String[0]));
            }
            if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, intent, "pickFilesResult");
        } catch (Exception e) {
            safPickerBusy.set(false);
            call.reject("拉起系统文件选择器失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "SAF_OPEN_DOCUMENT_FAILED", e);
        }
    }

    @ActivityCallback
    private void pickFilesResult(PluginCall call, ActivityResult result) {
        safPickerBusy.set(false);
        if (call == null) {
            Log.w(TAG, "pickFilesResult: PluginCall is null (activity recreated?)");
            return;
        }
        try {
            if (result == null || result.getResultCode() == Activity.RESULT_CANCELED) {
                resolveSafCanceled(call, "pickFiles");
                return;
            }
            if (result.getResultCode() != Activity.RESULT_OK) {
                call.reject("系统文件选择器返回异常结果码: " + result.getResultCode(), "SAF_PICK_FAILED");
                return;
            }
            Intent data = result.getData();
            if (data == null) {
                resolveSafCanceled(call, "pickFiles");
                return;
            }
            final List<Uri> uris = new ArrayList<>();
            ClipData clip = data.getClipData();
            if (clip != null && clip.getItemCount() > 0) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            }
            if (uris.isEmpty()) {
                Uri single = data.getData();
                if (single != null) uris.add(single);
            }
            if (uris.isEmpty()) {
                resolveSafCanceled(call, "pickFiles");
                return;
            }
            long maxBytesRaw = call.getLong("maxBytes", SAF_DEFAULT_MAX_FILE_BYTES);
            final long maxBytes = maxBytesRaw <= 0
                ? SAF_DEFAULT_MAX_FILE_BYTES
                : Math.min(maxBytesRaw, SAF_DEFAULT_MAX_FILE_BYTES);
            final Context appCtx = getContext().getApplicationContext();
            final ExecutorService executor = ensureSafExecutor();
            executor.execute(() -> {
                File dir = null;
                try {
                    ContentResolver cr = appCtx.getContentResolver();
                    String session = Long.toString(System.currentTimeMillis(), 36) + "-" + Integer.toHexString((int) (Math.random() * 0xffffff));
                    dir = new File(new File(appCtx.getFilesDir(), "saf-inbox"), session);
                    if (!dir.mkdirs() && !dir.isDirectory()) throw new IOException("无法创建暂存目录: " + dir.getAbsolutePath());
                    JSONArray files = new JSONArray();
                    long total = 0;
                    int idx = 0;
                    for (Uri uri : uris) {
                        idx++;
                        String rawName = queryDisplayName(cr, uri);
                        String safeName = sanitizeFileName(rawName, "file-" + idx);
                        File target = uniqueSafFile(dir, safeName);
                        long size;
                        try (InputStream in = cr.openInputStream(uri)) {
                            if (in == null) throw new IOException("无法打开输入流: " + uri);
                            try (OutputStream out = new FileOutputStream(target)) {
                                size = copySafStream(in, out, maxBytes);
                            }
                        }
                        try {
                            takePersistableSafe(cr, appCtx, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION, "file");
                        } catch (Exception ignored) {
                        }
                        String mime = null;
                        try { mime = cr.getType(uri); } catch (Exception ignored) { }
                        JSONObject f = new JSONObject();
                        f.put("path", target.getCanonicalPath());
                        f.put("name", target.getName());
                        f.put("size", size);
                        f.put("mime", mime == null ? JSONObject.NULL : mime);
                        f.put("uri", uri.toString());
                        files.put(f);
                        total += size;
                    }
                    JSObject res = new JSObject();
                    res.put("canceled", false);
                    res.put("files", files);
                    res.put("session", session);
                    res.put("totalBytes", total);
                    Log.i(TAG, "pickFiles ok count=" + files.length() + " totalBytes=" + total + " dir=" + dir.getAbsolutePath());
                    call.resolve(res);
                } catch (Exception e) {
                    if (dir != null) cleanupSafDir(dir);
                    Log.w(TAG, "pickFiles copy failed: " + e.getClass().getSimpleName() + ": " + e.getMessage());
                    call.reject("复制所选文件失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), safErrorCode(e, "SAF_COPY_FAILED"), e);
                }
            });
        } catch (Exception e) {
            call.reject("处理文件选择结果失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "SAF_PICK_FAILED", e);
        }
    }

    // ---- 7.2 pickDirectory ----

    private static final class TreeCopyStats {
        int files = 0;
        long bytes = 0;
        boolean truncated = false;
    }

    private static final class TreeChild {
        String docId;
        String name;
        String mime;
    }

    @PluginMethod
    public void pickDirectory(PluginCall call) {
        if (!safPickerBusy.compareAndSet(false, true)) {
            call.reject("已有系统文件选择器请求进行中", "SAF_PICKER_BUSY");
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
            startActivityForResult(call, intent, "pickDirectoryResult");
        } catch (Exception e) {
            safPickerBusy.set(false);
            call.reject("拉起系统目录选择器失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "SAF_OPEN_DOCUMENT_TREE_FAILED", e);
        }
    }

    @ActivityCallback
    private void pickDirectoryResult(PluginCall call, ActivityResult result) {
        safPickerBusy.set(false);
        if (call == null) {
            Log.w(TAG, "pickDirectoryResult: PluginCall is null (activity recreated?)");
            return;
        }
        try {
            if (result == null || result.getResultCode() == Activity.RESULT_CANCELED) {
                resolveSafCanceled(call, "pickDirectory");
                return;
            }
            if (result.getResultCode() != Activity.RESULT_OK) {
                call.reject("系统目录选择器返回异常结果码: " + result.getResultCode(), "SAF_PICK_DIRECTORY_FAILED");
                return;
            }
            Intent data = result.getData();
            Uri treeUri = data != null ? data.getData() : null;
            if (treeUri == null) {
                call.reject("系统未返回目录树 URI", "SAF_NO_URI");
                return;
            }
            final String treeUriText = treeUri.toString();
            final Context appCtx = getContext().getApplicationContext();
            final boolean copyContents = !Boolean.FALSE.equals(call.getBoolean("copyContents", true));
            long maxFilesRaw = call.getLong("maxCopyFiles", 300L);
            long maxBytesRaw = call.getLong("maxCopyBytes", 64L * 1024 * 1024);
            int maxDepthRaw = call.getInt("maxCopyDepth", 4);
            final int maxFiles = (int) Math.max(0, Math.min(5000, maxFilesRaw));
            final long maxBytes = maxBytesRaw <= 0
                ? 64L * 1024 * 1024
                : Math.min(512L * 1024 * 1024, maxBytesRaw);
            final int maxDepth = Math.max(0, Math.min(8, maxDepthRaw));
            final ExecutorService executor = ensureSafExecutor();
            executor.execute(() -> {
                try {
                    ContentResolver cr = appCtx.getContentResolver();
                    int persistedFlags = takePersistableSafe(cr, appCtx, treeUri,
                            Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION, "tree");
                    String treeDocId = DocumentsContract.getTreeDocumentId(treeUri);
                    Uri rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId);
                    String displayName;
                    try {
                        displayName = queryDisplayName(cr, rootDocUri);
                    } catch (Exception e) {
                        displayName = null;
                    }
                    displayName = sanitizeFileName(displayName, "tree");
                    if (displayName == null || displayName.isEmpty()) displayName = "tree";
                    String hash = sha256Hex(treeUriText);
                    if (hash.length() > 10) hash = hash.substring(0, 10);
                    File staging = new File(new File(new File(appCtx.getFilesDir(), "saf-trees"), hash), displayName);
                    if (!staging.mkdirs() && !staging.isDirectory()) throw new IOException("无法创建目录暂存目录: " + staging.getAbsolutePath());
                    TreeCopyStats stats = new TreeCopyStats();
                    if (copyContents) {
                        try {
                            copySafTreeDir(cr, treeUri, treeDocId, staging, 0, maxDepth, maxFiles, maxBytes, stats);
                        } catch (Exception e) {
                            Log.w(TAG, "pickDirectory tree copy partial: " + e.getMessage());
                            stats.truncated = true;
                        }
                    }
                    String stagingPath = staging.getCanonicalPath();
                    recordTreeStaging(appCtx, treeUriText, stagingPath, displayName);
                    boolean writePersisted = hasPersistedPermission(cr, treeUri, true);
                    JSObject res = new JSObject();
                    res.put("canceled", false);
                    res.put("directoryPath", stagingPath);
                    res.put("path", stagingPath);
                    res.put("treeUri", treeUriText);
                    res.put("documentId", treeDocId);
                    res.put("displayName", displayName);
                    res.put("persisted", persistedFlags != 0);
                    res.put("writePersisted", writePersisted);
                    res.put("copiedFiles", stats.files);
                    res.put("copiedBytes", stats.bytes);
                    res.put("truncated", stats.truncated);
                    Log.i(TAG, "pickDirectory ok tree=" + treeUriText + " staging=" + stagingPath + " persisted=" + (persistedFlags != 0) + "/" + writePersisted + " copiedFiles=" + stats.files + " bytes=" + stats.bytes + " truncated=" + stats.truncated);
                    call.resolve(res);
                } catch (Exception e) {
                    Log.w(TAG, "pickDirectory failed: " + e.getClass().getSimpleName() + ": " + e.getMessage());
                    call.reject("处理目录选择结果失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), safErrorCode(e, "SAF_PICK_DIRECTORY_FAILED"), e);
                }
            });
        } catch (Exception e) {
            call.reject("处理目录选择结果失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "SAF_PICK_DIRECTORY_FAILED", e);
        }
    }

    private List<TreeChild> listSafTreeChildren(ContentResolver cr, Uri treeUri, String parentDocId) {
        List<TreeChild> out = new ArrayList<>();
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] projection = new String[] {
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE
        };
        try (Cursor c = cr.query(childrenUri, projection, null, null, null)) {
            if (c == null) return out;
            while (c.moveToNext()) {
                TreeChild child = new TreeChild();
                child.docId = c.isNull(0) ? null : c.getString(0);
                child.name = c.isNull(1) ? null : c.getString(1);
                child.mime = c.isNull(2) ? null : c.getString(2);
                if (child.docId != null) out.add(child);
            }
        } catch (Exception e) {
            Log.w(TAG, "listSafTreeChildren failed: " + e.getMessage());
        }
        return out;
    }

    private void copySafTreeDir(ContentResolver cr, Uri treeUri, String parentDocId, File destDir, int depth,
                                int maxDepth, int maxFiles, long maxBytes, TreeCopyStats stats) {
        if (stats.truncated) return;
        if (depth > maxDepth) {
            stats.truncated = true;
            return;
        }
        List<TreeChild> children = listSafTreeChildren(cr, treeUri, parentDocId);
        for (TreeChild child : children) {
            if (stats.truncated) return;
            String safeName = sanitizeFileName(child.name, null);
            if (safeName == null) continue;
            boolean isDir = DocumentsContract.Document.MIME_TYPE_DIR.equals(child.mime);
            File target = new File(destDir, safeName);
            if (isDir) {
                if (depth + 1 > maxDepth) {
                    stats.truncated = true;
                    continue;
                }
                if (!target.exists() && !target.mkdirs()) continue;
                copySafTreeDir(cr, treeUri, child.docId, target, depth + 1, maxDepth, maxFiles, maxBytes, stats);
            } else {
                if (stats.files >= maxFiles) {
                    stats.truncated = true;
                    return;
                }
                if (maxBytes > 0 && stats.bytes >= maxBytes) {
                    stats.truncated = true;
                    return;
                }
                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, child.docId);
                File temp = new File(destDir, safeName + ".part-" + System.nanoTime());
                try (InputStream in = cr.openInputStream(docUri)) {
                    if (in == null) continue;
                    long remaining = maxBytes > 0 ? Math.max(0, maxBytes - stats.bytes) : 0;
                    try (OutputStream out = new FileOutputStream(temp)) {
                        long written = copySafStream(in, out, remaining > 0 ? remaining : SAF_DEFAULT_MAX_FILE_BYTES);
                        if (target.exists()) target.delete();
                        if (!temp.renameTo(target)) {
                            // 流式回退拷贝（避免 Files.readAllBytes 大内存）
                            try (InputStream tin = new FileInputStream(temp); OutputStream direct = new FileOutputStream(target)) {
                                copySafStream(tin, direct, SAF_DEFAULT_MAX_FILE_BYTES);
                            }
                            temp.delete();
                        }
                        stats.files++;
                        stats.bytes += written;
                    }
                } catch (IOException e) {
                    temp.delete();
                    if (e.getMessage() != null && e.getMessage().startsWith("SAF_FILE_TOO_LARGE")) {
                        stats.truncated = true;
                        return;
                    }
                    Log.w(TAG, "copySafTreeDir skip " + child.name + ": " + e.getMessage());
                } catch (Exception e) {
                    temp.delete();
                    Log.w(TAG, "copySafTreeDir skip " + child.name + ": " + e.getMessage());
                }
            }
        }
    }

    // ---- 7.3 saveFile / writeUriFile ----

    @PluginMethod
    public void saveFile(PluginCall call) {
        if (!safPickerBusy.compareAndSet(false, true)) {
            call.reject("已有系统文件选择器请求进行中", "SAF_PICKER_BUSY");
            return;
        }
        try {
            String suggested = sanitizeFileName(call.getString("suggestedName", "pagekin-export.bin"), "pagekin-export.bin");
            String mime = call.getString("mimeType", "");
            if (mime == null || mime.trim().isEmpty()) mime = safMimeFromName(suggested);
            boolean defer = Boolean.TRUE.equals(call.getBoolean("defer", false));
            String content = call.getString("content", null);
            String base64 = call.getString("base64", null);
            String sourcePath = call.getString("sourcePath", null);
            if (!defer && content == null && base64 == null && sourcePath == null) {
                safPickerBusy.set(false);
                call.reject("saveFile 需要 content / base64 / sourcePath 之一（或 defer=true）", "SAF_SAVE_SOURCE_MISSING");
                return;
            }
            call.getData().put("_safDefer", defer);
            call.getData().put("_safMime", mime);
            call.getData().put("_safSuggested", suggested);
            if (content != null) call.getData().put("_safContent", content);
            if (base64 != null) call.getData().put("_safBase64", base64);
            if (sourcePath != null) call.getData().put("_safSourcePath", sourcePath);
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(mime);
            intent.putExtra(Intent.EXTRA_TITLE, suggested);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(call, intent, "saveFileResult");
        } catch (Exception e) {
            safPickerBusy.set(false);
            call.reject("拉起系统保存对话框失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "SAF_CREATE_DOCUMENT_FAILED", e);
        }
    }

    @ActivityCallback
    private void saveFileResult(PluginCall call, ActivityResult result) {
        safPickerBusy.set(false);
        if (call == null) {
            Log.w(TAG, "saveFileResult: PluginCall is null (activity recreated?)");
            return;
        }
        try {
            if (result == null || result.getResultCode() == Activity.RESULT_CANCELED) {
                resolveSafCanceled(call, "saveFile");
                return;
            }
            if (result.getResultCode() != Activity.RESULT_OK) {
                call.reject("系统保存对话框返回异常结果码: " + result.getResultCode(), "SAF_SAVE_FILE_FAILED");
                return;
            }
            Intent data = result.getData();
            Uri uri = data != null ? data.getData() : null;
            if (uri == null) {
                call.reject("系统未返回目标 URI", "SAF_NO_URI");
                return;
            }
            JSObject dataObj = call.getData();
            final boolean defer = dataObj.optBoolean("_safDefer", false);
            final String mime = dataObj.optString("_safMime", safMimeFromName("pagekin-export.bin"));
            final String suggested = dataObj.optString("_safSuggested", "pagekin-export.bin");
            final Context appCtx = getContext().getApplicationContext();
            final ContentResolver cr = appCtx.getContentResolver();
            final int persistedFlags = takePersistableSafe(cr, appCtx, uri,
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION, "document");
            if (defer) {
                String actualName = suggested;
                try {
                    String queried = queryDisplayName(cr, uri);
                    if (queried != null && !queried.isEmpty()) actualName = queried;
                } catch (Exception ignored) {
                }
                JSObject res = new JSObject();
                res.put("canceled", false);
                res.put("saved", false);
                res.put("deferred", true);
                res.put("uri", uri.toString());
                res.put("name", actualName);
                res.put("mime", mime);
                res.put("bytes", 0);
                res.put("persisted", persistedFlags != 0);
                Log.i(TAG, "saveFile deferred uri=" + uri + " name=" + actualName + " persisted=" + (persistedFlags != 0));
                call.resolve(res);
                return;
            }
            final byte[] contentBytes = dataObj.has("_safContent") ? dataObj.optString("_safContent", "").getBytes(StandardCharsets.UTF_8) : null;
            final String base64 = dataObj.has("_safBase64") ? dataObj.optString("_safBase64", "") : null;
            final String sourcePath = dataObj.has("_safSourcePath") ? dataObj.optString("_safSourcePath", "") : null;
            ensureSafExecutor().execute(() -> {
                try {
                    long bytes = writeSafUriInternal(appCtx, cr, uri, contentBytes, base64, sourcePath);
                    String actualName = suggested;
                    try {
                        String queried = queryDisplayName(cr, uri);
                        if (queried != null && !queried.isEmpty()) actualName = queried;
                    } catch (Exception ignored) {
                    }
                    JSObject res = new JSObject();
                    res.put("canceled", false);
                    res.put("saved", true);
                    res.put("deferred", false);
                    res.put("uri", uri.toString());
                    res.put("name", actualName);
                    res.put("requestedName", suggested);
                    res.put("mime", mime);
                    res.put("bytes", bytes);
                    res.put("persisted", persistedFlags != 0);
                    Log.i(TAG, "saveFile ok uri=" + uri + " bytes=" + bytes);
                    call.resolve(res);
                } catch (Exception e) {
                    Log.w(TAG, "saveFile write failed: " + e.getClass().getSimpleName() + ": " + e.getMessage());
                    call.reject("写入所选文件失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), safErrorCode(e, "SAF_WRITE_FAILED"), e);
                }
            });
        } catch (Exception e) {
            call.reject("处理保存结果失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "SAF_SAVE_FILE_FAILED", e);
        }
    }

    @PluginMethod
    public void writeUriFile(PluginCall call) {
        final String uriText = call.getString("uri", "");
        if (uriText == null || uriText.trim().isEmpty()) {
            call.reject("缺少 uri 参数", "INVALID_ARGUMENT");
            return;
        }
        final String content = call.getString("content", null);
        final String base64 = call.getString("base64", null);
        final String sourcePath = call.getString("sourcePath", null);
        if (content == null && base64 == null && sourcePath == null) {
            call.reject("writeUriFile 需要 content / base64 / sourcePath 之一", "SAF_SOURCE_MISSING");
            return;
        }
        final Context appCtx = getContext().getApplicationContext();
        ensureSafExecutor().execute(() -> {
            try {
                Uri uri = Uri.parse(uriText);
                ContentResolver cr = appCtx.getContentResolver();
                byte[] contentBytes = content != null ? content.getBytes(StandardCharsets.UTF_8) : null;
                long bytes = writeSafUriInternal(appCtx, cr, uri, contentBytes, base64, sourcePath);
                String name = null;
                try { name = queryDisplayName(cr, uri); } catch (Exception ignored) { }
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("uri", uriText);
                res.put("name", name == null ? JSONObject.NULL : name);
                res.put("bytes", bytes);
                Log.i(TAG, "writeUriFile ok uri=" + uriText + " bytes=" + bytes);
                call.resolve(res);
            } catch (Exception e) {
                Log.w(TAG, "writeUriFile failed: " + e.getClass().getSimpleName() + ": " + e.getMessage());
                call.reject("写入目标 URI 失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), safErrorCode(e, "SAF_WRITE_URI_FAILED"), e);
            }
        });
    }

    /**
     * P2-12 T4/M-03：sourcePath 根白名单 + canonicalPath + 非符号链接校验。
     * 仅允许应用私有 SAF 暂存区内的普通文件：files/saf-inbox、files/saf-trees、files/saf-saves、cache/updates。
     * 任何逃逸（../、非白名单目录、符号链接、目录、相对路径）一律抛 SAF_SOURCE_DENIED。
     */
    private static File resolveSafSourceFile(Context ctx, String sourcePath) throws IOException {
        if (sourcePath == null || sourcePath.trim().isEmpty()) throw new IOException("SAF_SOURCE_DENIED: empty sourcePath");
        File src = new File(sourcePath);
        if (!src.isAbsolute()) throw new IOException("SAF_SOURCE_DENIED: relative sourcePath");
        final File canonicalFile;
        final String canonical;
        try {
            canonicalFile = src.getCanonicalFile();
            canonical = canonicalFile.getPath();
        } catch (Exception e) {
            throw new IOException("SAF_SOURCE_DENIED: canonicalize failed");
        }
        if (!canonicalFile.isFile()) {
            // 不存在或不是普通文件：明确区分缺失与拒绝（不在白名单内同样拒绝，避免泄露路径存在性）
            File matched = null;
            try {
                matched = matchSafSourceRoot(ctx, canonical);
            } catch (Exception ignored) { }
            if (matched == null) throw new IOException("SAF_SOURCE_DENIED: outside allowed SAF staging roots");
            throw new IOException("SAF_SOURCE_MISSING");
        }
        File matchedRoot;
        try {
            matchedRoot = matchSafSourceRoot(ctx, canonical);
        } catch (Exception e) {
            throw new IOException("SAF_SOURCE_DENIED: roots unavailable");
        }
        if (matchedRoot == null) throw new IOException("SAF_SOURCE_DENIED: outside allowed SAF staging roots");
        // Reject any symlink component between the allowed root and the source file.
        File cursor = canonicalFile;
        while (cursor != null) {
            try {
                if (java.nio.file.Files.isSymbolicLink(cursor.toPath())) throw new IOException("SAF_SOURCE_DENIED: symlink");
            } catch (IOException e) {
                throw e;
            } catch (Exception ignored) {
            }
            if (cursor.equals(matchedRoot)) break;
            cursor = cursor.getParentFile();
        }
        return canonicalFile;
    }

    private static File matchSafSourceRoot(Context ctx, String canonical) throws Exception {
        List<File> roots = new ArrayList<>();
        File filesRoot = ctx.getFilesDir().getCanonicalFile();
        roots.add(new File(filesRoot, "saf-inbox").getCanonicalFile());
        roots.add(new File(filesRoot, "saf-trees").getCanonicalFile());
        roots.add(new File(filesRoot, "saf-saves").getCanonicalFile());
        File cacheRoot = ctx.getCacheDir().getCanonicalFile();
        roots.add(new File(cacheRoot, "updates").getCanonicalFile());
        for (File root : roots) {
            String rootPath = root.getPath();
            if (canonical.startsWith(rootPath + File.separator)) return root;
        }
        return null;
    }

    private long writeSafUriInternal(Context ctx, ContentResolver cr, Uri uri, byte[] contentBytes, String base64, String sourcePath) throws Exception {
        // 先校验 sourcePath（在任何输出流打开之前拒绝越权读取）
        File resolvedSource = null;
        if (sourcePath != null && !sourcePath.isEmpty()) {
            resolvedSource = resolveSafSourceFile(ctx, sourcePath);
        }
        OutputStream out = null;
        try {
            try {
                out = cr.openOutputStream(uri, "wt");
            } catch (Exception e) {
                out = cr.openOutputStream(uri, "w");
            }
            if (out == null) throw new IOException("无法打开输出流: " + uri);
            long bytes;
            if (resolvedSource != null) {
                try (InputStream in = new FileInputStream(resolvedSource)) {
                    bytes = copySafStream(in, out, SAF_MAX_SOURCE_COPY_BYTES);
                }
            } else if (contentBytes != null) {
                out.write(contentBytes);
                out.flush();
                bytes = contentBytes.length;
            } else if (base64 != null) {
                byte[] decoded = Base64.decode(base64, Base64.DEFAULT);
                out.write(decoded);
                out.flush();
                bytes = decoded.length;
            } else {
                bytes = 0;
            }
            return bytes;
        } finally {
            if (out != null) {
                try { out.close(); } catch (Exception ignored) { }
            }
        }
    }

    // ---- 7.4 tree mirroring: writeTreeFile / createTreeDirectory ----

    private static TreeChild findSafTreeChild(ContentResolver cr, Uri treeUri, String parentDocId, String name) {
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] projection = new String[] {
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE
        };
        try (Cursor c = cr.query(childrenUri, projection, null, null, null)) {
            if (c == null) return null;
            while (c.moveToNext()) {
                if (c.isNull(1)) continue;
                String dn = c.getString(1);
                if (name.equals(dn)) {
                    TreeChild child = new TreeChild();
                    child.docId = c.isNull(0) ? null : c.getString(0);
                    child.name = dn;
                    child.mime = c.isNull(2) ? null : c.getString(2);
                    return child.docId == null ? null : child;
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "findSafTreeChild failed: " + e.getMessage());
        }
        return null;
    }

    private String querySafDocumentMime(ContentResolver cr, Uri treeUri, String docId) {
        try {
            Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
            try (Cursor c = cr.query(docUri, new String[] { DocumentsContract.Document.COLUMN_MIME_TYPE }, null, null, null)) {
                if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
            }
        } catch (Exception e) {
            Log.w(TAG, "querySafDocumentMime failed: " + e.getMessage());
        }
        return null;
    }

    private String ensureSafTreeDir(ContentResolver cr, Uri treeUri, String parentDocId, String segment) throws IOException {
        TreeChild existing = findSafTreeChild(cr, treeUri, parentDocId, segment);
        if (existing != null) {
            String mime = existing.mime != null ? existing.mime : querySafDocumentMime(cr, treeUri, existing.docId);
            if (!DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                throw new IOException("SAF_TREE_PATH_CONFLICT: " + segment + " 已存在且不是目录");
            }
            return existing.docId;
        }
        Uri parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId);
        Uri created;
        try {
            created = DocumentsContract.createDocument(cr, parentUri, DocumentsContract.Document.MIME_TYPE_DIR, segment);
        } catch (SecurityException se) {
            throw se;
        } catch (Exception e) {
            throw new IOException("无法创建目录 " + segment + ": " + e.getMessage());
        }
        if (created == null) throw new IOException("无法创建目录（系统返回 null）: " + segment);
        return DocumentsContract.getDocumentId(created);
    }

    private String resolveSafTreeParent(ContentResolver cr, Uri treeUri, String[] dirSegments) throws IOException {
        String parentDocId = DocumentsContract.getTreeDocumentId(treeUri);
        for (String segment : dirSegments) {
            parentDocId = ensureSafTreeDir(cr, treeUri, parentDocId, segment);
        }
        return parentDocId;
    }

    private JSObject writeSafTreeFileInternal(Context ctx, ContentResolver cr, String treeUriText, String relativePath, String content, String base64, String sourcePath) throws Exception {
        Uri treeUri = Uri.parse(treeUriText);
        if (!"content".equals(treeUri.getScheme()) || !treeUriText.contains("/tree/")) {
            throw new IOException("SAF_TREE_URI_INVALID: " + treeUriText);
        }
        String[] segments = parseSafRelativePath(relativePath);
        String[] dirSegments = Arrays.copyOf(segments, segments.length - 1);
        String fileName = segments[segments.length - 1];
        // P2-12 T4/M-03：在创建任何 SAF 目录/文档之前先校验 sourcePath 白名单，避免被拒请求留下空文件/目录副作用。
        if (sourcePath != null && !sourcePath.isEmpty()) {
            resolveSafSourceFile(ctx, sourcePath);
        }
        String parentDocId = resolveSafTreeParent(cr, treeUri, dirSegments);
        TreeChild existing = findSafTreeChild(cr, treeUri, parentDocId, fileName);
        Uri docUri;
        boolean overwritten = false;
        if (existing != null) {
            String mime = existing.mime != null ? existing.mime : querySafDocumentMime(cr, treeUri, existing.docId);
            if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                throw new IOException("SAF_TREE_PATH_CONFLICT: " + relativePath + " 是目录");
            }
            docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, existing.docId);
            overwritten = true;
        } else {
            Uri parentUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, parentDocId);
            String mime = safMimeFromName(fileName);
            docUri = DocumentsContract.createDocument(cr, parentUri, mime, fileName);
            if (docUri == null) throw new IOException("无法创建文件: " + fileName);
        }
        long bytes = writeSafUriInternal(ctx, cr, docUri, content != null ? content.getBytes(StandardCharsets.UTF_8) : null, base64, sourcePath);
        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("uri", docUri.toString());
        res.put("treeUri", treeUriText);
        res.put("relativePath", relativePath);
        res.put("name", fileName);
        res.put("bytes", bytes);
        res.put("overwritten", overwritten);
        return res;
    }

    @PluginMethod
    public void writeTreeFile(PluginCall call) {
        final String treeUriText = call.getString("treeUri", "");
        final String relativePath = call.getString("relativePath", "");
        final String content = call.getString("content", null);
        final String base64 = call.getString("base64", null);
        final String sourcePath = call.getString("sourcePath", null);
        if (treeUriText == null || treeUriText.trim().isEmpty() || relativePath == null || relativePath.trim().isEmpty()) {
            call.reject("缺少 treeUri 或 relativePath 参数", "INVALID_ARGUMENT");
            return;
        }
        if (content == null && base64 == null && sourcePath == null) {
            call.reject("writeTreeFile 需要 content / base64 / sourcePath 之一", "SAF_SOURCE_MISSING");
            return;
        }
        final Context appCtx = getContext().getApplicationContext();
        ensureSafExecutor().execute(() -> {
            try {
                ContentResolver cr = appCtx.getContentResolver();
                JSObject res = writeSafTreeFileInternal(appCtx, cr, treeUriText, relativePath, content, base64, sourcePath);
                Log.i(TAG, "writeTreeFile ok path=" + relativePath + " bytes=" + res.optLong("bytes", 0) + " uri=" + res.optString("uri", ""));
                call.resolve(res);
            } catch (Exception e) {
                Log.w(TAG, "writeTreeFile failed path=" + relativePath + ": " + e.getClass().getSimpleName() + ": " + e.getMessage());
                call.reject("写入所选目录失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), safErrorCode(e, "SAF_TREE_WRITE_FAILED"), e);
            }
        });
    }

    @PluginMethod
    public void createTreeDirectory(PluginCall call) {
        final String treeUriText = call.getString("treeUri", "");
        final String relativePath = call.getString("relativePath", "");
        if (treeUriText == null || treeUriText.trim().isEmpty() || relativePath == null || relativePath.trim().isEmpty()) {
            call.reject("缺少 treeUri 或 relativePath 参数", "INVALID_ARGUMENT");
            return;
        }
        final Context appCtx = getContext().getApplicationContext();
        ensureSafExecutor().execute(() -> {
            try {
                Uri treeUri = Uri.parse(treeUriText);
                if (!"content".equals(treeUri.getScheme()) || !treeUriText.contains("/tree/")) {
                    throw new IOException("SAF_TREE_URI_INVALID: " + treeUriText);
                }
                String[] segments = parseSafRelativePath(relativePath);
                ContentResolver cr = appCtx.getContentResolver();
                String docId = resolveSafTreeParent(cr, treeUri, segments);
                JSObject res = new JSObject();
                res.put("ok", true);
                res.put("treeUri", treeUriText);
                res.put("relativePath", relativePath);
                res.put("uri", DocumentsContract.buildDocumentUriUsingTree(treeUri, docId).toString());
                Log.i(TAG, "createTreeDirectory ok path=" + relativePath);
                call.resolve(res);
            } catch (Exception e) {
                Log.w(TAG, "createTreeDirectory failed path=" + relativePath + ": " + e.getClass().getSimpleName() + ": " + e.getMessage());
                call.reject("创建所选目录失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), safErrorCode(e, "SAF_TREE_MKDIR_FAILED"), e);
            }
        });
    }

    // ---- 7.5 diagnostics ----

    @PluginMethod
    public void getSafState(PluginCall call) {
        try {
            Context ctx = getContext().getApplicationContext();
            ContentResolver cr = ctx.getContentResolver();
            JSObject res = new JSObject();
            res.put("busy", safPickerBusy.get());
            JSONArray persisted = new JSONArray();
            try {
                for (UriPermission p : cr.getPersistedUriPermissions()) {
                    JSONObject item = new JSONObject();
                    item.put("uri", p.getUri().toString());
                    item.put("read", p.isReadPermission());
                    item.put("write", p.isWritePermission());
                    item.put("persistedAt", p.getPersistedTime());
                    persisted.put(item);
                }
            } catch (Exception ignored) {
            }
            res.put("persistedPermissions", persisted);
            SharedPreferences prefs = safPrefs(ctx);
            JSONArray grants;
            JSONObject trees;
            try {
                grants = new JSONArray(prefs.getString(SAF_PREF_GRANTS, "[]"));
            } catch (Exception e) {
                grants = new JSONArray();
            }
            try {
                trees = new JSONObject(prefs.getString(SAF_PREF_TREES, "{}"));
            } catch (Exception e) {
                trees = new JSONObject();
            }
            res.put("grants", grants);
            res.put("trees", trees);
            res.put("inboxRoot", new File(ctx.getFilesDir(), "saf-inbox").getAbsolutePath());
            res.put("treesRoot", new File(ctx.getFilesDir(), "saf-trees").getAbsolutePath());
            res.put("savesRoot", new File(ctx.getFilesDir(), "saf-saves").getAbsolutePath());
            call.resolve(res);
        } catch (Exception e) {
            call.reject("读取 SAF 状态失败: " + e.getClass().getSimpleName() + ": " + e.getMessage(), "SAF_STATE_FAILED", e);
        }
    }
}
