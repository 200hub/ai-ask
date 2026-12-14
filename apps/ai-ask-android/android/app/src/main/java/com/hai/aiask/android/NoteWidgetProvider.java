package com.hai.aiask.android;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;
import java.util.Locale;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** 每个组件只绑定一个工作区及便签编号。退出或切换账号时立即覆盖旧的可见内容。 */
public class NoteWidgetProvider extends AppWidgetProvider {
    static final String OPEN = "com.hai.aiask.android.OPEN_NOTE";

    private static SharedPreferences store(Context context) {
        return context.getSharedPreferences("note-widgets", Context.MODE_PRIVATE);
    }

    static String owner(Context context) {
        return store(context).getString("owner", "");
    }

    static Context localized(Context context) {
        String locale = store(context).getString("locale", "");
        if (locale.isEmpty()) return context;
        Configuration config = new Configuration(context.getResources().getConfiguration());
        config.setLocale(Locale.forLanguageTag(locale));
        return context.createConfigurationContext(config);
    }

    static JSONArray notes(Context context) {
        try {
            return new JSONArray(store(context).getString("notes", "[]"));
        } catch (JSONException ignored) {
            return new JSONArray();
        }
    }

    static String selectedId(Context context, int widget) {
        SharedPreferences preferences = store(context);
        return owner(context).equals(preferences.getString("owner." + widget, null))
            ? preferences.getString("id." + widget, "") : "";
    }

    static JSONObject selected(Context context, int widget) {
        return find(notes(context), selectedId(context, widget));
    }

    static int sort(Context context, int widget) {
        return store(context).getInt("sort." + widget, 0);
    }

    static void sort(Context context, int widget, int mode) {
        store(context).edit().putInt("sort." + widget, mode).apply();
        refresh(context, AppWidgetManager.getInstance(context), new int[] { widget });
    }

    // 主 Activity 也可由外部启动。只接受本应用为本次组件绑定签发的操作。
    static boolean accepts(Context context, int widget, Intent intent) {
        String token = store(context).getString("binding." + widget, null);
        return token != null && token.equals(intent.getStringExtra("binding"));
    }

