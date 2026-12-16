package com.hai.aiask.android;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Path;
import android.graphics.Paint;
import android.util.TypedValue;
import android.view.View;
import android.widget.RemoteViews;
import org.json.JSONObject;

/** 透明模式在启动器内用原生文字叠出描边，保留字体缩放、换行和无障碍朗读。 */
final class WidgetLettering {
    private static final int[] EDGES = {
        R.id.edge_top, R.id.edge_bottom, R.id.edge_left, R.id.edge_right
    };
    final int ink;
    final int outline;
    final int border;

    WidgetLettering(JSONObject note) {
        JSONObject style = note.optJSONObject("widgetStyle");
        if (style == null) style = new JSONObject();
        String hex = style.optString("ink");
        ink = hex.matches("#[0-9a-fA-F]{6}") ? Color.parseColor(hex) : Color.WHITE;
        outline = switch (style.optString("outline")) {
            case "none" -> Color.TRANSPARENT;
            case "white" -> Color.WHITE;
            default -> Color.BLACK;
        };
        border = switch (style.optString("border")) {
            case "white" -> R.drawable.widget_border_white;
            case "black" -> R.drawable.widget_border_black;
            default -> 0;
        };
    }

    // 小图标只画线条，不给控件铺底色。每种样式复用已生成的勾选框。
    private Bitmap checked;
    private Bitmap unchecked;

    Bitmap checkbox(boolean done) {
        if (done && checked != null) return checked;
        if (!done && unchecked != null) return unchecked;
        Path path = new Path();
        path.addRoundRect(3, 3, 21, 21, 4, 4, Path.Direction.CW);
        if (done) {
            path.moveTo(7, 12);
            path.lineTo(11, 16);
            path.lineTo(17, 8);
            checked = icon(path);
            return checked;
        }
        unchecked = icon(path);
        return unchecked;
    }

    void controls(RemoteViews views) {
        Path sort = new Path();
        for (int i = 0; i < 3; i++) {
            sort.moveTo(4, 6 + i * 6);
            sort.lineTo(20 - i * 5, 6 + i * 6);
        }
        Path add = new Path();
        add.moveTo(12, 5);
        add.lineTo(12, 19);
        add.moveTo(5, 12);
        add.lineTo(19, 12);
        views.setImageViewBitmap(R.id.widget_sort, icon(sort));
        views.setImageViewBitmap(R.id.widget_add, icon(add));
    }

    static Bitmap refreshIcon(WidgetLettering style) {
        Path refresh = new Path();
        refresh.addArc(4, 4, 20, 20, 0, 320);
        refresh.lineTo(19, 7);
        refresh.moveTo(19, 2);
        refresh.lineTo(19, 7);
        refresh.lineTo(14, 7);
        return style == null ? icon(refresh, 0xFF245245, Color.TRANSPARENT) : style.icon(refresh);
    }

    private Bitmap icon(Path path) {
        return icon(path, ink, outline);
    }

    private static Bitmap icon(Path path, int ink, int outline) {
        Bitmap image = Bitmap.createBitmap(72, 72, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(image);
        canvas.scale(3, 3);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeJoin(Paint.Join.ROUND);
        if (outline != Color.TRANSPARENT) {
            paint.setStrokeWidth(4);
            paint.setColor(outline);
            canvas.drawPath(path, paint);
        }
        paint.setStrokeWidth(2);
        paint.setColor(ink);
        canvas.drawPath(path, paint);
        return image;
    }

    void draw(RemoteViews parent, int slot, String text, int size, int lines, int flags, int color) {
        RemoteViews label = new RemoteViews(parent.getPackage(), R.layout.widget_lettering);
        for (int edge : EDGES) {
            if (outline == Color.TRANSPARENT) label.setViewVisibility(edge, View.GONE);
            else paint(label, edge, text, size, lines, flags, outline);
        }
        paint(label, R.id.lettering, text, size, lines, flags, color);
        parent.removeAllViews(slot);
        parent.addView(slot, label);
    }

    private static void paint(RemoteViews label, int id, String text, int size, int lines, int flags, int color) {
        label.setTextViewText(id, text);
        label.setTextColor(id, color);
        label.setTextViewTextSize(id, TypedValue.COMPLEX_UNIT_SP, size);
        label.setInt(id, "setPaintFlags", Paint.ANTI_ALIAS_FLAG | flags);
        if (lines > 0) label.setInt(id, "setMaxLines", lines);
    }
}
