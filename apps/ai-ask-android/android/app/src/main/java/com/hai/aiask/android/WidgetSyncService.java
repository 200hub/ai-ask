package com.hai.aiask.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;

/** 保持已有的同步订阅和写入队列存活，不在原生层复制登录凭据或启动另一套同步。 */
public class WidgetSyncService extends Service {
    private static final String CHANNEL = "note-sync";
    static volatile Runnable onTimeout;
    static volatile Runnable onTick;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable pulse = new Runnable() {
        @Override public void run() {
            Runnable callback = onTick;
            if (callback != null) callback.run();
            handler.postDelayed(this, 5_000);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        handler.postDelayed(pulse, 5_000);
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacks(pulse);
        super.onDestroy();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        Context labels = NoteWidgetProvider.localized(this);
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(CHANNEL, labels.getString(R.string.widget_sync), NotificationManager.IMPORTANCE_LOW));
        }
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification notice = new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.widget_sync)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(labels.getString(R.string.widget_sync))
            .setContentIntent(open)
            .setOngoing(true)
            .setSilent(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build();
        startForeground(842, notice);
        return START_NOT_STICKY;
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        stopSelf();
        Runnable callback = onTimeout;
        if (callback != null) callback.run();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
