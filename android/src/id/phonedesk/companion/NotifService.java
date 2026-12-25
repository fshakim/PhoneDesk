package id.phonedesk.companion;

import android.content.ComponentName;
import android.app.Notification;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public class NotifService extends NotificationListenerService {
    static volatile NotifService instance;

    @Override
    public void onListenerConnected() {
        instance = this;
        changed();
    }

    @Override
    public void onListenerDisconnected() {
        instance = null;
        requestRebind(new ComponentName(this, NotifService.class)); // tidak berpengaruh bila izinnya dicabut
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        changed();
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification sbn) {
        changed();
    }

    private void changed() {
        CoreService core = CoreService.instance;
        if (core != null) core.sendNotifications();
    }

    JSONArray snapshot() {
        JSONArray list = new JSONArray();
        StatusBarNotification[] active;
        try {
            active = getActiveNotifications();
        } catch (RuntimeException e) {
            return list;
        }
        if (active == null) return list;
        Arrays.sort(active, (a, b) -> Long.compare(b.getPostTime(), a.getPostTime()));
        for (StatusBarNotification sbn : active) {
            Notification n = sbn.getNotification();
            if (sbn.getPackageName().equals(getPackageName())) continue;
            if ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) continue;
            String title = text(n.extras, Notification.EXTRA_TITLE);
            String body = text(n.extras, Notification.EXTRA_BIG_TEXT);
            if (body.isEmpty()) body = text(n.extras, Notification.EXTRA_TEXT);
            if (title.isEmpty() && body.isEmpty()) continue;
            try {
                list.put(new JSONObject()
                        .put("key", sbn.getKey())
                        .put("pkg", sbn.getPackageName())
                        .put("app", label(sbn.getPackageName()))
                        .put("title", title)
                        .put("text", body)
                        .put("ongoing", sbn.isOngoing())
                        .put("when", sbn.getPostTime())
                        .put("canDismiss", sbn.isClearable())
                        .put("canReply", replyAction(n) != null));
            } catch (JSONException ignored) {
                // lewati notifikasi yang tidak bisa diubah ke JSON
            }
            if (list.length() >= 60) break;
        }
        return list;
    }

    private static String text(Bundle extras, String key) {
        CharSequence value = extras.getCharSequence(key);
        if (value == null) return "";
        return value.length() > 2000 ? value.subSequence(0, 2000).toString() : value.toString();
    }

    private String label(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            return pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
        } catch (PackageManager.NameNotFoundException e) {
            return pkg;
        }
    }

    private StatusBarNotification find(String key) {
        StatusBarNotification[] found = getActiveNotifications(new String[] {key});
        return found != null && found.length > 0 ? found[0] : null;
    }

    // Sebagian aplikasi hanya menaruh aksi balas di ekstensi untuk jam tangan.
    private static Notification.Action replyAction(Notification n) {
        List<Notification.Action> actions = new ArrayList<>();
        if (n.actions != null) Collections.addAll(actions, n.actions);
        actions.addAll(new Notification.WearableExtender(n).getActions());
        for (Notification.Action action : actions) {
            if (action.getRemoteInputs() != null && action.getRemoteInputs().length > 0 && action.actionIntent != null) {
                return action;
            }
        }
        return null;
    }

    void dismiss(String key) {
        cancelNotification(key);
    }

    /** Sama seperti "Hapus semua" di HP: notifikasi yang berjalan terus tetap tinggal. */
    void dismissAll() {
        cancelAllNotifications();
    }

    boolean reply(String key, String text) {
        StatusBarNotification sbn = find(key);
        Notification.Action action = sbn == null ? null : replyAction(sbn.getNotification());
        if (action == null || text.isEmpty()) return false;
        Intent intent = new Intent();
        Bundle results = new Bundle();
        for (RemoteInput input : action.getRemoteInputs()) results.putCharSequence(input.getResultKey(), text);
        RemoteInput.addResultsToIntent(action.getRemoteInputs(), intent, results);
        try {
            action.actionIntent.send(this, 0, intent);
            return true;
        } catch (PendingIntent.CanceledException e) {
            return false;
        }
    }

    boolean open(String key) {
        StatusBarNotification sbn = find(key);
        if (sbn == null || sbn.getNotification().contentIntent == null) return false;
        try {
            sbn.getNotification().contentIntent.send();
            return true;
        } catch (PendingIntent.CanceledException e) {
            return false;
        }
    }
}
