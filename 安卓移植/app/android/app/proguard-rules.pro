# Pagekin (书童) release R8 / ProGuard rules (P1-9)
#
# Scope: Capacitor 9.2.0 (capacitor-android) + @capacitor/app 9.0.2 +
# @capawesome/capacitor-nodejs 0.4.0 + PagekinPlatformPlugin + AndroidX.
# The dependency AARs already ship consumer rules (capacitor-android keeps
# Plugin subclasses/annotations; capacitor-nodejs keeps Nodejs.onMessageReceived).
# The rules below mirror what the app relies on so an upgrade of any dependency
# cannot silently drop a reflection/JNI entry point.

# Keep line numbers for readable release crash stack traces, but hide original source file names.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# --- Capacitor plugin discovery & JS-exposed methods -------------------------------------
# PluginManager loads class paths from assets/capacitor.plugins.json via Class.forName:
#   com.capacitorjs.plugins.app.AppPlugin
#   io.capawesome.capacitorjs.plugins.nodejs.NodejsPlugin
# MainActivity.registerPlugin(PagekinPlatformPlugin.class) registers the local plugin.
# PluginHandle / Plugin invoke @PluginMethod methods via reflection (getMethods/invoke),
# and Plugin.load registers @ActivityCallback / @PermissionCallback methods via getDeclaredMethods.
-keep public class * extends com.getcapacitor.Plugin { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin public class * {
    @com.getcapacitor.PluginMethod public <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.Permission <methods>;
}
-keep @interface com.getcapacitor.annotation.** { *; }
-keep @interface com.getcapacitor.PluginMethod { *; }
-keepclassmembers class * extends com.getcapacitor.Plugin {
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}

# PagekinPlatformPlugin.hasAppBackButtonListener() reflects Plugin.hasListeners(String) by name
# (P1-4 back-key reload race). Keep the protected method name/signature so the check stays "ok"
# instead of degrading to "unavailable" after obfuscation.
-keepclassmembers class com.getcapacitor.Plugin {
    protected boolean hasListeners(java.lang.String);
}

# Capacitor legacy WebView bridge exposes MessageHandler.postMessage (and CapacitorCookies /
# CapacitorHttp / DisplayFeatures helpers) to JS via addJavascriptInterface + @JavascriptInterface.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# --- @capawesome/capacitor-nodejs JNI bridge ----------------------------------------------
# libcapacitor-nodejs.so looks up Nodejs.onMessageReceived(String, String) by name via JNI.
# (Also present in the plugin's consumer proguard-rules.pro.)
-keep class io.capawesome.capacitorjs.plugins.nodejs.Nodejs {
    private static void onMessageReceived(java.lang.String, java.lang.String);
}

# --- Pagekin app package ----------------------------------------------------------------
# Manifest components (MainActivity, TaskForegroundService, TaskActionReceiver) are kept by AAPT
# rules; keep the small com.pagekin.shutong package intact as well so the registered plugin,
# notification PendingIntents and JS-facing entry points remain stable after R8.
-keep class com.pagekin.shutong.** { *; }

# org.json is provided by the Android boot classpath (used by Capacitor JSObject/JSArray).
-dontwarn org.json.**
