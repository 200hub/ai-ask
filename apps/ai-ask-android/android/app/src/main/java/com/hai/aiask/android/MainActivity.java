package com.hai.aiask.android;

import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Bundle;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private boolean overlay;

    void showOverlay(boolean visible) {
        overlay = visible;
        getWindow().getDecorView().setBackgroundColor(visible ? Color.TRANSPARENT : getColor(R.color.app_window_background));
    }

    @Override
    protected void onCreate(Bundle state) {
        registerPlugin(ModelPagePlugin.class);
        registerPlugin(NoteWidgetsPlugin.class);
        registerPlugin(WorkspaceStoragePlugin.class);
        super.onCreate(state);
        if (bridge != null) bridge.getWebView().setBackgroundColor(Color.TRANSPARENT);
        getWindow().setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        showOverlay(false);
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        showOverlay(overlay);
        // 宿主不随 uiMode 重建，Capacitor 会沿用启动时的图标颜色。
        boolean light = (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) != Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(light);
        bars.setAppearanceLightNavigationBars(light);
    }
}
