package com.hai.aiask.android;

import android.system.Os;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/** 工作区只存于应用私有目录。切换提交位置前必须写完并校验同一版本的两份数据。 */
@CapacitorPlugin(name = "WorkspaceStorage")
public final class WorkspaceStoragePlugin extends Plugin {
    private static final Object LOCK = new Object();

    private File directory() throws IOException {
        File dir = new File(getContext().getNoBackupFilesDir(), "workspace-v1");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Workspace directory unavailable");
        return dir;
    }

    private static byte[] bytes(File file) throws IOException {
        try (FileInputStream input = new FileInputStream(file);
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[16384];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            return output.toByteArray();
        }
    }

    private static String digest(byte[] data) throws Exception {
        return Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(data), Base64.NO_WRAP);
    }

    private static void write(File file, byte[] data) throws IOException {
        try (FileOutputStream output = new FileOutputStream(file)) {
            output.write(data);
            output.getFD().sync();
        }
    }

    private static byte[] verify(File file, String expected) throws Exception {
        byte[] data = bytes(file);
        if (!expected.equals(digest(data))) throw new IOException("Workspace checksum mismatch");
        return data;
    }

    private static void publish(File dir, String pointer) throws Exception {
        File pending = new File(dir, "pending");
        write(pending, pointer.getBytes(StandardCharsets.US_ASCII));
        Os.rename(pending.getPath(), new File(dir, "current").getPath());
    }

    private static String current(File dir) throws Exception {
        File file = new File(dir, "current");
        if (!file.exists()) {
            // 已有数据却丢失指针时禁止猜测版本，防止读回过期账号数据。
            if (new File(dir, "a").exists() || new File(dir, "b").exists()
                    || new File(dir, "a.mirror").exists() || new File(dir, "b.mirror").exists()) {
                throw new IOException("Missing workspace pointer");
            }
            publish(dir, "empty");
        }
        String value = new String(bytes(file), StandardCharsets.US_ASCII);
        if (!value.equals("empty") && !value.matches("[ab]:[A-Za-z0-9+/]{43}=")) {
            throw new IOException("Invalid workspace pointer");
        }
        return value;
    }

    @PluginMethod
    public void read(PluginCall call) {
        try {
            JSObject result = new JSObject();
            synchronized (LOCK) {
                File dir = directory();
                String pointer = current(dir);
                if (!pointer.equals("empty")) {
                    String slot = pointer.substring(0, 1);
                    String expected = pointer.substring(2);
                    File primary = new File(dir, slot);
                    byte[] data;
                    try {
                        data = verify(primary, expected);
                    } catch (IOException damaged) {
                        data = verify(new File(dir, slot + ".mirror"), expected);
                        // 副本已校验。即使没有空间修复主文件，也允许用户读取。
                        try { write(primary, data); } catch (IOException ignored) {}
                    }
                    result.put("data", new String(data, StandardCharsets.UTF_8));
                }
            }
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Cannot read workspace");
        }
    }

    @PluginMethod
    public void save(PluginCall call) {
        String json = call.getString("data");
        if (json == null || json.isEmpty()) {
            call.reject("Missing workspace");
            return;
        }
        try {
            synchronized (LOCK) {
                File dir = directory();
                String slot = current(dir).startsWith("a:") ? "b" : "a";
                byte[] data = json.getBytes(StandardCharsets.UTF_8);
                String expected = digest(data);
                for (String name : new String[] { slot, slot + ".mirror" }) {
                    File file = new File(dir, name);
                    write(file, data);
                    verify(file, expected);
                }
                publish(dir, slot + ":" + expected);
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Cannot commit workspace");
        }
    }
}
