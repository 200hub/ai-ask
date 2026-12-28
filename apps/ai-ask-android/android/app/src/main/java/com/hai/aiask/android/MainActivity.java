package com.hai.aiask.android;

import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.content.res.Configuration;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.util.Arrays;

public class MainActivity extends BridgeActivity {
    static final String RESUME_NOTE = "com.hai.aiask.android.RESUME_NOTE";
    static final String NEW_NOTE = "com.hai.aiask.android.NEW_NOTE";

    @Override
    protected void onCreate(Bundle state) {
        registerPlugin(ModelPagePlugin.class);
        registerPlugin(NoteWidgetsPlugin.class);
        registerPlugin(WorkspaceStoragePlugin.class);
        registerPlugin(AppUpdatesPlugin.class);
        super.onCreate(state);
        getWindow().getDecorView().setBackgroundColor(getColor(R.color.app_window_background));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1) {
            try {
                ShortcutManager manager = getSystemService(ShortcutManager.class);
                if (manager != null && manager.getDynamicShortcuts().size() < 2) {
                    manager.addDynamicShortcuts(Arrays.asList(
                        quickShortcut(RESUME_NOTE, R.string.quick_notes_resume, 0),
                        quickShortcut(NEW_NOTE, R.string.quick_notes_new, 1)));
                }
            } catch (RuntimeException error) {
                Log.w("AIAsk", "Could not register quick note shortcuts", error);
            }
        }
    }

    // 快捷方式只传递操作，不在桌面启动器中暴露账号、标题或正文。
    @android.annotation.TargetApi(Build.VERSION_CODES.N_MR1)
    private ShortcutInfo quickShortcut(String action, int label, int rank) {
        return new ShortcutInfo.Builder(this, action)
            .setShortLabel(getString(label))
            .setIcon(Icon.createWithResource(this, R.mipmap.ic_launcher))
            .setIntent(new Intent(this, MainActivity.class).setAction(action))
            .setRank(rank)
            .build();
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        getWindow().getDecorView().setBackgroundColor(getColor(R.color.app_window_background));
        // 宿主不随 uiMode 重建，Capacitor 会沿用启动时的图标颜色。
        boolean light = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) != Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(light);
        bars.setAppearanceLightNavigationBars(light);
        AiAskApplication.reportAppearance(bridge, config);
    }
}
