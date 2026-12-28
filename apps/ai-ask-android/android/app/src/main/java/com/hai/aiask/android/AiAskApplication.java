package com.hai.aiask.android;

import android.app.Application;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import androidx.appcompat.app.AppCompatDelegate;
import com.getcapacitor.Bridge;

/** 主窗口、组件任务窗和原生对话框共用 Hai Capacitor 的本机主题偏好。 */
public final class AiAskApplication extends Application implements SharedPreferences.OnSharedPreferenceChangeListener {
    @Override
    public void onCreate() {
        super.onCreate();
        // 使用 Capacitor Preferences 的默认分组，不另存一份主题。
        SharedPreferences preferences = getSharedPreferences("CapacitorStorage", MODE_PRIVATE);
        preferences.registerOnSharedPreferenceChangeListener(this);
        applyTheme(preferences);
    }

    @Override
    public void onSharedPreferenceChanged(SharedPreferences preferences, String key) {
        if (key == null || "theme".equals(key)) {
            applyTheme(preferences);
        }
    }

    // 已打开的 WebView 可能仍按启动时的外观计算媒体查询。只传递实际的日夜状态。
    static void reportAppearance(Bridge bridge, Configuration config) {
        if (bridge != null) {
            boolean dark = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
            bridge.triggerWindowJSEvent("ai-ask-appearance", dark ? "{\"dark\":true}" : "{\"dark\":false}");
        }
    }

    private static void applyTheme(SharedPreferences preferences) {
        String theme = preferences.getString("theme", "system");
        int mode = AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM;
        if ("light".equals(theme)) {
            mode = AppCompatDelegate.MODE_NIGHT_NO;
        } else if ("dark".equals(theme)) {
            mode = AppCompatDelegate.MODE_NIGHT_YES;
        }
        AppCompatDelegate.setDefaultNightMode(mode);
    }
}
