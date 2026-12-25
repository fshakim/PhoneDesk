package id.phonedesk.companion;

import android.service.notification.NotificationListenerService;
import android.content.ComponentName;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/** Layanan latar depan: menerima sambungan laptop dan mengalirkan layar. */
public class CoreService extends Service {
    static final String TAG = "PhoneDesk";
    static final String ACTION_PROJECTION = "id.phonedesk.companion.PROJECTION";
    private static final int NOTIFICATION_ID = 1;
    private static final long RELEASE_CAPTURE_AFTER = 30_000;

    static volatile CoreService instance;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final AtomicInteger pending = new AtomicInteger();
    private ServerSocket server;
    private Session session;
    private MediaProjection projection;
    private ScreenStreamer streamer;
    private PowerManager.WakeLock cpuLock;
    private WifiManager.WifiLock wifiLock;

    static void start(Context context) {
        context.startForegroundService(new Intent(context, CoreService.class));
    }

    static boolean running() {
        return instance != null;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("core", "PhoneDesk", NotificationManager.IMPORTANCE_LOW));
        foreground(false);

        cpuLock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PhoneDesk:cpu");
        cpuLock.setReferenceCounted(false);
        wifiLock = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE))
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "PhoneDesk:wifi");
        wifiLock.setReferenceCounted(false);

        ClipboardManager clipboard = getSystemService(ClipboardManager.class);
        clipboard.addPrimaryClipChangedListener(() -> {
            ClipData clip = clipboard.getPrimaryClip();
            if (session == null || clip == null || clip.getItemCount() == 0) return;
            CharSequence text = clip.getItemAt(0).getText();
            if (text != null && text.length() < 100_000) send(message("clipboard", "text", text.toString()));
        });

        listen();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_PROJECTION.equals(intent.getAction())) {
            onProjection(intent.getIntExtra("code", 0), intent.getParcelableExtra("data"));
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        instance = null;
        try {
            if (server != null) server.close();
        } catch (IOException ignored) {
            // sedang berhenti
        }
        if (session != null) session.close();
        releaseCapture.run();
        cpuLock.release();
        wifiLock.release();
        super.onDestroy();
    }

    private void foreground(boolean capturing) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, "core")
                .setSmallIcon(R.drawable.icon)
                .setContentTitle("PhoneDesk")
                .setContentText(capturing ? "Layar sedang dilihat dari laptop" : "Siap disambungkan")
                .setContentIntent(open)
                .setOngoing(true)
                .build();
        if (Build.VERSION.SDK_INT >= 29) {
            int type = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
            if (capturing) type |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
            startForeground(NOTIFICATION_ID, notification, type);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    // --- Server -------------------------------------------------------------

    private void listen() {
        new Thread(() -> {
            try {
                server = new ServerSocket();
                server.setReuseAddress(true);
                server.bind(new InetSocketAddress(Prefs.PORT));
                while (!server.isClosed()) accept(server.accept());
            } catch (IOException e) {
                Log.w(TAG, "server berhenti: " + e);
            }
        }, "pd-accept").start();
    }

    private void accept(Socket socket) {
        // Hanya jaringan lokal / Tailscale, dan batasi sambungan yang belum terbukti punya kunci.
        if (!isPrivate(socket.getInetAddress()) || pending.get() >= 12) {
            Session.closeQuietly(socket);
            return;
        }
        pending.incrementAndGet();
        new Thread(() -> {
            Session next = null;
            JSONObject hello = null;
            try {
                socket.setSoTimeout(5000);
                socket.setTcpNoDelay(true);
                Channel channel = new Channel(socket, Prefs.key(this));
                byte[] first = channel.read(4096);
                hello = Session.json(first);
                if (!"hello".equals(hello.optString("t"))) throw new IOException("bukan hello");
                next = new Session(this, socket, channel);
            } catch (Exception e) {
                Session.closeQuietly(socket);
            } finally {
                pending.decrementAndGet();
            }
            if (next != null) {
                Session ready = next;
                JSONObject greeting = hello;
                main.post(() -> begin(ready, greeting));
                ready.run();
            }
        }, "pd-client").start();
    }

    private static boolean isPrivate(InetAddress address) {
        if (address.isLoopbackAddress() || address.isSiteLocalAddress() || address.isLinkLocalAddress()) return true;
        byte[] a = address.getAddress();
        if (a.length == 4) return (a[0] & 0xff) == 100 && (a[1] & 0xc0) == 64; // Tailscale 100.64/10
        return (a[0] & 0xfe) == 0xfc; // IPv6 lokal
    }

    // --- Sesi (semua di utas utama) -----------------------------------------

    private void begin(Session next, JSONObject hello) {
        if (session != null) session.close();
        session = next;
        next.wantsVideo = hello.optBoolean("video", true);
        if (next.wantsVideo) {
            main.removeCallbacks(releaseCapture);
        } else {
            if (streamer != null) {
                streamer.stop();
                streamer = null;
            }
            if (ControlService.instance != null) {
                ControlService.instance.release();
                ControlService.instance.restoreRotation();
            }
            main.postDelayed(releaseCapture, RELEASE_CAPTURE_AFTER);
        }
        cpuLock.acquire(12 * 60 * 60 * 1000L);
        wifiLock.acquire();
        if (next.wantsVideo) wake();

        try {
            JSONObject info = new JSONObject();
            info.put("t", "hello");
            info.put("v", 2); // 2: hapus semua dan sambungan tanpa video
            info.put("name", Build.MANUFACTURER + " " + Build.MODEL);
            info.put("sdk", Build.VERSION.SDK_INT);
            info.put("ips", new JSONArray(ipAddresses()));
            info.put("control", ControlService.instance != null);
            info.put("notifications", NotifService.instance != null);
            next.send(info);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }

        next.quality(hello.optInt("maxSize", 1280), hello.optInt("bitRate", 4_000_000), hello.optInt("maxFps", 30));
        sendNotifications();
        // Sistem HP kadang memutus layanan notifikasi; minta disambungkan lagi.
        if (NotifService.instance == null) NotificationListenerService.requestRebind(new ComponentName(this, NotifService.class));
        lastGuide = "[]";
        main.removeCallbacks(pushGuide);
        main.post(pushGuide);
        if (!next.wantsVideo) return;
        if (ControlService.instance == null) {
            send(message("error", "msg", "Kendali belum aktif: nyalakan PhoneDesk di Setelan > Aksesibilitas HP."));
        }
        if (NotifService.instance == null) {
            send(message("error", "msg", "Akses notifikasi belum diizinkan di HP."));
        }
        startCapture();
    }

    void onSessionClosed(Session closed) {
        main.post(() -> {
            if (closed != session) return;
            session = null;
            if (streamer != null) streamer.stop();
            streamer = null;
            if (ControlService.instance != null) {
                ControlService.instance.release();
                ControlService.instance.restoreRotation();
            }
            cpuLock.release();
            wifiLock.release();
            main.postDelayed(releaseCapture, RELEASE_CAPTURE_AFTER);
        });
    }

    private final Runnable releaseCapture = () -> {
        if (streamer != null) streamer.stop();
        streamer = null;
        ScreenStreamer.releaseDisplay();
        if (projection != null) {
            projection.stop();
            projection = null;
            if (instance != null) foreground(false);
        }
    };

    private void startCapture() {
        if (session == null || !session.wantsVideo) return;
        if (projection == null) {
            Context context = ControlService.instance != null ? ControlService.instance : this;
            context.startActivity(new Intent(context, CaptureActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            main.removeCallbacks(captureTimeout);
            main.postDelayed(captureTimeout, 10_000);
            return;
        }
        if (streamer != null) streamer.stop();
        streamer = new ScreenStreamer(this, projection, session);
        streamer.start();
    }

    private final Runnable captureTimeout = () -> {
        if (projection == null) send(message("error", "msg", "Buka HP dan izinkan PhoneDesk merekam layar."));
    };

    private void onProjection(int code, Intent data) {
        main.removeCallbacks(captureTimeout);
        if (data == null) {
            send(message("error", "msg", "Izin rekam layar ditolak di HP."));
            return;
        }
        try {
            foreground(true);
            projection = getSystemService(MediaProjectionManager.class).getMediaProjection(code, data);
            projection.registerCallback(new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    if (streamer != null) streamer.stop();
                    streamer = null;
                    ScreenStreamer.releaseDisplay();
                    projection = null;
                }
            }, main);
            startCapture();
        } catch (RuntimeException e) {
            Log.w(TAG, "rekam layar gagal", e);
            send(message("error", "msg", "Rekam layar gagal: " + e.getMessage()));
        }
    }

    void restartStream() {
        main.post(() -> {
            if (session != null && projection != null) startCapture();
        });
    }

    @SuppressWarnings("deprecation")
    void wake() {
        getSystemService(PowerManager.class)
                .newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP, "PhoneDesk:wake")
                .acquire(3000);
    }

    // --- Pesan --------------------------------------------------------------

    /** Perintah dari laptop. */
    void command(Session from, JSONObject m) {
        main.post(() -> {
            if (from != session) return;
            try {
                handle(m);
            } catch (Exception e) {
                Log.w(TAG, "perintah gagal: " + m.optString("t"), e);
            }
        });
    }

    private void handle(JSONObject m) throws JSONException {
        String type = m.optString("t");
        NotifService notifications = NotifService.instance;
        switch (type) {
            case "ping":
                send(message("pong", null, null));
                return;
            case "dismiss":
                if (notifications != null) notifications.dismiss(m.optString("key"));
                return;
            case "dismissAll":
                if (notifications != null) notifications.dismissAll();
                return;
            case "reply":
                boolean sent = notifications != null && notifications.reply(m.optString("key"), m.optString("text"));
                send(message(sent ? "info" : "error", "msg", sent ? "Balasan terkirim" : "Notifikasi ini tidak bisa dibalas lagi"));
                return;
            case "openNotification":
                wake();
                if (notifications == null || !notifications.open(m.optString("key"))) open(m.optString("pkg"));
                return;
            default:
                break;
        }
        ControlService control = ControlService.instance;
        if (control == null) {
            send(message("error", "msg", "Kendali belum aktif: nyalakan PhoneDesk di Setelan > Aksesibilitas HP."));
            return;
        }
        control.command(m);
    }

    private void open(String pkg) {
        Intent launch = getPackageManager().getLaunchIntentForPackage(pkg);
        if (launch == null) return;
        Context context = ControlService.instance != null ? ControlService.instance : this;
        context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }

    static JSONObject message(String type, String name, Object value) {
        JSONObject object = new JSONObject();
        try {
            object.put("t", type);
            if (name != null) object.put(name, value);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        return object;
    }

    void send(JSONObject object) {
        Session current = session;
        if (current != null) current.send(object);
    }

    // Selama layar kunci terbuka, kirim letak tombol PIN / titik pola bila berubah.
    private String lastGuide = "[]";
    private final Runnable pushGuide = new Runnable() {
        @Override
        public void run() {
            if (session == null) return;
            ControlService control = ControlService.instance;
            JSONArray items = control == null ? new JSONArray() : control.lockGuide();
            if (!items.toString().equals(lastGuide)) {
                lastGuide = items.toString();
                send(message("guide", "items", items));
            }
            main.postDelayed(this, 600);
        }
    };

    private final Runnable pushNotifications = () -> {
        NotifService service = NotifService.instance;
        if (session != null && service != null) send(message("notifications", "list", service.snapshot()));
    };

    /** Digabung agar rentetan pembaruan tidak membanjiri jaringan. */
    void sendNotifications() {
        main.removeCallbacks(pushNotifications);
        main.postDelayed(pushNotifications, 300);
    }

    static List<String> ipAddresses() {
        List<String> result = new ArrayList<>();
        try {
            for (NetworkInterface network : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                String name = network.getName();
                if (!network.isUp() || !(name.startsWith("wlan") || name.startsWith("tun") || name.startsWith("eth") || name.startsWith("ap"))) {
                    continue;
                }
                for (InetAddress address : Collections.list(network.getInetAddresses())) {
                    if (address instanceof Inet4Address) result.add(address.getHostAddress());
                }
            }
        } catch (IOException ignored) {
            // daftar kosong
        }
        return result;
    }
}
