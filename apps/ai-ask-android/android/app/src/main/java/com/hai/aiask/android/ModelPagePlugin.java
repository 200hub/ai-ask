package com.hai.aiask.android;

import android.annotation.SuppressLint;
import android.net.Uri;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.coordinatorlayout.widget.CoordinatorLayout;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Objects;

/** 厂商站点使用单独的浏览器配置，永远不在持有原生桥和本机便签的宿主中导航。 */
@CapacitorPlugin(name = "ModelPage")
public class ModelPagePlugin extends Plugin {
    private WebView page;
    private String initialUrl;
    private Boolean translationFocus;
    private String layoutScript;

    /** 仅在翻译视图加载随包发布的样式脚本。模型网页不参与，不接收来自网页的脚本或文本。 */
    private void updateTranslationLayout(WebView view) {
        if (view != page || translationFocus == null) return;
        if (layoutScript == null) {
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                    getContext().getResources().openRawResource(R.raw.translation_layout), StandardCharsets.UTF_8))) {
                StringBuilder source = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) source.append(line).append('\n');
                layoutScript = source.toString();
            } catch (IOException error) {
                return;
            }
        }
        view.evaluateJavascript("(" + layoutScript + ")(" + translationFocus + ")", null);
    }

    private static boolean isWebsite(Uri uri) {
        String scheme = uri.getScheme();
        return ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))
            && uri.getHost() != null && !uri.getHost().isEmpty() && uri.getUserInfo() == null;
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void createPage() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            throw new UnsupportedOperationException("Isolated WebView unavailable");
        }
        page = new WebView(getActivity());
        WebViewCompat.setProfile(page, "model-sites");
        // 首帧之前露出宿主的加载提示，慢网时避免用白屏盖住重试和导航。
        page.setVisibility(View.INVISIBLE);
        WebSettings settings = page.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setDomStorageEnabled(true);
        settings.setJavaScriptEnabled(true);
        page.setWebViewClient(new WebViewClient() {
            private boolean failed;

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !isWebsite(request.getUrl());
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                if (view != page || failed) return;
                updateTranslationLayout(view);
                view.setVisibility(View.VISIBLE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!failed) updateTranslationLayout(view);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (view != page || !request.isForMainFrame()) return;
                failed = true;
                view.setVisibility(View.INVISIBLE);
                JSObject event = new JSObject();
                event.put("url", initialUrl);
                notifyListeners("loadFailed", event);
            }
        });
        ((ViewGroup) bridge.getWebView().getParent()).addView(page);
    }

    @PluginMethod
    public void show(PluginCall call) {
        String url = call.getString("url", "");
        Boolean focus = call.getBoolean("translationFocus");
        double viewport = call.getDouble("viewport", 0.0);
        if (!isWebsite(Uri.parse(url)) || viewport <= 0) {
            call.reject("Invalid model page");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                WebView host = bridge.getWebView();
                double scale = host.getWidth() / viewport;
                int left = Math.max(0, (int) Math.round(scale * call.getDouble("left", 0.0)));
                int top = Math.max(0, (int) Math.round(scale * call.getDouble("top", 0.0)));
                int width = Math.min(host.getWidth() - left, (int) Math.round(scale * call.getDouble("width", 0.0)));
                int height = Math.min(host.getHeight() - top, (int) Math.round(scale * call.getDouble("height", 0.0)));
                if (width <= 0 || height <= 0) {
                    call.reject("Invalid model bounds");
                    return;
                }
                if (page == null) createPage();
                CoordinatorLayout.LayoutParams bounds = new CoordinatorLayout.LayoutParams(width, height);
                bounds.leftMargin = host.getLeft() + left;
                bounds.topMargin = host.getTop() + top;
                page.setLayoutParams(bounds);
                // 键盘、旋转和安全区改变时只调整视口，保留会话及输入。
                if (!url.equals(initialUrl)) {
                    initialUrl = url;
                    translationFocus = focus;
                    page.loadUrl(url);
                } else if (!Objects.equals(translationFocus, focus)) {
                    translationFocus = focus;
                    updateTranslationLayout(page);
                }
                call.resolve();
            } catch (RuntimeException error) {
                destroyPage();
                call.reject("Cannot open isolated model page");
            }
        });
    }

    @PluginMethod
    public void back(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            boolean handled = page != null && page.canGoBack();
            if (handled) page.goBack();
            JSObject result = new JSObject();
            result.put("handled", handled);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void hide(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            destroyPage();
            call.resolve();
        });
    }

    private void destroyPage() {
        if (page == null) return;
        WebView old = page;
        page = null;
        initialUrl = null;
        translationFocus = null;
        if (old.getParent() instanceof ViewGroup parent) parent.removeView(old);
        old.stopLoading();
        old.destroy();
    }

    @Override
    protected void handleOnDestroy() {
        destroyPage();
    }
}
