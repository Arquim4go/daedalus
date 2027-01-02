package com.arquimago.daedalus;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebBackForwardList;
import android.webkit.WebHistoryItem;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

public class MainActivity extends BridgeActivity {
    private static final int BG_DARK = Color.parseColor("#0C0C0C");
    private static final String CUSTOM_USER_AGENT = "DaedalusMobileApp/1.1.1 (Android; Mobile)";
    private volatile boolean updateDownloading = false;
    private volatile File pendingInstallApk = null;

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
            webView.addJavascriptInterface(new AppUpdater(webView), "DaedalusUpdater");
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

    @Override
    public void onResume() {
        super.onResume();
        File pending = pendingInstallApk;
        if (pending != null && pending.exists()) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                    || getPackageManager().canRequestPackageInstalls()) {
                pendingInstallApk = null;
                launchApkInstaller(pending);
            }
        }
    }

    private void emitUpdateStatus(WebView webView, String status, String detail) {
        if (webView == null) return;
        String safeDetail = detail == null ? "" : detail.replace("\\", "\\\\").replace("'", "\\'");
        String js = "window.__daedalusUpdateStatus && window.__daedalusUpdateStatus('"
                + status + "', '" + safeDetail + "')";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }

    private void launchApkInstaller(File apkFile) {
        if (apkFile == null || !apkFile.exists()) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getPackageManager().canRequestPackageInstalls()) {
            pendingInstallApk = apkFile;
            Intent permIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getPackageName())
            );
            permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(permIntent);
            return;
        }
        Uri apkUri = FileProvider.getUriForFile(
                this,
                getPackageName() + ".fileprovider",
                apkFile
        );
        Intent installIntent = new Intent(Intent.ACTION_VIEW);
        installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(installIntent);
    }

    private static boolean isAllowedApkUrl(String raw) {
        if (raw == null) return false;
        Uri uri = Uri.parse(raw.trim());
        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
        String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
        String path = uri.getPath() != null ? uri.getPath() : "";
        if (!"https".equals(scheme)) return false;
        if ("github.com".equals(host)) {
            return path.startsWith("/Arquim4go/daedalus/");
        }
        return "objects.githubusercontent.com".equals(host)
                || host.endsWith(".githubusercontent.com");
    }

    private final class AppUpdater {
        private final WebView webView;

        AppUpdater(WebView webView) {
            this.webView = webView;
        }

        @JavascriptInterface
        public void downloadAndInstall(String apkUrl) {
            if (!isAllowedApkUrl(apkUrl) || updateDownloading) {
                if (!isAllowedApkUrl(apkUrl)) {
                    emitUpdateStatus(webView, "error", "URL de atualização inválida.");
                }
                return;
            }
            updateDownloading = true;
            emitUpdateStatus(webView, "progress", "0");
            new Thread(() -> {
                HttpURLConnection conn = null;
                try {
                    String currentUrl = apkUrl.trim();
                    for (int hop = 0; hop < 6; hop++) {
                        URL url = new URL(currentUrl);
                        conn = (HttpURLConnection) url.openConnection();
                        conn.setInstanceFollowRedirects(false);
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(30000);
                        conn.setRequestProperty("User-Agent", CUSTOM_USER_AGENT);
                        int code = conn.getResponseCode();
                        if (code >= 300 && code < 400) {
                            String loc = conn.getHeaderField("Location");
                            conn.disconnect();
                            if (loc == null || loc.isEmpty()) {
                                throw new IllegalStateException("Redirect sem destino");
                            }
                            currentUrl = new URL(url, loc).toString();
                            continue;
                        }
                        break;
                    }
                    if (conn == null || conn.getResponseCode() >= 400) {
                        throw new IllegalStateException("Falha ao baixar APK");
                    }
                    long total = conn.getContentLengthLong();
                    File outFile = new File(getCacheDir(), "daedalus-update.apk");
                    try (InputStream in = conn.getInputStream();
                         FileOutputStream out = new FileOutputStream(outFile)) {
                        byte[] buf = new byte[16384];
                        long readSum = 0;
                        int lastPct = -1;
                        int n;
                        while ((n = in.read(buf)) != -1) {
                            out.write(buf, 0, n);
                            readSum += n;
                            if (total > 0) {
                                int pct = (int) Math.min(100, (readSum * 100) / total);
                                if (pct != lastPct) {
                                    lastPct = pct;
                                    emitUpdateStatus(webView, "progress", String.valueOf(pct));
                                }
                            }
                        }
                    }
                    emitUpdateStatus(webView, "installing", "");
                    runOnUiThread(() -> launchApkInstaller(outFile));
                } catch (Exception err) {
                    emitUpdateStatus(webView, "error", err.getMessage());
                } finally {
                    if (conn != null) conn.disconnect();
                    updateDownloading = false;
                }
            }).start();
        }
    }
}
