package com.hai.aiask.android;

import android.appwidget.AppWidgetManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.net.Uri;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import android.Manifest;
import android.content.Intent;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

/** 数据流只从当前工作区流向桌面。点击时由应用按归属和编号重新查找。 */
@CapacitorPlugin(name = "NoteWidgets", permissions = {
    @Permission(alias = "notify", strings = {Manifest.permission.POST_NOTIFICATIONS})
})
public class NoteWidgetsPlugin extends Plugin {
    private static final int PIN_CONFIRMATION_MS = 10_000;
    private static final ConcurrentHashMap<Uri, Runnable> pendingPins = new ConcurrentHashMap<>();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable tick = () -> notifyListeners("syncTick", new JSObject());
    /** 网页在后台才安排单次检查，前台和离线时取消。 */
    @PluginMethod
    public void scheduleCheck(PluginCall call) {
        int delay = call.getInt("delayMs", 0);
        handler.removeCallbacks(tick);
        if (delay > 0) handler.postDelayed(tick, delay);
        call.resolve();
    }

    @PluginMethod
    public void shortcutPermission(PluginCall call) {
        JSObject result = new JSObject();
        result.put("xiaomi", ShortcutPermission.isXiaomi());
        result.put("confirmed", ShortcutPermission.confirmed(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void shortcutSettings(PluginCall call) {
        if (ShortcutPermission.open(getActivity())) call.resolve();
        else call.reject("Application settings unavailable");
    }

    @PluginMethod
    public void closeTask(PluginCall call) {
        if (!(getActivity() instanceof WidgetTaskActivity activity)) {
            call.reject("Not a widget task window");
            return;
        }
        boolean refreshed = call.getBoolean("refreshed", false);
        call.resolve();
        activity.runOnUiThread(() -> {
            if (refreshed) {
                Toast.makeText(activity, NoteWidgetProvider.localized(activity).getString(R.string.widget_refreshed),
                    Toast.LENGTH_SHORT).show();
            }
            activity.finishAndRemoveTask();
        });
    }

    @Override
    protected void handleOnDestroy() {
        handler.removeCallbacks(tick);
    }

    @PluginMethod
    public void pin(PluginCall call) {
        Context context = getContext();
        Uri request = Uri.parse("aiask:pin/" + UUID.randomUUID());
        PendingIntent result = null;
        try {
            AppWidgetManager manager = AppWidgetManager.getInstance(context);
            if (Build.VERSION.SDK_INT < 26 || !manager.isRequestPinAppWidgetSupported()
                    || !NoteWidgetProvider.owner(context).equals(call.getString("owner"))) {
                call.reject("Widget pinning unavailable");
                return;
            }
            Intent callback = new Intent(context, PinNoteReceiver.class)
                .setData(request)
                .putExtra("owner", call.getString("owner")).putExtra("id", call.getString("id"));
            // 启动器需要补入 appWidgetId，限制为本应用的一次性显式广播。
            result = PendingIntent.getBroadcast(context, 0, callback,
                PendingIntent.FLAG_ONE_SHOT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));
            pendingPins.put(request, call::resolve);
            if (manager.requestPinAppWidget(new ComponentName(context, NoteWidgetProvider.class), null, result)) {
                // 受理不代表添加成功。超时只提示手动添加，迟到的确认仍可正常绑定。
                handler.postDelayed(() -> {
                    if (pendingPins.remove(request) != null) call.reject("Widget pinning not confirmed");
                }, PIN_CONFIRMATION_MS);
                return;
            }
        } catch (RuntimeException ignored) {
            // 部分启动器在检查支持情况时就会拒绝访问。
        }
        pendingPins.remove(request);
        if (result != null) result.cancel();
        call.reject("Widget pinning unavailable");
    }

    static void confirmPin(Uri request) {
        if (request == null) return;
        Runnable confirm = pendingPins.remove(request);
        if (confirm != null) confirm.run();
    }

    @PluginMethod
    public void reminders(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getContext().checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("notify", call, "notificationResult");
        } else {
            notificationResult(call);
        }
    }

    @PermissionCallback
    private void notificationResult(PluginCall call) {
        JSObject result = new JSObject();
        result.put("enabled", DeadlineReceiver.refresh(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void publish(PluginCall call) {
        String owner = call.getString("owner");
        if (owner == null || call.getArray("notes") == null) {
            call.reject("Missing widget snapshot");
            return;
        }
        try {
            WorkspaceStoragePlugin.publishWidgets(getContext(), call.getString("revision"), owner,
                call.getString("locale", ""), call.getArray("notes").toString(), call.getBoolean("force", false));
            DeadlineReceiver.refresh(getContext());
            call.resolve();
        } catch (Exception error) {
            call.reject("Cannot refresh widgets");
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (getActivity() instanceof MainActivity &&
            (MainActivity.RESUME_NOTE.equals(intent.getAction()) || MainActivity.NEW_NOTE.equals(intent.getAction()))) {
            JSObject request = new JSObject();
            request.put("create", MainActivity.NEW_NOTE.equals(intent.getAction()));
            intent.setAction(null);
            notifyListeners("quickNotes", request, true);
            return;
        }
        if (!NoteWidgetProvider.OPEN.equals(intent.getAction())) return;
        int widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        boolean editor = getActivity() instanceof WidgetTaskActivity;
        String command = intent.getStringExtra("command");
        boolean row = "row".equals(command);
        if (!NoteWidgetProvider.accepts(getContext(), widget, intent)
                || (editor ? !row && !"add".equals(command) && !"refresh".equals(command) : !"open".equals(command))) {
            if (editor) getActivity().finish();
            return;
        }
        JSONObject note = NoteWidgetProvider.selected(getContext(), widget);
        if (editor && note == null) {
            getActivity().finish();
            return;
        }
        long version = row ? intent.getLongExtra("version", -1) : note == null ? -1 : note.optLong("version");
        JSObject target = new JSObject();
        target.put("action", row ? (intent.getBooleanExtra("toggle", false) ? "toggle" : "edit") : command);
        target.put("version", version);
        target.put("index", intent.getIntExtra("index", -1));
        if (row) target.put("completed", intent.getBooleanExtra("completed", false));
        target.put("owner", NoteWidgetProvider.owner(getContext()));
        target.put("id", NoteWidgetProvider.selectedId(getContext(), widget));
        notifyListeners("openNote", target, true);
        intent.setAction(null);
    }
}
