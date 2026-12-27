package com.arquimago.daedalus;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.WebBackForwardList;
import android.webkit.WebHistoryItem;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static boolean isLauncherUrl(String url) {
        return url != null && (url.startsWith("https://localhost") || url.startsWith("file://"));
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            String ua = webView.getSettings().getUserAgentString();
            if (ua != null && !ua.contains("DaedalusMobileApp")) {
                webView.getSettings().setUserAgentString(ua + " DaedalusMobileApp/1.0");
            }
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
