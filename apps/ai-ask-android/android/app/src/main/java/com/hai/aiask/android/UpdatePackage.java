package com.hai.aiask.android;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import androidx.core.content.pm.PackageInfoCompat;
import java.io.File;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** 仅正式签名的应用可以接收同一发布者、同一包名且构建号更大的 APK。 */
final class UpdatePackage {
    private static final int SIGNATURE_FLAGS = Build.VERSION.SDK_INT >= 28
        ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;

    static File ready(Context context) {
        return new File(context.getCacheDir(), "updates/ready/release.apk");
    }

    static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    static String hex(byte[] data) {
        StringBuilder result = new StringBuilder(data.length * 2);
        for (byte value : data)
            result.append(Character.forDigit((value >> 4) & 15, 16)).append(Character.forDigit(value & 15, 16));
        return result.toString();
    }

    private static boolean signed(Context context, PackageInfo info) {
        Signature[] signers = Build.VERSION.SDK_INT >= 28
            ? (info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners()) : info.signatures;
        return signers != null && signers.length == 1 && context.getString(R.string.update_certificate)
            .equals(hex(sha256().digest(signers[0].toByteArray())));
    }

    static boolean enabled(Context context) {
        try {
            return signed(context, context.getPackageManager().getPackageInfo(context.getPackageName(), SIGNATURE_FLAGS));
        } catch (PackageManager.NameNotFoundException error) {
            return false;
        }
    }

    /** 下载完成、恢复缓存和打开系统安装器时均读取 APK 自身的签名与版本。 */
    static String verify(Context context, File file) throws IOException {
        PackageManager manager = context.getPackageManager();
        PackageInfo candidate = manager.getPackageArchiveInfo(file.getPath(), SIGNATURE_FLAGS);
        try {
            PackageInfo installed = manager.getPackageInfo(context.getPackageName(), 0);
            if (candidate == null || candidate.versionName == null
                    || !installed.packageName.equals(candidate.packageName)
                    || PackageInfoCompat.getLongVersionCode(candidate) <= PackageInfoCompat.getLongVersionCode(installed)
                    || !signed(context, candidate))
                throw new IOException("Unexpected Android update package");
            return candidate.versionName;
        } catch (PackageManager.NameNotFoundException error) {
            throw new IOException(error);
        }
    }

    static String cachedVersion(Context context) {
        File file = ready(context);
        if (!file.isFile()) return null;
        try {
            return verify(context, file);
        } catch (IOException | RuntimeException invalid) {
            file.delete();
            return null;
        }
    }
}
