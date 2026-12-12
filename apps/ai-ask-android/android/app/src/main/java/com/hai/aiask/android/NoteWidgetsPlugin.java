package com.hai.aiask.android;

import android.appwidget.AppWidgetManager;
import android.Manifest;
import android.content.Intent;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

/** 数据流只从当前工作区流向桌面。点击时由应用按归属和编号重新查找。 */
@CapacitorPlugin(name = "NoteWidgets")
public class NoteWidgetsPlugin extends Plugin {
    @PluginMethod
    public void overlay(PluginCall call) {
        boolean visible = call.getBoolean("visible", false);
        getActivity().runOnUiThread(() -> {
            ((MainActivity) getActivity()).showOverlay(visible);
            call.resolve();
        });
    }

    @PluginMethod
    public void background(PluginCall call) {
        Context context = getContext();
        Intent service = new Intent(context, WidgetSyncService.class);
        if (!call.getBoolean("enabled", false)) {
            WidgetSyncService.onTick = null;
            WidgetSyncService.onTimeout = null;
            context.stopService(service);
            call.resolve();
            return;
        }
        try {
            WidgetSyncService.onTimeout = () -> notifyListeners("syncStopped", new JSObject());
            WidgetSyncService.onTick = () -> {
                if (!getActivity().hasWindowFocus()) notifyListeners("syncTick", new JSObject());
            };
            ContextCompat.startForegroundService(context, service);
            if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                var prefs = context.getSharedPreferences("note-widgets", Context.MODE_PRIVATE);
                if (!prefs.getBoolean("notificationAsked", false)) {
                    prefs.edit().putBoolean("notificationAsked", true).apply();
                    getActivity().runOnUiThread(() -> getActivity().requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 842));
                }
            }
            call.resolve();
        } catch (RuntimeException failure) {
            call.reject("Cannot start widget sync service");
        }
    }

    @Override
    protected void handleOnDestroy() {
        WidgetSyncService.onTick = null;
        WidgetSyncService.onTimeout = null;
        getContext().stopService(new Intent(getContext(), WidgetSyncService.class));
    }

    @PluginMethod
    public void publish(PluginCall call) {
        String owner = call.getString("owner");
        if (owner == null || call.getArray("notes") == null) {
            call.reject("Missing widget snapshot");
            return;
        }
        try {
            NoteWidgetProvider.publish(getContext(), owner, call.getString("locale", ""), call.getArray("notes").toString());
            call.resolve();
        } catch (RuntimeException error) {
            call.reject("Cannot refresh widgets");
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (!NoteWidgetProvider.OPEN.equals(intent.getAction())) return;
        int widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        if (!NoteWidgetProvider.accepts(getContext(), widget, intent)) return;
        JSONObject note = NoteWidgetProvider.selected(getContext(), widget);
        String command = intent.getStringExtra("command");
        boolean row = "row".equals(command);
        long version = row ? intent.getLongExtra("version", -1) : note == null ? -1 : note.optLong("version");
        JSObject target = new JSObject();
        target.put("action", row ? (intent.getBooleanExtra("toggle", false) ? "toggle" : "edit") : command);
        target.put("version", version);
        target.put("index", intent.getIntExtra("index", -1));
        target.put("owner", NoteWidgetProvider.owner(getContext()));
        target.put("id", NoteWidgetProvider.selectedId(getContext(), widget));
        notifyListeners("openNote", target, true);
        intent.setAction(null);
    }
}
