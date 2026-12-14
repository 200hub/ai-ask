package com.hai.aiask.android;

import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Paint;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;
import java.util.Calendar;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;

/** 一次只构造屏幕需要的行，点击携带原序号和版本，正文仍由工作区读取。 */
public class WidgetTasksService extends RemoteViewsService {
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
        private long version;
        private Context localized;
        private long today;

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
        @Override public int getCount() { return rows == null ? 0 : rows.length(); }
        @Override public int getViewTypeCount() { return 1; }
        @Override public RemoteViews getLoadingView() { return null; }
        @Override public long getItemId(int position) { return position; }
        @Override public boolean hasStableIds() { return false; }

        @Override
        public void onDataSetChanged() {
            localized = NoteWidgetProvider.localized(context);
            Calendar now = Calendar.getInstance();
            today = ordinal(now.get(Calendar.YEAR), now.get(Calendar.MONTH), now.get(Calendar.DAY_OF_MONTH));
            JSONObject note = NoteWidgetProvider.selected(context, widget);
            rows = note == null ? null : note.optJSONArray("tasks");
            version = note == null ? -1 : note.optLong("version");
            int mode = NoteWidgetProvider.sort(context, widget);
            order = mode == 0 || note == null ? null : note.optJSONArray(mode == 1 ? "priority" : "deadline");
        }

        @Override
        public RemoteViews getViewAt(int position) {
            int index = order == null ? position : order.optInt(position, -1);
            JSONObject task = rows == null ? null : rows.optJSONObject(index);
            if (task == null) return null;
            RemoteViews row = new RemoteViews(context.getPackageName(), R.layout.widget_task);
            boolean done = task.optBoolean("completed");
            String priority = task.optString("priority");
            String date = task.optString("deadline");
            int infoColor = !done && "high".equals(priority) ? 0xFFAA3029 : 0xFF52635B;
            if (!done && date.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
                long days = ordinal(Integer.parseInt(date.substring(0, 4)), Integer.parseInt(date.substring(5, 7)) - 1,
                    Integer.parseInt(date.substring(8))) - today;
                String status = days == 0 ? localized.getString(R.string.task_today)
                    : localized.getString(days < 0 ? R.string.task_overdue : R.string.task_remaining, Math.abs(days));
                date = status + " · " + date;
                if (days <= 3) infoColor = days < 0 ? 0xFFA11620 : 0xFF8B4700;
            }
            int indent = Math.min(4, task.optInt("depth")) * 9;
            row.setViewPadding(R.id.task_row, Math.round(indent * context.getResources().getDisplayMetrics().density), 0, 0, 0);
            row.setImageViewResource(R.id.task_check, done ? R.drawable.widget_checked : R.drawable.widget_check);
            row.setTextViewText(R.id.task_text, task.optString("text"));
            row.setTextColor(R.id.task_text, done ? 0xFF60716B : 0xFF142F29);
            row.setInt(R.id.task_text, "setPaintFlags", Paint.ANTI_ALIAS_FLAG | (done ? Paint.STRIKE_THRU_TEXT_FLAG : 0));
            String marker = task.optString("marker");
            row.setViewVisibility(R.id.task_info, marker.isEmpty() && date.isEmpty() ? View.GONE : View.VISIBLE);
            row.setTextViewText(R.id.task_info, marker.isEmpty() || date.isEmpty() ? marker + date : marker + " · " + date);
            row.setTextColor(R.id.task_info, infoColor);
            Intent edit = new Intent().putExtra("index", index).putExtra("version", version);
            row.setOnClickFillInIntent(R.id.task_body, edit);
            row.setOnClickFillInIntent(R.id.task_check, new Intent(edit).putExtra("toggle", true));
            return row;
        }
    }
}
