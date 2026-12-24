package com.tnesh.server;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.text.InputType;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.file.Files;
import java.io.FileOutputStream;
import java.util.List;
import org.json.JSONObject;

/**
 * The server's control screen: status, join address, QR code, and buttons to play in the browser.
 * No game rendering happens here; the server runs in {@link ServerService} and keeps going after this screen closes.
 */
public class MainActivity extends Activity {
    static final String ACTION_FINISH = "com.tnesh.server.FINISH";
    private static final String LOCAL = "http://127.0.0.1:" + ServerService.PORT + "/";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private TextView status, address, log, tlsStatus;
    private EditText domainIn, tokenIn;
    private ImageView qr;
    private Button playBtn, shareBtn, batteryBtn, stopBtn, copyBtn;
    private String joinUrl = null, qrFor = null;
    private long startedAt;
    private boolean serverStarted = false;

    private final BroadcastReceiver finisher = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { finishAndRemoveTask(); }
    };

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        ServerService.recordCrashes(this);
        buildUi();

        IntentFilter f = new IntentFilter(ACTION_FINISH);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(finisher, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(finisher, f);

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);

        String report = ServerService.started ? null : crashReport();
        if (report != null) showCrash(report);
        else startServer();
    }

    // ---------- layout: one vertical column that scrolls, so it fits portrait (and landscape) ----------
    private void buildUi() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(Color.parseColor("#1b1b2f"));
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER_HORIZONTAL);
        col.setPadding(dp(20), dp(28), dp(20), dp(28));
        scroll.addView(col, new ScrollView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView logo = text("TNE\u25B2SH", 40, "#ffd166");
        logo.setTypeface(Typeface.DEFAULT_BOLD);
        logo.setShadowLayer(1, dp(3), dp(3), Color.parseColor("#ef476f"));
        col.addView(logo);
        TextView ver = text("server " + BuildConfig.VERSION_NAME, 12, "#8888aa");
        col.addView(ver);

        status = text("Starting server\u2026", 16, "#06d6a0");
        status.setPadding(0, dp(18), 0, dp(6));
        col.addView(status);

        qr = new ImageView(this);
        qr.setAdjustViewBounds(true);
        qr.setVisibility(View.GONE);
        LinearLayout.LayoutParams qp = new LinearLayout.LayoutParams(dp(240), dp(240));
        qp.topMargin = dp(10);
        col.addView(qr, qp);

        address = text("", 18, "#ffffff");
        address.setTextIsSelectable(true);
        address.setPadding(0, dp(12), 0, dp(4));
        col.addView(address);
        TextView hint = text("Other phones: scan the code or open the address. They need the same Wi-Fi, or this phone's hotspot. It's HTTPS so tilt controls work: the first time, the browser warns about the certificate. Tap Advanced, then continue.", 13, "#aaaacc");
        hint.setPadding(0, 0, 0, dp(16));
        col.addView(hint);

        playBtn = button("\u25B6  Play on this phone", "#06d6a0", "#1b1b2f");
        playBtn.setOnClickListener(v -> open(LOCAL)); // http://127.0.0.1 counts as a secure page, so tilt controls work here with no certificate warning
        col.addView(playBtn, wide());
        shareBtn = button("Share join link", "#118ab2", "#ffffff");
        shareBtn.setOnClickListener(v -> {
            if (joinUrl == null) return;
            startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "Join my Tnesh game: " + joinUrl), "Share join link"));
        });
        col.addView(shareBtn, wide());
        batteryBtn = button("Allow running in the background", "#ffd166", "#1b1b2f");
        batteryBtn.setOnClickListener(v -> askBatteryExemption());
        col.addView(batteryBtn, wide());
        copyBtn = button("Copy crash report", "#ffd166", "#1b1b2f");
        copyBtn.setVisibility(View.GONE);
        col.addView(copyBtn, wide());
        stopBtn = button("Stop server", "#ef476f", "#ffffff");
        stopBtn.setOnClickListener(v -> startService(new Intent(this, ServerService.class).setAction(ServerService.ACTION_STOP)));
        col.addView(stopBtn, wide());

        // ---- optional: trusted HTTPS with your own domain, so other phones get no certificate warning ----
        TextView th = text("No-warning HTTPS (optional)", 16, "#ffd166");
        th.setPadding(0, dp(26), 0, dp(4));
        col.addView(th);
        TextView te = text("With a domain whose DNS is at deSEC, phones open a trusted address like 192-168-1-9.your.domain instead and see no warning. Needs internet now and then for the certificate.", 12, "#aaaacc");
        col.addView(te);
        tlsStatus = text("", 13, "#06d6a0");
        tlsStatus.setPadding(0, dp(8), 0, dp(4));
        col.addView(tlsStatus);
        domainIn = field("Domain, e.g. tnesh.tnelsond.com", false);
        String savedDomain = readFile(new File(getFilesDir(), "tnesh_domain")).trim();
        domainIn.setText(savedDomain.isEmpty() ? "tnesh.tnelsond.com" : savedDomain);
        col.addView(domainIn, wide());
        tokenIn = field(new File(getFilesDir(), "desec_token").exists() ? "deSEC token (saved; type to replace)" : "deSEC API token", true);
        col.addView(tokenIn, wide());
        Button save = button("Save", "#118ab2", "#ffffff");
        save.setOnClickListener(v -> saveTls());
        col.addView(save, wide());
        Button showLog = button("Show server log", "#2a2a48", "#dddddd");
        showLog.setOnClickListener(v -> {
            String t = readFile(new File(getFilesDir(), "server.log"));
            int max = 20000; // the end is what matters
            showLogText(t.length() > max ? "\u2026" + t.substring(t.length() - max) : t);
        });
        col.addView(showLog, wide());

        TextView bg = text("The server keeps running after you leave this screen, while its notification shows. You can close this app and play in your browser.", 12, "#8888aa");
        bg.setPadding(0, dp(14), 0, 0);
        col.addView(bg);

        log = new TextView(this);
        log.setTextColor(Color.parseColor("#dddddd"));
        log.setTextSize(11);
        log.setTypeface(Typeface.MONOSPACE);
        log.setTextIsSelectable(true);
        log.setVisibility(View.GONE);
        log.setPadding(0, dp(14), 0, 0);
        col.addView(log, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        setContentView(scroll);
    }

    private TextView text(String s, int sp, String color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(Color.parseColor(color));
        t.setGravity(Gravity.CENTER_HORIZONTAL);
        return t;
    }

    private Button button(String label, String bg, String fg) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(16);
        b.setTextColor(Color.parseColor(fg));
        GradientDrawable d = new GradientDrawable();
        d.setColor(Color.parseColor(bg));
        d.setCornerRadius(dp(14));
        b.setBackground(d);
        b.setMinHeight(dp(52));
        return b;
    }

    private EditText field(String hint, boolean secret) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setHintTextColor(Color.parseColor("#666688"));
        e.setTextColor(Color.WHITE);
        e.setSingleLine(true);
        e.setInputType(secret ? InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD : InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        return e;
    }

    private void saveTls() {
        String domain = domainIn.getText().toString().trim().toLowerCase();
        String token = tokenIn.getText().toString().trim();
        try {
            try (FileOutputStream o = new FileOutputStream(new File(getFilesDir(), "tnesh_domain"))) { o.write(domain.getBytes()); }
            if (!token.isEmpty()) try (FileOutputStream o = new FileOutputStream(new File(getFilesDir(), "desec_token"))) { o.write(token.getBytes()); }
        } catch (Exception e) { Toast.makeText(this, "Couldn't save: " + e.getMessage(), Toast.LENGTH_LONG).show(); return; }
        tokenIn.setText("");
        tokenIn.setHint("deSEC token (saved; type to replace)");
        tlsStatus.setText("Saved. Checking\u2026");
        new Thread(() -> { // ask the server to look at the new settings now
            try { HttpURLConnection c = (HttpURLConnection) new URL(LOCAL + "tls-check").openConnection(); c.getResponseCode(); c.disconnect(); } catch (Exception ignored) {}
        }).start();
    }

    private LinearLayout.LayoutParams wide() {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        p.topMargin = dp(10);
        return p;
    }

    // ---------- server ----------
    private void startServer() {
        if (serverStarted) return;
        serverStarted = true;
        Intent svc = new Intent(this, ServerService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc); else startService(svc);
        startedAt = System.currentTimeMillis();
        poll();
    }

    /** Checks the server every few seconds and keeps the address and QR code current (they change with Wi-Fi / hotspot). */
    private void poll() {
        new Thread(() -> {
            String info = ping();
            boolean up = info != null;
            boolean httpsReady = up && info.contains("\"url\":\"https://"); // until the HTTPS copy is listening, the server's QR still points at plain HTTP
            String ip = ServerService.lanIp();
            String parsedUrl = null, tls = "";
            try {
                JSONObject j = new JSONObject(info);
                if (ip != null) parsedUrl = j.getString("url"); // the server picks the address: trusted name if set up, otherwise the IP
                JSONObject t = j.optJSONObject("tls");
                if (t != null) tls = t.optString("message");
            } catch (Exception ignored) {}
            final String tlsMsg = tls, url = parsedUrl;
            Bitmap code = null;
            if (httpsReady && url != null && !url.equals(qrFor)) code = fetchQr();
            final Bitmap qrBmp = code;
            handler.post(() -> {
                if (isFinishing()) return;
                updateBattery();
                if (up) {
                    joinUrl = url;
                    tlsStatus.setText(tlsMsg);
                    if (url == null) {
                        status.setText("Server running, but there's no Wi-Fi");
                        address.setText("Join a Wi-Fi network or turn on your hotspot");
                        qr.setVisibility(View.GONE);
                        qrFor = null;
                    } else {
                        status.setText("Server running");
                        address.setText(url);
                        if (qrBmp != null) { qr.setImageBitmap(qrBmp); qr.setVisibility(View.VISIBLE); qrFor = url; }
                    }
                    playBtn.setEnabled(true);
                    shareBtn.setEnabled(url != null);
                } else {
                    playBtn.setEnabled(false);
                    shareBtn.setEnabled(false);
                    if (System.currentTimeMillis() - startedAt > 20000) {
                        status.setText("The server didn't start. Log below.");
                        showLogText(readFile(new File(getFilesDir(), "server.log")));
                    }
                }
                handler.postDelayed(this::poll, up ? 4000 : 700);
            });
        }).start();
    }

    /** The server's /info answer, or null if it isn't up. */
    private static String ping() {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(LOCAL + "info").openConnection();
            c.setConnectTimeout(800);
            c.setReadTimeout(800);
            if (c.getResponseCode() != 200) return null;
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream b = new ByteArrayOutputStream();
                byte[] buf = new byte[1024]; int n;
                while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
                return b.toString();
            }
        } catch (Exception e) { return null; }
    }

    private static Bitmap fetchQr() {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(LOCAL + "qr.png").openConnection();
            c.setConnectTimeout(1500);
            c.setReadTimeout(3000);
            try (InputStream in = c.getInputStream()) { return BitmapFactory.decodeStream(in); }
        } catch (Exception e) { return null; }
    }

    private void open(String url) {
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); }
        catch (Exception e) { Toast.makeText(this, "No browser found", Toast.LENGTH_SHORT).show(); }
    }

    // ---------- background ----------
    private void updateBattery() {
        if (Build.VERSION.SDK_INT < 23) { batteryBtn.setVisibility(View.GONE); return; }
        PowerManager pm = getSystemService(PowerManager.class);
        batteryBtn.setVisibility(pm.isIgnoringBatteryOptimizations(getPackageName()) ? View.GONE : View.VISIBLE);
    }

    /** Some phones stop background apps to save battery; this asks to leave Tnesh alone while it hosts. */
    @SuppressLint("BatteryLife")
    private void askBatteryExemption() {
        try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); }
        catch (Exception e) {
            try { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); } catch (Exception ignored) {}
        }
    }

    // ---------- crash report ----------
    private void showCrash(String report) {
        status.setText("Tnesh crashed last time");
        address.setText("Copy the report below and send it to whoever helps you fix it.");
        playBtn.setEnabled(false);
        shareBtn.setEnabled(false);
        copyBtn.setVisibility(View.VISIBLE);
        copyBtn.setOnClickListener(v -> {
            getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Tnesh crash", report));
            Toast.makeText(this, "Copied", Toast.LENGTH_SHORT).show();
        });
        stopBtn.setText("Start server");
        stopBtn.setOnClickListener(v -> {
            stopBtn.setText("Stop server");
            stopBtn.setOnClickListener(x -> startService(new Intent(this, ServerService.class).setAction(ServerService.ACTION_STOP)));
            copyBtn.setVisibility(View.GONE);
            log.setVisibility(View.GONE);
            address.setText("");
            status.setText("Starting server\u2026");
            startServer();
        });
        showLogText(report);
    }

    private void showLogText(String s) {
        log.setText(s.isEmpty() ? "(no log)" : s);
        log.setVisibility(View.VISIBLE);
    }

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

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        try { unregisterReceiver(finisher); } catch (Exception ignored) {}
        super.onDestroy();
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
}
