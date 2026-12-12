package com.hai.aiask.android;

import android.appwidget.AppWidgetManager;
import android.content.Intent;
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
