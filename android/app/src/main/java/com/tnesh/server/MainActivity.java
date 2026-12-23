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
import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.util.List;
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
        ServerService.recordCrashes(this);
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
        status.setText("Tnesh " + BuildConfig.VERSION_NAME + ": starting server…");
        bar.addView(status, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        final Button stop = new Button(this);
        stop.setText("Stop server");
        stop.setOnClickListener(v -> startService(new Intent(this, ServerService.class).setAction(ServerService.ACTION_STOP)));
        bar.addView(stop);
        root.addView(bar);

        web = makeWebView();
        root.addView(web, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        setContentView(root);

        IntentFilter f = new IntentFilter(ACTION_FINISH);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(finisher, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(finisher, f);

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);

        String report = ServerService.started ? null : crashReport();
        if (report != null) {
            reportText = report;
            status.setText("Tnesh crashed last time. Copy this and send it to whoever helps you fix it.");
            stop.setText("Start server");
            stop.setOnClickListener(v -> { stop.setText("Stop server"); stop.setOnClickListener(x -> startService(new Intent(this, ServerService.class).setAction(ServerService.ACTION_STOP))); loaded = false; startServer(); });
            Button copy = new Button(this);
            copy.setText("Copy");
            copy.setOnClickListener(v -> getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Tnesh crash", reportText)));
            bar.addView(copy, 1);
            loaded = true;
            web.loadDataWithBaseURL(null, "<pre style='color:#eee;white-space:pre-wrap;font-size:11px'>" + android.text.Html.escapeHtml(report) + "</pre>", "text/html", "utf-8", null);
        } else {
            startServer();
        }
    }

    private String reportText;

    private void startServer() {
        Intent svc = new Intent(this, ServerService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc); else startService(svc);
        startedAt = System.currentTimeMillis();
        poll();
    }

    /** What went wrong last time, if the app crashed: Java crash file, Android's exit record, and the server log. */
    private String crashReport() {
        StringBuilder r = new StringBuilder();
        File javaCrash = new File(getFilesDir(), "crash.txt");
        if (javaCrash.exists()) {
            r.append("== Java crash ==\n").append(readFile(javaCrash)).append("\n");
            javaCrash.delete();
        }
        if (Build.VERSION.SDK_INT >= 30) {
            ActivityManager am = getSystemService(ActivityManager.class);
            List<ApplicationExitInfo> exits = am.getHistoricalProcessExitReasons(null, 0, 1);
            if (!exits.isEmpty()) {
                ApplicationExitInfo e = exits.get(0);
                int why = e.getReason();
                File seen = new File(getFilesDir(), "exit.seen");
                String key = String.valueOf(e.getTimestamp());
                boolean onPurpose = new File(getFilesDir(), "stopped").delete();
                boolean bad = (!onPurpose && (why == ApplicationExitInfo.REASON_EXIT_SELF || why == ApplicationExitInfo.REASON_SIGNALED)) || why == ApplicationExitInfo.REASON_CRASH || why == ApplicationExitInfo.REASON_CRASH_NATIVE || why == ApplicationExitInfo.REASON_ANR || why == ApplicationExitInfo.REASON_INITIALIZATION_FAILURE;
                if (bad && !key.equals(readFile(seen).trim())) {
                    r.append("== Last exit ==\nreason ").append(why).append(" (1=app exited by itself, 2=killed by a signal, 4=crash, 5=native crash, 6=ANR)\n").append(e.getDescription()).append(", status ").append(e.getStatus()).append("\n");
                    if (why == ApplicationExitInfo.REASON_ANR) r.append(readStream(e)).append("\n");
                    try (java.io.FileOutputStream o = new java.io.FileOutputStream(seen)) { o.write(key.getBytes()); } catch (Exception ignored) {}
                }
            }
        }
        if (r.length() == 0) return null;
        r.append("\n== Android ").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT).append("), ").append(Build.MANUFACTURER).append(" ").append(Build.MODEL).append(", ").append(Build.SUPPORTED_ABIS[0]).append(" ==\n");
        r.append("\n== Server log ==\n").append(readFile(new File(getFilesDir(), "server.log")));
        return r.toString();
    }

    private static String readStream(ApplicationExitInfo e) {
        try (InputStream in = e.getTraceInputStream()) {
            if (in == null) return "";
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192]; int n;
            while ((n = in.read(buf)) > 0 && b.size() < 200000) b.write(buf, 0, n);
            return b.toString();
        } catch (Exception ex) { return ""; }
    }

    private static String readFile(File f) {
        try { return new String(Files.readAllBytes(f.toPath())); } catch (Exception e) { return ""; }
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


    private WebView makeWebView() {
        WebView w = new WebView(this);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        w.setWebViewClient(new WebViewClient() {
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // the 3D host view's renderer died (often out of memory): keep the app and server alive, rebuild the view
                ViewGroup parent = (ViewGroup) view.getParent();
                int idx = parent.indexOfChild(view);
                parent.removeView(view);
                view.destroy();
                web = makeWebView();
                parent.addView(web, idx, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
                status.setText("Host view crashed and was reset. The server is still running.");
                loaded = false;
                return true;
            }
        });
        w.setWebChromeClient(new WebChromeClient());
        w.setBackgroundColor(Color.parseColor("#1b1b2f"));
        return w;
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
