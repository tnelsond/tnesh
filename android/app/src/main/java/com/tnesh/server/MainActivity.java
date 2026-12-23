package com.tnesh.server;

import android.Manifest;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.file.Files;

/** Starts the server and shows the host screen (QR code, lobby, spectator view). */
public class MainActivity extends Activity {
    static final String ACTION_FINISH = "com.tnesh.server.FINISH";

    private WebView web;
    private TextView status;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean loaded = false;
    private long startedAt;

    private final BroadcastReceiver finisher = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { finishAndRemoveTask(); }
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#1b1b2f"));

        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        int pad = dp(8);
        bar.setPadding(dp(12), pad, pad, pad);
        status = new TextView(this);
        status.setTextColor(Color.parseColor("#ffd166"));
        status.setTextSize(14);
        status.setText("Starting server…");
        bar.addView(status, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        Button stop = new Button(this);
        stop.setText("Stop server");
        stop.setOnClickListener(v -> startService(new Intent(this, ServerService.class).setAction(ServerService.ACTION_STOP)));
        bar.addView(stop);
        root.addView(bar);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        web.setBackgroundColor(Color.parseColor("#1b1b2f"));
        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(root);

        IntentFilter f = new IntentFilter(ACTION_FINISH);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(finisher, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(finisher, f);

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);

        Intent svc = new Intent(this, ServerService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc); else startService(svc);
        startedAt = System.currentTimeMillis();
        poll();
    }

    /** Wait for the server to answer, then open the host screen. Keeps the address in the top bar current. */
    private void poll() {
        new Thread(() -> {
            boolean up = false;
            try {
                HttpURLConnection c = (HttpURLConnection) new URL("http://127.0.0.1:" + ServerService.PORT + "/info").openConnection();
                c.setConnectTimeout(800);
                c.setReadTimeout(800);
                up = c.getResponseCode() == 200;
                c.disconnect();
            } catch (Exception ignored) {}
            final boolean isUp = up;
            handler.post(() -> {
                String ip = ServerService.lanIp();
                if (isUp) {
                    status.setText(ip != null ? "Players join at  http://" + ip + ":" + ServerService.PORT + "/" : "No Wi-Fi: join a network or turn on your hotspot");
                    if (!loaded) { loaded = true; web.loadUrl("http://127.0.0.1:" + ServerService.PORT + "/host"); }
                } else if (System.currentTimeMillis() - startedAt > 20000) {
                    status.setText("The server didn't start. Log below.");
                    showLog();
                }
                handler.postDelayed(this::poll, isUp ? 4000 : 700);
            });
        }).start();
    }

    private void showLog() {
        if (loaded) return;
        loaded = true;
        String text = "(no log)";
        try { text = new String(Files.readAllBytes(new File(getFilesDir(), "server.log").toPath())); } catch (Exception ignored) {}
        String html = "<pre style='color:#eee;white-space:pre-wrap;font-size:12px'>" + android.text.Html.escapeHtml(text) + "</pre>";
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    @Override
    public void onBackPressed() {
        moveTaskToBack(true); // the server keeps running; stop it from the button or the notification
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        try { unregisterReceiver(finisher); } catch (Exception ignored) {}
        web.destroy();
        super.onDestroy();
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
