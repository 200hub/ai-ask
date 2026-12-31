package com.hai.aiask.android;

import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.os.Bundle;
import android.widget.ArrayAdapter;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

/** 排序、筛选、字号只绑定本机的这个组件，不改同步的清单和其他组件。 */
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
        String selected = NoteWidgetProvider.selectedId(this, id);
        ScrollView scroll = new ScrollView(this);
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        int unit = Math.round(8 * getResources().getDisplayMetrics().density);
        column.setPadding(3 * unit, unit, 3 * unit, unit);
        scroll.addView(column);
        Spinner filter = choice(column, R.string.widget_filter, R.array.widget_filters, NoteWidgetProvider.filter(this, id));
        Spinner order = choice(column, R.string.widget_order, R.array.widget_sort_modes, NoteWidgetProvider.sort(this, id));
        Spinner size = choice(column, R.string.widget_size, R.array.widget_sizes, NoteWidgetProvider.lettering(this, id));
        new AlertDialog.Builder(this)
            .setTitle(R.string.widget_sort)
            .setView(scroll)
            .setNegativeButton(android.R.string.cancel, (dialog, which) -> finish())
            .setPositiveButton(android.R.string.ok, (dialog, which) -> {
                if (selected.equals(NoteWidgetProvider.selectedId(this, id))) {
                    NoteWidgetProvider.configure(this, id, order.getSelectedItemPosition(),
                        filter.getSelectedItemPosition(), size.getSelectedItemPosition());
                }
                finish();
            })
            .setOnCancelListener(dialog -> finish())
            .show();
    }

    private Spinner choice(LinearLayout column, int label, int entries, int selected) {
        TextView title = new TextView(this);
        title.setText(label);
        column.addView(title);
        Spinner input = new Spinner(this);
        input.setId(android.view.View.generateViewId());
        title.setLabelFor(input.getId());
        ArrayAdapter<CharSequence> values = ArrayAdapter.createFromResource(this, entries, android.R.layout.simple_spinner_item);
        values.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        input.setAdapter(values);
        input.setSelection(selected >= 0 && selected < values.getCount() ? selected : 0);
        column.addView(input, LinearLayout.LayoutParams.MATCH_PARENT, Math.round(52 * getResources().getDisplayMetrics().density));
        return input;
    }
}
