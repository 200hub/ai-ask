package com.hai.aiask.android;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobParameters;
import android.app.job.JobService;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.system.Os;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.URL;
import java.security.MessageDigest;
import javax.net.ssl.HttpsURLConnection;

/** 单一系统任务持有下载，主窗口退到后台或离开设置页均不影响下载。 */
public final class UpdateDownloadService extends JobService {
    static final int ID = 852;
    private static final String CHANNEL = "app-updates";
    private static final String MIRROR = "https://gh-proxy.com/";
    private static final String ROOT = "https://github.com/200hub/ai-ask/releases/download/";
    private Thread worker;

    @Override public boolean onStartJob(JobParameters params) {
        worker = new Thread(() -> {
            File part = null;
            try {
                PersistableBundle data = params.getExtras();
                String version = data.getString("version");
                String tag = Uri.encode(version);
                String url = ROOT + "v" + tag + "/ai-ask-android-" + tag + ".apk";
                File ready = UpdatePackage.ready(this);
                File folder = ready.getParentFile();
                if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("Update directory unavailable");
                part = File.createTempFile("update-", ".apk", folder.getParentFile());
                try {
                    download(url, data, part, true);
                } catch (IOException primaryFailure) {
                    if (Thread.currentThread().isInterrupted()) return;
                    Log.i("AppUpdates", "Retrying Android update via backup");
                    download(MIRROR + url, data, part, false);
                }
                if (Thread.currentThread().isInterrupted()) return;
                // 仅原子替换已验证的文件，系统安装器始终看不到半包。
                synchronized (UpdatePackage.class) {
                    if (Thread.currentThread().isInterrupted()) return;
                    Os.rename(part.getPath(), ready.getPath());
                }
                notifyReady(data);
            } catch (Exception error) {
                Log.w("AppUpdates", "Android update failed: " + error.getClass().getSimpleName());
            } finally {
                if (part != null) part.delete();
                Thread completed = Thread.currentThread();
                new Handler(Looper.getMainLooper()).post(() -> {
                    if (worker == completed) {
                        worker = null;
                        jobFinished(params, false);
                    }
                });
            }
        }, "apk-download");
        worker.start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        if (worker != null) worker.interrupt();
        worker = null;
        // 系统因网络约束或执行配额中断时，交还系统重新调度。
        return true;
    }

    private void download(String url, PersistableBundle data, File part, boolean primary) throws IOException {
        long start = SystemClock.elapsedRealtime();
        long window = start;
        int received = 0;
        int previous = 0;
        int size = data.getInt("size");
        MessageDigest digest = UpdatePackage.sha256();
        HttpsURLConnection connection = open(new URL(url), primary);
        try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(part)) {
            byte[] buffer = new byte[32768];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (Thread.currentThread().isInterrupted() || count > size - received)
                    throw new IOException("Cancelled or oversized Android update");
                output.write(buffer, 0, count);
                digest.update(buffer, 0, count);
                received += count;
                long now = SystemClock.elapsedRealtime();
                if (now - start >= 300_000) throw new InterruptedIOException("Download timed out");
                if (primary && now - window >= 10_000) {
                    if (received < size && (received - previous) * 1000L < (now - window) * 65536L)
                        throw new InterruptedIOException("Slow primary download");
                    previous = received;
                    window = now;
                }
            }
        } finally {
            connection.disconnect();
        }
        if (received != size || !UpdatePackage.hex(digest.digest()).equals(data.getString("sha256"))
                || !UpdatePackage.verify(this, part).equals(data.getString("version")))
            throw new IOException("Android update verification failed");
    }

    /** GitHub 的临时下载链接仅在当前请求内使用，切换线路时从固定发布路径重新开始。 */
    private static HttpsURLConnection open(URL url, boolean primary) throws IOException {
        for (int hop = 0; hop < 5; hop++) {
            if (!"https".equals(url.getProtocol()) || url.getUserInfo() != null || url.getPort() != -1
                    || !(url.getHost().equals("github.com") || url.getHost().equals("release-assets.githubusercontent.com")
                    || url.getHost().equals("objects.githubusercontent.com") || (!primary && url.getHost().equals("gh-proxy.com"))))
                throw new IOException("Unexpected update redirect");
            HttpsURLConnection connection = (HttpsURLConnection) url.openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(primary ? 6000 : 15000);
            connection.setReadTimeout(primary ? 8000 : 20000);
            connection.setUseCaches(false);
            connection.setRequestProperty("Accept-Encoding", "identity");
            try {
                int status = connection.getResponseCode();
                if (status == 200) return connection;
                String location = connection.getHeaderField("Location");
                if (status < 300 || status >= 400 || location == null)
                    throw new IOException("Android update unavailable");
                url = new URL(url, location);
            } catch (IOException failure) {
                connection.disconnect();
                throw failure;
            }
            connection.disconnect();
        }
        throw new IOException("Too many update redirects");
    }

    private void notifyReady(PersistableBundle data) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled() || AppUpdatesPlugin.foreground) return;
        if (Build.VERSION.SDK_INT >= 26)
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, data.getString("title"), NotificationManager.IMPORTANCE_DEFAULT));
        PendingIntent open = PendingIntent.getActivity(this, ID, new Intent(this, MainActivity.class),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        manager.notify(ID, new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download_done).setContentTitle(data.getString("title"))
            .setContentText(data.getString("message")).setContentIntent(open).setAutoCancel(true).build());
    }
}
