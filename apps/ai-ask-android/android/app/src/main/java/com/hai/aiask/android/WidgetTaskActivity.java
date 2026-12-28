package com.hai.aiask.android;

import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;

/** 独立透明窗口只加载任务面板，关闭时不改变主程序的页面和返回栈。 */
public final class WidgetTaskActivity extends BridgeActivity {
    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        AiAskApplication.reportAppearance(bridge, config);
    }

    @Override
    protected void onCreate(Bundle state) {
        config = new CapConfig.Builder(this)
            .setStartPath("/#widget-task")
            .setLoggingEnabled(false)
            .create();
        registerPlugin(NoteWidgetsPlugin.class);
        registerPlugin(WorkspaceStoragePlugin.class);
        super.onCreate(state);
        getWindow().setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        getWindow().getDecorView().setBackgroundColor(Color.TRANSPARENT);
        if (bridge != null) bridge.getWebView().setBackgroundColor(Color.TRANSPARENT);
    }
}
