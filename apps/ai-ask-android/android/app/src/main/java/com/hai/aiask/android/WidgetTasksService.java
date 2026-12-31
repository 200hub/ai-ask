package com.hai.aiask.android;

import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Paint;
import android.net.Uri;
import android.os.Build;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;
import java.util.Calendar;
import java.util.TimeZone;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** 一次只构造屏幕需要的行，点击携带原序号和版本，正文仍由工作区读取。 */
public class WidgetTasksService extends RemoteViewsService {
    /** 短清单随标题和进度一次提交。长清单按需取行，每次刷新都换掉启动器缓存的适配器。 */
    @SuppressWarnings("deprecation")
    static boolean bind(Context context, RemoteViews views, int widget, JSONObject note) {
        Tasks tasks = new Tasks(context, widget);
        tasks.load(note);
        if (tasks.getCount() == 0) return false;
        if (Build.VERSION.SDK_INT >= 31 && tasks.getCount() <= 24) {
            RemoteViews.RemoteCollectionItems.Builder items = new RemoteViews.RemoteCollectionItems.Builder()
                .setHasStableIds(false).setViewTypeCount(tasks.getViewTypeCount());
            for (int i = 0; i < tasks.getCount(); i++) {
                RemoteViews row = tasks.getViewAt(i);
                if (row != null) items.addItem(i, row);
            }
            views.setRemoteAdapter(R.id.widget_tasks, items.build());
        } else {
            Intent adapter = new Intent(context, WidgetTasksService.class)
                .setData(Uri.parse("ai-ask-widget://items/" + widget + "/" + UUID.randomUUID()))
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget);
            views.setRemoteAdapter(R.id.widget_tasks, adapter);
        }
        return true;
    }

    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        int widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1);
        return new Tasks(getApplicationContext(), widget);
    }

    private static class Tasks implements RemoteViewsFactory {
        private final Context context;
        private final int widget;
        private JSONArray rows;
        private JSONArray order;
        private WidgetLettering style;
        private long version;
        private Context localized;
        private long today;
        private int size;
        private boolean flat;
        private int[] parents;

        private long remaining(String date) {
            if (date.length() != 10 || !date.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) return Long.MAX_VALUE;
            return ordinal(Integer.parseInt(date.substring(0, 4)), Integer.parseInt(date.substring(5, 7)) - 1,
                Integer.parseInt(date.substring(8))) - today;
        }

        // 保留原始数组序号。先按原顺序构造父路径，再筛选排序后的索引，不影响提醒和勾选归属。
        private void prepare(int filter) {
            parents = null;
            if (rows == null || !flat) return;
            // 只保存父节点索引，显示某行时再拼接路径，避免长清单反复复制相同文字。
            parents = new int[rows.length()];
            int[] path = new int[8];
            java.util.Arrays.fill(path, -1);
            for (int i = 0; i < rows.length(); i++) {
                JSONObject task = rows.optJSONObject(i);
                parents[i] = -1;
                if (task == null) continue;
                int depth = Math.max(0, Math.min(path.length - 1, task.optInt("depth")));
                if (depth > 0) parents[i] = path[depth - 1];
                path[depth] = i;
            }
            if (filter == 0) return;
            JSONArray visible = new JSONArray();
            int count = order == null ? rows.length() : order.length();
            for (int i = 0; i < count; i++) {
                int index = order == null ? i : order.optInt(i, -1);
                JSONObject task = rows.optJSONObject(index);
                if (task == null || task.optBoolean("completed")) continue;
                boolean urgent = "high".equals(task.optString("priority"));
                boolean due = (filter == 1 || filter == 3) && remaining(task.optString("deadline")) <= 3;
                if ((filter == 1 && due) || (filter == 2 && urgent) || (filter == 3 && (due || urgent)) || filter == 4)
                    visible.put(index);
            }
            order = visible;
        }

        // 以本地年月日对应的 UTC 日序做减法，跨夏令时仍然只差一个自然日。
        private static long ordinal(int year, int month, int day) {
            Calendar date = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
            date.clear();
            date.set(year, month, day);
            return date.getTimeInMillis() / 86400000L;
        }

        Tasks(Context context, int widget) {
            this.context = context;
            this.widget = widget;
        }

        @Override public void onCreate() { onDataSetChanged(); }
        @Override public void onDestroy() { rows = null; order = null; }
        @Override public int getCount() {
            if (rows == null) return 0;
            return order == null ? rows.length() : order.length();
        }
        @Override public int getViewTypeCount() { return 2; }
        @Override public RemoteViews getLoadingView() { return null; }
        @Override public long getItemId(int position) { return position; }
        @Override public boolean hasStableIds() { return false; }

        @Override
        public void onDataSetChanged() {
            load(NoteWidgetProvider.selected(context, widget));
        }

        private void load(JSONObject note) {
            localized = NoteWidgetProvider.localized(context);
            Calendar now = Calendar.getInstance();
            today = ordinal(now.get(Calendar.YEAR), now.get(Calendar.MONTH), now.get(Calendar.DAY_OF_MONTH));
            style = note != null && note.optBoolean("transparent") ? new WidgetLettering(note) : null;
            rows = note == null ? null : note.optJSONArray("tasks");
            version = note == null ? -1 : note.optLong("version");
            int mode = NoteWidgetProvider.sort(context, widget);
            order = note == null ? null : note.optJSONArray(mode == 0 ? "manual" : mode == 1 ? "priority" : "deadline");
            int filter = NoteWidgetProvider.filter(context, widget);
            int lettering = NoteWidgetProvider.lettering(context, widget);
            size = lettering == 2 ? 22 : lettering == 1 ? 18 : 14;
            flat = filter != 0 || lettering != 0;
            prepare(filter);
        }

        @Override
        public RemoteViews getViewAt(int position) {
            int index = order == null ? position : order.optInt(position, -1);
            JSONObject task = rows == null ? null : rows.optJSONObject(index);
            if (task == null) return null;
            RemoteViews row = new RemoteViews(context.getPackageName(),
                style != null ? R.layout.widget_task_transparent : R.layout.widget_task);
            if (style != null) {
                int padding = Math.round(6 * context.getResources().getDisplayMetrics().density);
                row.setViewPadding(R.id.task_check, padding, 0, padding, 0);
            }
            boolean done = task.optBoolean("completed");
            String priority = task.optString("priority");
            String date = task.optString("deadline");
            int infoColor = !done && "high".equals(priority) ? 0xFFAA3029 : 0xFF52635B;
            long days = remaining(date);
            if (!done && days != Long.MAX_VALUE) {
                String status = days == 0 ? localized.getString(R.string.task_today)
                    : localized.getString(days < 0 ? R.string.task_overdue : R.string.task_remaining, Math.abs(days));
                date = status + " · " + date;
                if (days <= 3) infoColor = days < 0 ? 0xFFA11620 : 0xFF8B4700;
            }
            int indent = flat ? 0 : Math.min(4, task.optInt("depth")) * 9;
            row.setViewPadding(R.id.task_row, Math.round(indent * context.getResources().getDisplayMetrics().density), 0, 0, 0);
            if (style != null) row.setImageViewBitmap(R.id.task_check, style.checkbox(done));
            else row.setImageViewResource(R.id.task_check, done ? R.drawable.widget_checked : R.drawable.widget_check);
            int flags = done ? Paint.STRIKE_THRU_TEXT_FLAG : 0;
            String marker = task.optString("marker");
            String info = marker.isEmpty() || date.isEmpty() ? marker + date : marker + " · " + date;
            if (parents != null && parents[index] >= 0) {
                String trail = "";
                for (int i = parents[index]; i >= 0; i = parents[i]) {
                    String label = rows.optJSONObject(i).optString("text");
                    trail = trail.isEmpty() ? label : label + " › " + trail;
                }
                info = info.isEmpty() ? trail : info + " · " + trail;
            }
            row.setViewVisibility(R.id.task_info_slot, info.isEmpty() ? View.GONE : View.VISIBLE);
            if (style != null) {
                style.draw(row, R.id.task_text_slot, task.optString("text"), size, flat ? 4 : 2, flags, style.ink);
                if (!info.isEmpty()) {
                    int accent = style.outline == android.graphics.Color.WHITE ? 0xFF9D2600 : 0xFFFFD18B;
                    style.draw(row, R.id.task_info_slot, info, flat ? 13 : 11, flat ? 3 : 0, Paint.FAKE_BOLD_TEXT_FLAG,
                        infoColor == 0xFF52635B ? style.ink : accent);
                }
            } else {
                row.setTextViewText(R.id.task_text, task.optString("text"));
                row.setTextViewTextSize(R.id.task_text, android.util.TypedValue.COMPLEX_UNIT_SP, size);
                row.setInt(R.id.task_text, "setMaxLines", flat ? 4 : 2);
                row.setTextViewTextSize(R.id.task_info, android.util.TypedValue.COMPLEX_UNIT_SP, flat ? 13 : 12);
                row.setInt(R.id.task_info, "setMaxLines", 3);
                row.setTextColor(R.id.task_text, done ? 0xFF60716B : 0xFF142F29);
                row.setInt(R.id.task_text, "setPaintFlags", Paint.ANTI_ALIAS_FLAG | flags);
                row.setTextViewText(R.id.task_info, info);
                row.setTextColor(R.id.task_info, infoColor);
            }
            Intent edit = new Intent().putExtra("index", index).putExtra("version", version)
                .putExtra("completed", done);
            row.setOnClickFillInIntent(R.id.task_body, edit);
            row.setOnClickFillInIntent(R.id.task_check, new Intent(edit).putExtra("toggle", true));
            return row;
        }
    }
}
