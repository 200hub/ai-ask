package com.hai.aiask.android;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;

/** 固定成功后，启动器回填组件编号。绑定时再次核对当前账号及便签。 */
public class PinNoteReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        int widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1);
        AppWidgetProviderInfo info = AppWidgetManager.getInstance(context).getAppWidgetInfo(widget);
        if (info != null && new ComponentName(context, NoteWidgetProvider.class).equals(info.provider)
                && NoteWidgetProvider.select(context, widget, intent.getStringExtra("owner"), intent.getStringExtra("id"))) {
            NoteWidgetsPlugin.confirmPin(intent.getData());
        }
    }
}
