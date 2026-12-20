package com.hai.aiask.android;

import android.app.NotificationManager;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PersistableBundle;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;

/** 主窗口的更新桥。网页不能传入下载地址、文件路径或安装 Intent。 */
@CapacitorPlugin(name = "AppUpdates")
public final class AppUpdatesPlugin extends Plugin {
    static volatile boolean foreground;

    @Override protected void handleOnResume() {
        foreground = true;
        getContext().getSystemService(NotificationManager.class).cancel(UpdateDownloadService.ID);
    }

    @Override protected void handleOnPause() { foreground = false; }

    private JobScheduler scheduler() {
        return getContext().getSystemService(JobScheduler.class);
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        boolean enabled = UpdatePackage.enabled(getContext());
        result.put("enabled", enabled);
        if (enabled) {
            JobInfo job = scheduler().getPendingJob(UpdateDownloadService.ID);
            synchronized (UpdatePackage.class) {
                String ready = UpdatePackage.cachedVersion(getContext());
                if (ready != null) result.put("ready", ready);
            }
            if (job != null) result.put("pending", job.getExtras().getString("version"));
        }
        call.resolve(result);
    }

    @PluginMethod
    public void download(PluginCall call) {
        String version = call.getString("version", "");
        String sha256 = call.getString("sha256", "");
        int size = call.getInt("size", 0);
        if (!UpdatePackage.enabled(getContext()) || version.length() > 128
                || !version.matches("[0-9]+\\.[0-9]+\\.[0-9]+([-+][A-Za-z0-9.+-]+)?")
                || !sha256.matches("[a-f0-9]{64}") || size <= 0 || size > 128 * 1024 * 1024) {
            call.reject("Invalid Android update");
            return;
        }
        JobScheduler jobs = scheduler();
        if (jobs.getPendingJob(UpdateDownloadService.ID) != null) {
            call.reject("Android update in progress");
            return;
        }
        PersistableBundle data = new PersistableBundle();
        data.putString("version", version);
        data.putString("sha256", sha256);
        data.putInt("size", size);
        data.putString("title", call.getString("title", "AI Ask"));
        data.putString("message", call.getString("message", version));
        JobInfo job = new JobInfo.Builder(UpdateDownloadService.ID, new ComponentName(getContext(), UpdateDownloadService.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setExtras(data).build();
        if (jobs.schedule(job) == JobScheduler.RESULT_SUCCESS) call.resolve();
        else call.reject("Could not schedule Android update");
    }

    /** 只能由用户点击发起。授权页返回后保留更新，仍由用户主动打开安装器。 */
    @PluginMethod
    public void install(PluginCall call) {
        var context = getActivity();
        try {
            synchronized (UpdatePackage.class) {
                File apk = UpdatePackage.ready(context);
                if (!UpdatePackage.enabled(context) || !UpdatePackage.verify(context, apk).equals(call.getString("version"))) {
                    call.reject("Invalid Android update");
                    return;
                }
                boolean permission = Build.VERSION.SDK_INT >= 26 && !context.getPackageManager().canRequestPackageInstalls();
                Intent intent;
                if (permission) {
                    intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.getPackageName()));
                } else {
                    Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".updates", apk);
                    intent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                }
                context.startActivity(intent);
                JSObject result = new JSObject();
                result.put("permission", permission);
                call.resolve(result);
            }
        } catch (Exception error) {
            call.reject("Could not start Android update");
        }
    }
}
