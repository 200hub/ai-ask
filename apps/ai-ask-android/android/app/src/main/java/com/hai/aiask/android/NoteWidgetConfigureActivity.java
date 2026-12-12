package com.hai.aiask.android;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProviderInfo;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import org.json.JSONArray;
import org.json.JSONObject;

/** 启动器添加或重新配置组件时，只需点选一张已有便签。 */
public class NoteWidgetConfigureActivity extends AppCompatActivity {
    @Override
    protected void attachBaseContext(Context base) {
        super.attachBaseContext(NoteWidgetProvider.localized(base));
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        int widget = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        Intent result = new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget);
        setResult(RESULT_CANCELED, result);
        AppWidgetProviderInfo info = AppWidgetManager.getInstance(this).getAppWidgetInfo(widget);
        if (info == null || !new ComponentName(this, NoteWidgetProvider.class).equals(info.provider)) {
            finish();
            return;
        }
        String owner = NoteWidgetProvider.owner(this);
        JSONArray notes = NoteWidgetProvider.notes(this);
        AlertDialog.Builder picker = new AlertDialog.Builder(this)
            .setTitle(R.string.widget_choose)
            .setNegativeButton(android.R.string.cancel, (dialog, which) -> finish())
            .setOnCancelListener(dialog -> finish());
        if (notes.length() == 0) {
            picker.setMessage(R.string.widget_empty)
                .setPositiveButton(R.string.app_name, (dialog, which) -> {
                    startActivity(new Intent(this, MainActivity.class));
                    finish();
                });
        } else {
            String[] labels = new String[notes.length()];
            for (int i = 0; i < labels.length; i++) {
                JSONObject note = notes.optJSONObject(i);
                String title = note.optString("title");
                if (title.trim().isEmpty()) title = note.optString("text").split("\n", 2)[0];
                if (title.trim().isEmpty()) title = getString(R.string.widget_blank);
                labels[i] = NoteWidgetProvider.kindLabel(this, note) + "   ·   " + title;
            }
            picker.setItems(labels, (dialog, index) -> {
                String id = notes.optJSONObject(index).optString("id");
                if (NoteWidgetProvider.select(this, widget, owner, id)) setResult(RESULT_OK, result);
                finish();
            });
        }
        picker.show();
    }
}
