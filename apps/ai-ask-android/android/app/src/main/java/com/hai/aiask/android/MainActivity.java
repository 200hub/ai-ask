package com.hai.aiask.android;

import android.content.res.Configuration;
import android.os.Bundle;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle state) {
        registerPlugin(ModelPagePlugin.class);
        registerPlugin(NoteWidgetsPlugin.class);
        registerPlugin(WorkspaceStoragePlugin.class);
        registerPlugin(AppUpdatesPlugin.class);
        super.onCreate(state);
        getWindow().getDecorView().setBackgroundColor(getColor(R.color.app_window_background));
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
    }
}
