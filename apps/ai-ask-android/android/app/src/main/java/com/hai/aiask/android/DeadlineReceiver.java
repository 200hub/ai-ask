package com.hai.aiask.android;

import android.app.AlarmManager;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import java.util.Calendar;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** 截止日期按本地日历解释。只安排下一次唤醒，触发时从当前账号最新快照重新计算。 */
public class DeadlineReceiver extends BroadcastReceiver {
    private static final int ID = 843;
    private static final String CHANNEL = "task-deadlines";

    @Override
    public void onReceive(Context context, Intent intent) {
        refresh(context);
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, NoteWidgetProvider.class));
        // 短清单以内联 RemoteViews 提交，跨天后也必须重建筛选和空状态。
        if (ids.length > 0) new NoteWidgetProvider().onUpdate(context, manager, ids);
    }

    static synchronized boolean refresh(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        Context localized = NoteWidgetProvider.localized(context);
        String title = localized.getString(R.string.due_today);
        boolean enabled = manager.areNotificationsEnabled();
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, title, NotificationManager.IMPORTANCE_DEFAULT));
            enabled &= manager.getNotificationChannel(CHANNEL).getImportance() != NotificationManager.IMPORTANCE_NONE;
        }
        Calendar now = Calendar.getInstance();
        String today = String.format(Locale.ROOT, "%04d-%02d-%02d", now.get(Calendar.YEAR),
            now.get(Calendar.MONTH) + 1, now.get(Calendar.DAY_OF_MONTH));
        String next = null;
        JSONArray notes = NoteWidgetProvider.notes(context);
        boolean hasDates = false;
        int count = 0;
        String first = "";
        int signature = NoteWidgetProvider.owner(context).hashCode();
        for (int i = 0; i < notes.length(); i++) {
            JSONObject note = notes.optJSONObject(i);
            JSONArray tasks = note == null ? null : note.optJSONArray("tasks");
            if (tasks == null) continue;
            for (int k = 0; k < tasks.length(); k++) {
                JSONObject task = tasks.optJSONObject(k);
                if (task == null || task.optBoolean("completed")) continue;
                String date = task.optString("deadline", "");
                if (!date.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) continue;
                hasDates = true;
                if (date.compareTo(today) < 0) continue;
                if (date.equals(today) && now.get(Calendar.HOUR_OF_DAY) >= 9) {
                    if (count++ == 0) first = task.optString("text");
                    signature = 31 * signature + (note.optString("id") + task.optString("text")).hashCode();
                } else if (next == null || date.compareTo(next) < 0) {
                    next = date;
                }
            }
        }

        var prefs = context.getSharedPreferences("note-widgets", Context.MODE_PRIVATE);
        String key = today + "/" + signature + "/" + count;
        if (!enabled || count == 0) {
            manager.cancel(ID);
            prefs.edit().remove("due").apply();
        } else if (!key.equals(prefs.getString("due", null))) {
            PendingIntent open = PendingIntent.getActivity(context, ID,
                new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            manager.notify(ID, new NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.widget_checked).setContentTitle(title + " · " + count)
                .setContentText(first).setContentIntent(open).setAutoCancel(true)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setOnlyAlertOnce(true).build());
            prefs.edit().putString("due", key).apply();
        }

        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        PendingIntent wake = PendingIntent.getBroadcast(context, ID, new Intent(context, DeadlineReceiver.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        // 小组件跨日只需在设备唤醒后更新，避免为倒计时额外唤醒手机。
        PendingIntent rollover = PendingIntent.getBroadcast(context, ID + 1, new Intent(context, DeadlineReceiver.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        if (hasDates && count == 0 && AppWidgetManager.getInstance(context)
                .getAppWidgetIds(new ComponentName(context, NoteWidgetProvider.class)).length > 0) {
            Calendar midnight = (Calendar) now.clone();
            midnight.add(Calendar.DAY_OF_MONTH, 1);
            midnight.set(Calendar.HOUR_OF_DAY, 0);
            midnight.set(Calendar.MINUTE, 0);
            midnight.set(Calendar.SECOND, 0);
            alarms.set(AlarmManager.RTC, midnight.getTimeInMillis(), rollover);
        } else {
            alarms.cancel(rollover);
        }
        if (next == null && count == 0) {
            alarms.cancel(wake);
        } else {
            Calendar trigger = Calendar.getInstance();
            trigger.set(Calendar.MILLISECOND, 0);
            if (count > 0) {
                // 跨日撤下昨天的通知，再安排下一次到期提醒。
                trigger.add(Calendar.DAY_OF_MONTH, 1);
                trigger.set(Calendar.HOUR_OF_DAY, 0);
                trigger.set(Calendar.MINUTE, 0);
                trigger.set(Calendar.SECOND, 0);
            } else {
                trigger.set(Integer.parseInt(next.substring(0, 4)), Integer.parseInt(next.substring(5, 7)) - 1,
                    Integer.parseInt(next.substring(8)), 9, 0, 0);
            }
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger.getTimeInMillis(), wake);
        }
        return enabled;
    }
}
