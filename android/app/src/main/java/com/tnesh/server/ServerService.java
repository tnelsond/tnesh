package com.tnesh.server;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.system.Os;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.Collections;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Keeps the game server running in the background, with a notification, while the phone hosts. */
public class ServerService extends Service {
    static final String ACTION_STOP = "com.tnesh.server.STOP";
    static final int PORT = 8080;
    static final int HTTPS_PORT = 8443; // the server's HTTPS copy: phones only allow tilt / gyro controls over HTTPS

    static String joinUrl(String ip) { return "https://" + ip + ":" + HTTPS_PORT + "/"; }
    private static final String CHANNEL = "server";
    private static final String TAG = "tnesh";

    static volatile boolean started = false;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private WifiManager.MulticastLock multicastLock;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable ipWatcher;

    /** Saves any uncaught Java exception to crash.txt, so the app can show it the next time it opens. */
    static void recordCrashes(Context ctx) {
        final File out = new File(ctx.getFilesDir(), "crash.txt");
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        if (prev != null && prev.getClass().getName().startsWith("com.tnesh")) return;
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override public void uncaughtException(Thread t, Throwable e) {
                try (java.io.PrintWriter w = new java.io.PrintWriter(new FileOutputStream(out))) {
                    w.println("thread " + t.getName());
                    e.printStackTrace(w);
                } catch (Exception ignored) {}
                if (prev != null) prev.uncaughtException(t, e);
            }
        });
    }

    @Override
    public void onCreate() {
        super.onCreate();
        recordCrashes(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopEverything();
            return START_NOT_STICKY;
        }
        goForeground();
        if (!started) {
            started = true;
            acquireLocks();
            watchIp();
            Thread t = new Thread(null, this::runNode, "node", 16 * 1024 * 1024);
            t.start();
        }
        return START_NOT_STICKY; // after a crash, don't restart by itself: the app shows what happened next time it opens
    }

    private void goForeground() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26)
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Game server", NotificationManager.IMPORTANCE_LOW));
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), piFlags);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, ServerService.class).setAction(ACTION_STOP), piFlags);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        String ip = lanIp();
        Notification n = b.setSmallIcon(R.drawable.ic_launcher)
                .setContentTitle("Tnesh server running")
                .setContentText(ip != null ? "Open Tnesh for the join code (" + ip + ")" : "Connect to Wi-Fi or turn on your hotspot")
                .setContentIntent(open)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "Stop server", stop).build())
                .build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, n);
    }

    private void acquireLocks() {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tnesh:server");
        wakeLock.acquire();
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "tnesh:wifi");
        wifiLock.acquire();
        multicastLock = wm.createMulticastLock("tnesh:mdns"); // so tnesh.local works
        multicastLock.setReferenceCounted(false);
        multicastLock.acquire();
    }

    /** The phone's address on Wi-Fi or its own hotspot (not mobile data, which other phones can't reach). */
    static String lanIp() {
        String fallback = null;
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                String name = ni.getName();
                if (name.startsWith("rmnet") || name.startsWith("ccmni") || name.startsWith("tun") || name.startsWith("dummy")) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (!(a instanceof Inet4Address) || !a.isSiteLocalAddress()) continue;
                    if (name.startsWith("wlan") || name.startsWith("ap") || name.startsWith("swlan") || name.startsWith("softap") || name.startsWith("eth"))
                        return a.getHostAddress();
                    if (fallback == null) fallback = a.getHostAddress();
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "lanIp", e);
        }
        return fallback;
    }

    private File ipFile() { return new File(getFilesDir(), "lan_ip.txt"); }

    /** Tell the server the current address every few seconds (it changes when you switch Wi-Fi or hotspot). */
    private void watchIp() {
        ipWatcher = new Runnable() {
            String last = "";
            @Override public void run() {
                String ip = lanIp();
                String s = ip == null ? "" : ip;
                if (!s.equals(last)) {
                    last = s;
                    try (FileOutputStream o = new FileOutputStream(ipFile())) { o.write(s.getBytes()); } catch (Exception ignored) {}
                    goForeground(); // refresh the address in the notification
                }
                handler.postDelayed(this, 3000);
            }
        };
        ipWatcher.run();
    }

    private void runNode() {
        try {
            File project = unpackProject();
            Os.setenv("LAN_IP_FILE", ipFile().getAbsolutePath(), true);
            Os.setenv("PORT", String.valueOf(PORT), true);
            Os.setenv("JOIN_HTTPS", "1", true); // QR code and join link use HTTPS, for gyro controls
            // optional trusted HTTPS (no certificate warning), set up from the app's screen: see domain-tls.js
            Os.setenv("TNESH_DOMAIN_FILE", new File(getFilesDir(), "tnesh_domain").getAbsolutePath(), true);
            Os.setenv("DESEC_TOKEN_FILE", new File(getFilesDir(), "desec_token").getAbsolutePath(), true);
            Os.setenv("DEBUG", "acme-client", true); // the certificate library's own step log, in server.log
            Os.setenv("DEBUG_COLORS", "0", true);
            Os.setenv("TLS_DIR", new File(getFilesDir(), "certs-domain").getAbsolutePath(), true);
            Os.setenv("HOME", getFilesDir().getAbsolutePath(), true);
            Os.setenv("TMPDIR", getCacheDir().getAbsolutePath(), true);
            String log = new File(getFilesDir(), "server.log").getAbsolutePath();
            int code = NodeBridge.startNode(new String[]{"node", new File(project, "android-main.mjs").getAbsolutePath()}, log);
            Log.e(TAG, "node exited with code " + code);
        } catch (Throwable e) {
            Log.e(TAG, "server failed", e);
            try (java.io.PrintWriter w = new java.io.PrintWriter(new FileOutputStream(new File(getFilesDir(), "server.log"), true))) {
                w.println("Server failed to start:");
                e.printStackTrace(w);
            } catch (Exception ignored) {}
        }
        started = false;
    }

    /** Unpacks the game files from the APK the first time, and again after each app update. */
    private File unpackProject() throws Exception {
        File dir = new File(getFilesDir(), "nodejs-project");
        File stamp = new File(getFilesDir(), "nodejs-project.stamp");
        PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
        String version = String.valueOf(pi.lastUpdateTime);
        if (dir.isDirectory() && stamp.exists() && version.equals(new String(java.nio.file.Files.readAllBytes(stamp.toPath())).trim()))
            return dir;
        deleteRecursive(dir);
        dir.mkdirs();
        byte[] buf = new byte[65536];
        try (InputStream in = getAssets().open("nodejs-project.zip"); ZipInputStream zin = new ZipInputStream(in)) {
            ZipEntry e;
            while ((e = zin.getNextEntry()) != null) {
                File f = new File(dir, e.getName());
                if (!f.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator)) continue;
                if (e.isDirectory()) { f.mkdirs(); continue; }
                f.getParentFile().mkdirs();
                try (OutputStream out = new FileOutputStream(f)) {
                    int n;
                    while ((n = zin.read(buf)) > 0) out.write(buf, 0, n);
                }
            }
        }
        try (FileOutputStream o = new FileOutputStream(stamp)) { o.write(version.getBytes()); }
        return dir;
    }

    private static void deleteRecursive(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteRecursive(k);
        f.delete();
    }

    private void stopEverything() {
        if (ipWatcher != null) handler.removeCallbacks(ipWatcher);
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
        try { new File(getFilesDir(), "stopped").createNewFile(); } catch (Exception ignored) {} // so the next launch knows this exit was on purpose
        stopForeground(true);
        stopSelf();
        // Node can't be restarted inside the same process, so end the process; opening the app starts a fresh server.
        handler.postDelayed(() -> {
            sendBroadcast(new Intent(MainActivity.ACTION_FINISH).setPackage(getPackageName()));
            handler.postDelayed(() -> System.exit(0), 300);
        }, 100);
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
