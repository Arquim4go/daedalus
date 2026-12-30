package com.arquimago.daedalus;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.WebBackForwardList;
import android.webkit.WebHistoryItem;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.util.Locale;

public class MainActivity extends BridgeActivity {
    private static final int BG_DARK = Color.parseColor("#0C0C0C");
    private static final String CUSTOM_USER_AGENT = "DaedalusMobileApp/1.1.0 (Android; Mobile)";

    private static boolean isLauncherUrl(String url) {
        return url != null && (url.startsWith("https://localhost") || url.startsWith("file://"));
    }

    private static boolean isExternalDownloadUri(Uri uri) {
        if (uri == null) {
            return false;
        }
        String scheme = uri.getScheme();
        if (scheme == null) {
            return false;
        }
        String lowerScheme = scheme.toLowerCase(Locale.ROOT);
        if (!lowerScheme.equals("http") && !lowerScheme.equals("https")) {
            return !lowerScheme.equals("data")
                    && !lowerScheme.equals("blob")
                    && !lowerScheme.equals("about")
                    && !lowerScheme.equals("javascript")
                    && !lowerScheme.equals("file");
        }
        String host = uri.getHost();
        String path = uri.getPath();
        String lowerHost = host != null ? host.toLowerCase(Locale.ROOT) : "";
        String lowerPath = path != null ? path.toLowerCase(Locale.ROOT) : "";
        if (lowerPath.endsWith(".apk")) {
            return true;
        }
        return lowerHost.equals("github.com")
                || lowerHost.endsWith(".github.com")
                || lowerHost.endsWith(".githubusercontent.com");
    }

    private boolean handleNavigationOverride(Uri uri) {
        if (uri == null) {
            return false;
        }
        if (isExternalDownloadUri(uri)) {
            try {
                Intent openIntent = new Intent(Intent.ACTION_VIEW, uri);
                startActivity(openIntent);
            } catch (ActivityNotFoundException ignored) {
            }
            return true;
        }
        // Keep ALL remote tunnel & LAN navigations strictly inside the Daedalus WebView.
        return false;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        if (window != null) {
            window.setStatusBarColor(BG_DARK);
            window.setNavigationBarColor(BG_DARK);
            WindowInsetsControllerCompat controller =
                    WindowCompat.getInsetsController(window, window.getDecorView());
            if (controller != null) {
                controller.setAppearanceLightStatusBars(false);
                controller.setAppearanceLightNavigationBars(false);
            }
        }

        View contentRoot = findViewById(android.R.id.content);
        if (contentRoot != null) {
            contentRoot.setBackgroundColor(BG_DARK);
            ViewCompat.setOnApplyWindowInsetsListener(contentRoot, (view, windowInsets) -> {
                Insets systemBars = windowInsets.getInsets(
                        WindowInsetsCompat.Type.systemBars()
                                | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                int bottomInset = Math.max(systemBars.bottom, ime.bottom);
                view.setPadding(systemBars.left, systemBars.top, systemBars.right, bottomInset);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(contentRoot);
        }

        Bridge activeBridge = getBridge();
        if (activeBridge != null && activeBridge.getWebView() != null) {
            WebView webView = activeBridge.getWebView();
            webView.setBackgroundColor(BG_DARK);
            webView.getSettings().setUserAgentString(CUSTOM_USER_AGENT);
            activeBridge.setWebViewClient(new BridgeWebViewClient(activeBridge) {
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    return handleNavigationOverride(request != null ? request.getUrl() : null);
                }

                @SuppressWarnings("deprecation")
                @Override
                public boolean shouldOverrideUrlLoading(WebView view, String url) {
                    return handleNavigationOverride(url != null ? Uri.parse(url) : null);
                }
            });
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
                != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.CAMERA}, 1001);
        }
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView != null && webView.canGoBack()) {
                    String currentUrl = webView.getUrl();
                    WebBackForwardList list = webView.copyBackForwardList();
                    int prevIdx = list.getCurrentIndex() - 1;
                    WebHistoryItem prevItem = prevIdx >= 0 ? list.getItemAtIndex(prevIdx) : null;
                    String prevUrl = prevItem != null ? prevItem.getUrl() : null;
                    if (!isLauncherUrl(currentUrl) && isLauncherUrl(prevUrl)) {
                        moveTaskToBack(true);
                        return;
                    }
                    webView.goBack();
                } else {
                    moveTaskToBack(true);
                }
            }
        });
    }
}
