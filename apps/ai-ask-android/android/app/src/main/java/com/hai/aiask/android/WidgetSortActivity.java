package com.hai.aiask.android;

import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.os.Bundle;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

/** 排序只绑定本机的这个组件，不改同步的清单和其他组件。 */
public class WidgetSortActivity extends AppCompatActivity {
    @Override
    protected void attachBaseContext(Context base) {
        super.attachBaseContext(NoteWidgetProvider.localized(base));
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        int id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1);
        if (NoteWidgetProvider.selected(this, id) == null) {
            finish();
            return;
        }
        String[] modes = getResources().getStringArray(R.array.widget_sort_modes);
        new AlertDialog.Builder(this)
            .setTitle(R.string.widget_sort)
            .setSingleChoiceItems(modes, NoteWidgetProvider.sort(this, id), (dialog, position) -> {
                NoteWidgetProvider.sort(this, id, position);
                finish();
            })
            .setOnCancelListener(dialog -> finish())
            .show();
    }
}
