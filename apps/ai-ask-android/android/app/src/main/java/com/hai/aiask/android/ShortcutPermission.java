package com.hai.aiask.android;

import android.Manifest;
import android.app.Activity;
import android.app.AppOpsManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Process;
import android.provider.Settings;

/** 小米的「桌面快捷方式」由权限管理单独控制，安装时的授权不能代替这个开关。 */
final class ShortcutPermission {
    private static final String SECURITY_CENTER = "com.miui.securitycenter";
    private static final int MIUI_INSTALL_SHORTCUT = 10017;

    private ShortcutPermission() {}

    static boolean isXiaomi() {
        return "Xiaomi".equalsIgnoreCase(Build.MANUFACTURER) || "Xiaomi".equalsIgnoreCase(Build.BRAND)
            || "Redmi".equalsIgnoreCase(Build.BRAND) || "POCO".equalsIgnoreCase(Build.BRAND);
    }

    static boolean confirmed(Context context) {
        if (!isXiaomi()) return false;
        try {
            AppOpsManager ops = context.getSystemService(AppOpsManager.class);
            String app = context.getPackageName();
            int uid = Process.myUid();
            String op = AppOpsManager.permissionToOp(Manifest.permission.INSTALL_SHORTCUT);
            if (op != null) return ops.checkOpNoThrow(op, uid, app) == AppOpsManager.MODE_ALLOWED;
            // 部分小米系统只提供数字操作码。仅查询本应用，接口不可用时交给用户手动确认。
            Object mode = AppOpsManager.class.getMethod("checkOpNoThrow", int.class, int.class, String.class)
                .invoke(ops, MIUI_INSTALL_SHORTCUT, uid, app);
            return Integer.valueOf(AppOpsManager.MODE_ALLOWED).equals(mode);
        } catch (ReflectiveOperationException | RuntimeException unavailable) {
            return false;
        }
    }

    static boolean open(Activity activity) {
        String app = activity.getPackageName();
        if (isXiaomi()) {
            Intent permissions = new Intent("miui.intent.action.APP_PERM_EDITOR")
                .setPackage(SECURITY_CENTER).putExtra("extra_pkgname", app).putExtra("extra_uid", Process.myUid());
            if (start(activity, permissions)) return true;
            // 部分系统只接受显式指定的权限管理页面。
            for (String page : new String[]{"PermissionsEditorActivity", "AppPermissionsEditorActivity"}) {
                Intent explicit = new Intent(permissions)
                    .setClassName(SECURITY_CENTER, "com.miui.permcenter.permissions." + page);
                if (start(activity, explicit)) return true;
            }
        }
        return start(activity, new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", app, null)));
    }

    private static boolean start(Activity activity, Intent intent) {
        try {
            activity.startActivity(intent);
            return true;
        } catch (RuntimeException unavailable) {
            return false;
        }
    }
}
