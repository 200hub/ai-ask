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
import android.graphics.Paint;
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

    static int filter(Context context, int widget) {
        return store(context).getInt("filter." + widget, 0);
    }

    static int lettering(Context context, int widget) {
        return store(context).getInt("lettering." + widget, 0);
    }

    static void configure(Context context, int widget, int mode, int filter, int lettering) {
        store(context).edit().putInt("sort." + widget, mode)
            .putInt("filter." + widget, filter).putInt("lettering." + widget, lettering).apply();
        refresh(context, AppWidgetManager.getInstance(context), new int[] { widget });
    }

    // 主 Activity 也可由外部启动。只接受本应用为本次组件绑定签发的操作。
    static boolean accepts(Context context, int widget, Intent intent) {
        String token = store(context).getString("binding." + widget, null);
        return token != null && token.equals(intent.getStringExtra("binding"));
    }

    // 进程首次发布时重绘已有组件，避免升级或启动器重启后一直沿用缓存视图。
    private static boolean published;

    static synchronized void publish(Context context, String owner, String locale, String notes, boolean force) {
        SharedPreferences preferences = store(context);
        if (published && owner.equals(owner(context)) && locale.equals(preferences.getString("locale", null))
            && notes.equals(preferences.getString("notes", null))) {
            if (force) {
                AppWidgetManager manager = AppWidgetManager.getInstance(context);
                refresh(context, manager, manager.getAppWidgetIds(new ComponentName(context, NoteWidgetProvider.class)));
            }
            return;
        }
        published = false;
        // 在插件工作线程原子替换一份摘要，组件本身不存副本，也不持有同步凭据。
        boolean written = preferences.edit().putString("owner", owner).putString("locale", locale)
            .putString("notes", notes).commit();
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, NoteWidgetProvider.class));
        refresh(context, manager, ids);
        if (!written) throw new IllegalStateException("Widget snapshot not persisted");
        published = true;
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
        for (int id : ids) editor.remove("owner." + id).remove("id." + id).remove("binding." + id).remove("sort." + id)
            .remove("filter." + id).remove("lettering." + id);
        editor.apply();
    }

    private static PendingIntent action(Context context, int id, String name, String binding) {
        boolean title = "open".equals(name);
        Intent open = new Intent(context, title ? MainActivity.class : WidgetTaskActivity.class).setAction(OPEN)
            .setData(Uri.parse("ai-ask-widget://" + name + "/" + id))
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
            .putExtra("binding", binding)
            .putExtra("command", name)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        if (title) open.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_IMMUTABLE;
        if ("row".equals(name)) flags = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        // 重新绑定后旧行不能拿到新绑定的模板，校验值本身只放在显式 Intent 的附加字段中。
        return PendingIntent.getActivity(context, binding.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | flags);
    }

    @SuppressWarnings("deprecation")
    private static synchronized void refresh(Context context, AppWidgetManager manager, int[] ids) {
        if (ids.length == 0) return;
        context = localized(context);
        JSONArray notes = notes(context);
        for (int id : ids) {
            JSONObject note = find(notes, selectedId(context, id));
            boolean transparent = note != null && note.optBoolean("transparent");
            RemoteViews views = new RemoteViews(context.getPackageName(),
                transparent ? R.layout.note_widget_transparent : R.layout.note_widget);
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
            // 透明布局不加载底纸，避免依赖启动器是否支持给已有背景着透明色。
            WidgetLettering style = transparent ? new WidgetLettering(note) : null;
            if (style != null) {
                views.setInt(R.id.widget_frame, "setBackgroundResource",
                    style.border == 0 ? android.R.color.transparent : style.border);
                style.draw(views, R.id.widget_title_slot, title, 15, 1, Paint.FAKE_BOLD_TEXT_FLAG, style.ink);
                if (!note.has("tasks")) style.draw(views, R.id.widget_content_slot, text, 14, 0, 0, style.ink);
                if (!progress.isEmpty()) style.draw(views, R.id.widget_progress_slot, progress, 11, 1,
                    Paint.FAKE_BOLD_TEXT_FLAG, style.ink);
                if (note.has("tasks")) style.controls(views);
            } else {
                int paper = note == null ? 0xFFE9F0F3 : tint(note.optString("color"));
                if (Build.VERSION.SDK_INT >= 31) {
                    views.setColorStateList(R.id.widget_frame, "setBackgroundTintList", ColorStateList.valueOf(paper));
                } else {
                    views.setInt(R.id.widget_frame, "setBackgroundColor", paper);
                }
                views.setTextViewText(R.id.widget_title, title);
                views.setTextViewText(R.id.widget_content, text);
                views.setTextViewText(R.id.widget_progress, progress);
            }
            views.setViewVisibility(R.id.widget_progress_slot, progress.isEmpty() ? View.GONE : View.VISIBLE);
            String binding = store(context).getString("binding." + id, null);
            if (binding == null) {
                binding = UUID.randomUUID().toString();
                store(context).edit().putString("binding." + id, binding).apply();
            }
            boolean todo = note != null && note.has("tasks");
            views.setViewVisibility(R.id.widget_refresh, note == null ? View.GONE : View.VISIBLE);
            if (note != null) {
                views.setImageViewBitmap(R.id.widget_refresh, WidgetLettering.refreshIcon(style));
                views.setContentDescription(R.id.widget_refresh, context.getString(R.string.widget_refresh));
                views.setOnClickPendingIntent(R.id.widget_refresh, action(context, id, "refresh", binding));
            }
            views.setViewVisibility(R.id.widget_add, todo ? View.VISIBLE : View.GONE);
            views.setViewVisibility(R.id.widget_sort, todo ? View.VISIBLE : View.GONE);
            views.setViewVisibility(R.id.widget_content_slot, todo ? View.GONE : View.VISIBLE);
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
                if (!WidgetTasksService.bind(context, views, id, note)) {
                    String empty = context.getString(R.string.widget_no_tasks);
                    views.setViewVisibility(R.id.widget_tasks, View.GONE);
                    views.setViewVisibility(R.id.widget_content_slot, View.VISIBLE);
                    if (style != null) style.draw(views, R.id.widget_content_slot, empty, 14, 2, 0, style.ink);
                    else views.setTextViewText(R.id.widget_content, empty);
                }
            }
            manager.updateAppWidget(id, views);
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