    static void publish(Context context, String owner, String locale, String notes) {
        SharedPreferences preferences = store(context);
        if (owner.equals(owner(context)) && locale.equals(preferences.getString("locale", null))
            && notes.equals(preferences.getString("notes", null))) return;
        // 在插件工作线程原子替换一份摘要，组件本身不存副本，也不持有同步凭据。
        boolean written = preferences.edit().putString("owner", owner).putString("locale", locale)
            .putString("notes", notes).commit();
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, NoteWidgetProvider.class));
        refresh(context, manager, ids);
        if (!written) throw new IllegalStateException("Widget snapshot not persisted");
    }

    static boolean select(Context context, int widget, String owner, String id) {
        if (!owner.equals(owner(context)) || find(notes(context), id) == null) return false;
        store(context).edit().putString("owner." + widget, owner).putString("id." + widget, id)
            .putString("binding." + widget, UUID.randomUUID().toString()).apply();
        refresh(context, AppWidgetManager.getInstance(context), new int[] { widget });
        DeadlineReceiver.refresh(context);
        return true;
    }

    private static JSONObject find(JSONArray notes, String id) {
        for (int i = 0; i < notes.length(); i++) {
            JSONObject note = notes.optJSONObject(i);
            if (note != null && id.equals(note.optString("id"))) return note;
        }
        return null;
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        refresh(context, manager, ids);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        refresh(context, manager, new int[] { id });
    }

    @Override
    public void onDeleted(Context context, int[] ids) {
        SharedPreferences.Editor editor = store(context).edit();
        for (int id : ids) editor.remove("owner." + id).remove("id." + id).remove("binding." + id).remove("sort." + id);
        editor.apply();
    }

    private static PendingIntent action(Context context, int id, String name, String binding) {
        Intent open = new Intent(context, MainActivity.class).setAction(OPEN)
            .setData(Uri.parse("ai-ask-widget://" + name + "/" + id))
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
            .putExtra("binding", binding)
            .putExtra("command", name)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        int flags = PendingIntent.FLAG_IMMUTABLE;
        if ("row".equals(name)) flags = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        return PendingIntent.getActivity(context, id, open, PendingIntent.FLAG_UPDATE_CURRENT | flags);
    }

    @SuppressWarnings("deprecation")
    private static void refresh(Context context, AppWidgetManager manager, int[] ids) {
        if (ids.length == 0) return;
        context = localized(context);
        JSONArray notes = notes(context);
        for (int id : ids) {
            JSONObject note = find(notes, selectedId(context, id));
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.note_widget);
            String title = context.getString(R.string.widget_name);
            String text = context.getString(R.string.widget_missing);
            String progress = "";
            if (note != null) {
                title = note.optString("title");
                if (title.isEmpty()) title = kindLabel(context, note);
                text = note.optString("text");
                if (text.isEmpty()) text = context.getString(R.string.widget_blank);
                progress = note.optString("progress");
            }
            if (Build.VERSION.SDK_INT >= 31) {
                // 启动器可能复用旧视图，移除正文时也要覆盖上一张便签的颜色。
                views.setColorStateList(R.id.note_widget, "setBackgroundTintList",
                    ColorStateList.valueOf(note == null ? 0xFFE9F0F3 : tint(note.optString("color"))));
            }
            views.setTextViewText(R.id.widget_title, title);
            views.setTextViewText(R.id.widget_content, text);
            views.setTextViewText(R.id.widget_progress, progress);
            views.setViewVisibility(R.id.widget_progress, progress.isEmpty() ? View.GONE : View.VISIBLE);
            String binding = store(context).getString("binding." + id, null);
            if (binding == null) {
                binding = UUID.randomUUID().toString();
                store(context).edit().putString("binding." + id, binding).apply();
            }
            boolean todo = note != null && note.has("tasks");
            views.setViewVisibility(R.id.widget_add, todo ? View.VISIBLE : View.GONE);
            views.setViewVisibility(R.id.widget_sort, todo ? View.VISIBLE : View.GONE);
            views.setViewVisibility(R.id.widget_content, todo ? View.GONE : View.VISIBLE);
            views.setViewVisibility(R.id.widget_tasks, todo ? View.VISIBLE : View.GONE);
            views.setOnClickPendingIntent(R.id.note_widget, action(context, id, "open", binding));
            if (todo) {
                Intent order = new Intent(context, WidgetSortActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION)
                    .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id);
                views.setOnClickPendingIntent(R.id.widget_sort, PendingIntent.getActivity(context, id, order,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));
                views.setContentDescription(R.id.widget_sort, context.getString(R.string.widget_sort));
                views.setContentDescription(R.id.widget_add, context.getString(R.string.widget_add));
                views.setOnClickPendingIntent(R.id.widget_add, action(context, id, "add", binding));
                views.setPendingIntentTemplate(R.id.widget_tasks, action(context, id, "row", binding));
                // 按需提供可滚动的行，避免大清单一次传递所有 RemoteViews 超出系统限制。
                Intent adapter = new Intent(context, WidgetTasksService.class)
                    .setData(Uri.parse("ai-ask-widget://items/" + id))
                    .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id);
                views.setRemoteAdapter(R.id.widget_tasks, adapter);
            }
            manager.updateAppWidget(id, views);
            manager.notifyAppWidgetViewDataChanged(id, R.id.widget_tasks);
        }
    }

    static String kindLabel(Context context, JSONObject note) {
        return context.getString("todo".equals(note.optString("kind")) ? R.string.widget_todo : R.string.widget_note);
    }

    private static int tint(String color) {
        return Color.parseColor(switch (color) {
            case "mint" -> "#E0F2E2";
            case "sky" -> "#E2F0FF";
            case "lavender" -> "#F1E9FF";
            case "rose" -> "#FFE8EF";
            case "slate" -> "#E9F0F3";
            default -> "#FFF1BD";
        });
    }
}
