package id.phonedesk.companion;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.app.KeyguardManager;
import android.content.ContentResolver;
import android.graphics.Path;
import android.graphics.Point;
import android.graphics.Rect;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.view.KeyEvent;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;


import java.util.Locale;
import java.util.List;
import java.util.ArrayList;
import java.util.ArrayDeque;

/** Menjalankan sentuhan, tombol, dan ketikan dari laptop. */
public class ControlService extends AccessibilityService {
    static volatile ControlService instance;

    // Sentuhan yang sedang berjalan.
    private GestureDescription.StrokeDescription stroke;
    private boolean inFlight;
    private boolean down;
    private float[] sent;
    private float[] target;
    private long sentAt;
    // Sentuhan berikutnya, bila datang sebelum yang sekarang selesai dikirim (ketuk ganda).
    private float[] queuedStart;
    private float[] queuedEnd;
    private boolean queuedDown;
    private float scrollX;
    private float scrollY;
    private float scrollAtX;
    private float scrollAtY;
    private boolean scrolling;
    private int[] savedRotation;
    private String passwordBuffer = "";

    @Override
    protected void onServiceConnected() {
        instance = this;
    }

    @Override
    public boolean onUnbind(android.content.Intent intent) {
        instance = null;
        return false;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
    }

    @Override
    public void onInterrupt() {
    }

    void command(JSONObject m) {
        switch (m.optString("t")) {
            case "touch":
                touch(m.optInt("action"), point(m));
                break;
            case "scroll":
                scroll(point(m), (float) m.optDouble("dx", 0), (float) m.optDouble("dy", 0));
                break;
            case "key":
                key(m.optInt("code"), (m.optInt("meta") & KeyEvent.META_CTRL_ON) != 0);
                break;
            case "back":
                if (screenOn()) performGlobalAction(GLOBAL_ACTION_BACK);
                else wake();
                break;
            case "text":
            case "paste":
                insert(m.optString("text"));
                break;
            case "panel":
                String name = m.optString("name");
                performGlobalAction(name.equals("close") ? GLOBAL_ACTION_BACK
                        : name.equals("settings") ? GLOBAL_ACTION_QUICK_SETTINGS : GLOBAL_ACTION_NOTIFICATIONS);
                break;
            case "rotate":
                rotate();
                break;
            default:
                break;
        }
    }

    // --- Sentuhan -----------------------------------------------------------

    /** Ubah koordinat video ke koordinat layar. */
    private float[] point(JSONObject m) {
        Point screen = ScreenStreamer.screenSize(this);
        float x = (float) (m.optDouble("x") * screen.x / Math.max(1, m.optInt("w")));
        float y = (float) (m.optDouble("y") * screen.y / Math.max(1, m.optInt("h")));
        return new float[] {
                Math.max(0, Math.min(x, screen.x - 1)),
                Math.max(0, Math.min(y, screen.y - 1)),
        };
    }

    // Sentuhan diteruskan langsung: satu gerakan bersambung (continueStroke), potongan demi potongan.
    private void touch(int action, float[] p) {
        if (action == 0) {
            if (stroke != null && !down) {
                queuedStart = p;
                queuedEnd = p;
                queuedDown = true;
            } else {
                begin(p);
            }
            return;
        }
        if (queuedStart != null) {
            queuedEnd = p;
            if (action == 1) queuedDown = false;
            return;
        }
        if (!down) return;
        target = p;
        if (action == 1) down = false;
        if (!inFlight) advance();
    }

    private void begin(float[] p) {
        target = p;
        sent = p;
        down = true;
        Path path = new Path();
        path.moveTo(p[0], p[1]);
        segment(new GestureDescription.StrokeDescription(path, 0, 1, true));
    }

    /** Angkat "jari" kalau sedang menempel, misalnya saat laptop terputus. */
    void release() {
        queuedDown = false;
        if (!down) return;
        down = false;
        if (!inFlight) advance();
    }

    /** Sambung gerakan sampai titik terbaru. Selama jari diam, tidak ada yang perlu dikirim. */
    private void advance() {
        if (stroke == null) return;
        boolean moved = sent[0] != target[0] || sent[1] != target[1];
        if (down && !moved) return;
        Path path = new Path();
        path.moveTo(sent[0], sent[1]);
        if (moved) path.lineTo(target[0], target[1]);
        long duration = Math.max(16, Math.min(SystemClock.uptimeMillis() - sentAt, 40));
        sent = target;
        segment(stroke.continueStroke(path, 0, duration, down));
    }

    private void segment(GestureDescription.StrokeDescription next) {
        stroke = next;
        inFlight = true;
        sentAt = SystemClock.uptimeMillis();
        GestureDescription gesture = new GestureDescription.Builder().addStroke(next).build();
        boolean accepted = dispatchGesture(gesture, new GestureResultCallback() {
            @Override
            public void onCompleted(GestureDescription description) {
                if (stroke != next) return;
                inFlight = false;
                if (next.willContinue()) {
                    advance();
                    return;
                }
                stroke = null;
                if (queuedStart == null) return;
                float[] end = queuedEnd;
                boolean stillDown = queuedDown;
                begin(queuedStart);
                queuedStart = null;
                target = end;
                down = stillDown;
            }

            @Override
            public void onCancelled(GestureDescription description) {
                if (stroke == next) reset();
            }
        }, null);
        if (!accepted) reset();
    }

    private void reset() {
        stroke = null;
        inFlight = false;
        down = false;
        queuedStart = null;
    }

    private void gesture(Path path, long duration, Runnable done) {
        GestureDescription gesture = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(path, 0, duration))
                .build();
        boolean accepted = dispatchGesture(gesture, done == null ? null : new GestureResultCallback() {
            @Override
            public void onCompleted(GestureDescription description) {
                done.run();
            }

            @Override
            public void onCancelled(GestureDescription description) {
                done.run();
            }
        }, null);
        if (!accepted && done != null) done.run();
    }

    // Roda mouse ditiru dengan usapan; putaran cepat digabung agar tidak saling membatalkan.
    private void scroll(float[] at, float dx, float dy) {
        if (down) return; // gulir akan membatalkan sentuhan yang sedang berjalan
        scrollAtX = at[0];
        scrollAtY = at[1];
        scrollX += dx;
        scrollY += dy;
        if (!scrolling) flushScroll();
    }

    private void flushScroll() {
        if (Math.abs(scrollX) < 0.05f && Math.abs(scrollY) < 0.05f) {
            scrolling = false;
            return;
        }
        Point screen = ScreenStreamer.screenSize(this);
        float step = screen.y * 0.07f;
        float limit = screen.y * 0.35f;
        float moveX = Math.max(-limit, Math.min(-scrollX * step, limit));
        float moveY = Math.max(-limit, Math.min(scrollY * step, limit));
        scrollX = 0;
        scrollY = 0;
        float startX = Math.max(1, Math.min(scrollAtX - moveX / 2, screen.x - 2));
        float startY = Math.max(1, Math.min(scrollAtY - moveY / 2, screen.y - 2));
        Path path = new Path();
        path.moveTo(startX, startY);
        path.lineTo(Math.max(1, Math.min(startX + moveX, screen.x - 2)), Math.max(1, Math.min(startY + moveY, screen.y - 2)));
        scrolling = true;
        gesture(path, 220, this::flushScroll);
    }

    // --- Panduan layar kunci ------------------------------------------------
    // Layar PIN/pola tampil hitam di laptop (dilindungi Android). Yang dikirim hanya letak
    // titik dan tombolnya, sebagai pecahan ukuran layar. Isi yang diketik tidak dibaca.

    JSONArray lockGuide() {
        if (!screenOn() || !getSystemService(KeyguardManager.class).isKeyguardLocked()) return new JSONArray();
        List<AccessibilityNodeInfo> keys = new ArrayList<>();
        AccessibilityNodeInfo pattern = null;
        ArrayDeque<AccessibilityNodeInfo> nodes = new ArrayDeque<>();
        for (AccessibilityWindowInfo window : getWindows()) {
            AccessibilityNodeInfo root = window.getRoot();
            if (root != null) nodes.add(root);
        }
        for (int visited = 0; !nodes.isEmpty() && visited < 600; visited++) {
            AccessibilityNodeInfo node = nodes.poll();
            // Tanpa refresh, yang terbaca salinan lama dari sebelum layar PIN/pola terbuka.
            if (!node.refresh()) continue;
            if (node.isVisibleToUser()) {
                if (keyLabel(node) != null) keys.add(node);
                String id = String.valueOf(node.getViewIdResourceName()).toLowerCase(Locale.ROOT);
                if (pattern == null && id.contains("pattern") && isSquare(node)) pattern = node;
            }
            for (int i = 0; i < node.getChildCount(); i++) {
                AccessibilityNodeInfo child = node.getChild(i);
                if (child != null) nodes.add(child);
            }
        }

        Point screen = ScreenStreamer.screenSize(this);
        JSONArray items = new JSONArray();
        Rect r = new Rect();
        try {
            if (pattern != null) {
                pattern.getBoundsInScreen(r);
                for (int i = 0; i < 9; i++) {
                    items.put(item("", r.left + r.width() * (i % 3 * 2 + 1) / 6f, r.top + r.height() * (i / 3 * 2 + 1) / 6f,
                            r.width() / 5f, r.height() / 5f, screen));
                }
            } else if (keys.size() >= 10) {
                for (AccessibilityNodeInfo key : keys) {
                    key.getBoundsInScreen(r);
                    items.put(item(keyLabel(key), r.exactCenterX(), r.exactCenterY(), r.width(), r.height(), screen));
                }
            }
        } catch (JSONException e) {
            return new JSONArray();
        }
        return items;
    }

    private static JSONObject item(String label, float x, float y, float w, float h, Point screen) throws JSONException {
        return new JSONObject().put("l", label).put("x", x / screen.x).put("y", y / screen.y)
                .put("w", w / screen.x).put("h", h / screen.y);
    }

    private boolean isSquare(AccessibilityNodeInfo node) {
        Rect r = new Rect();
        node.getBoundsInScreen(r);
        return r.width() > ScreenStreamer.screenSize(this).x / 3 && Math.abs(r.width() - r.height()) < r.width() / 4;
    }

    /** Tombol keypad: dikenali dari id bawaan Android, atau dari keterangannya (satu angka) bila bisa diklik. */
    private static String keyLabel(AccessibilityNodeInfo node) {
        String id = String.valueOf(node.getViewIdResourceName());
        if (id.matches(".*:id/key[0-9]")) return id.substring(id.length() - 1);
        if (id.endsWith(":id/delete_button")) return "⌫";
        if (id.endsWith(":id/key_enter")) return "OK";
        CharSequence text = node.getContentDescription() != null ? node.getContentDescription() : node.getText();
        return node.isClickable() && text != null && text.length() == 1 && Character.isDigit(text.charAt(0))
                ? text.toString() : null;
    }

    // --- Tombol -------------------------------------------------------------

    private boolean screenOn() {
        return getSystemService(PowerManager.class).isInteractive();
    }

    private void wake() {
        CoreService core = CoreService.instance;
        if (core != null) core.wake();
    }

    private void key(int code, boolean ctrl) {
        AudioManager audio = getSystemService(AudioManager.class);
        switch (code) {
            case KeyEvent.KEYCODE_HOME:
                wake();
                performGlobalAction(GLOBAL_ACTION_HOME);
                break;
            case KeyEvent.KEYCODE_APP_SWITCH:
                wake();
                performGlobalAction(GLOBAL_ACTION_RECENTS);
                break;
            case KeyEvent.KEYCODE_POWER:
                if (screenOn()) performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN);
                else wake();
                break;
            case KeyEvent.KEYCODE_VOLUME_UP:
                audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_RAISE, AudioManager.FLAG_SHOW_UI);
                break;
            case KeyEvent.KEYCODE_VOLUME_DOWN:
                audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_LOWER, AudioManager.FLAG_SHOW_UI);
                break;
            case KeyEvent.KEYCODE_VOLUME_MUTE:
                audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_TOGGLE_MUTE, AudioManager.FLAG_SHOW_UI);
                break;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_NEXT:
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS:
                audio.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, code));
                audio.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, code));
                break;
            default:
                edit(code, ctrl);
                break;
        }
    }

    // --- Ketik --------------------------------------------------------------

    /** Isi kolom yang sedang fokus beserta posisi kursornya. */
    private static final class Field {
        AccessibilityNodeInfo node;
        String text;
        int start;
        int end;
    }

    private AccessibilityNodeInfo focusedNode() {
        AccessibilityNodeInfo node = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (node != null && node.isEditable()) return node;
        AccessibilityNodeInfo root = getRootInActiveWindow();
        node = root == null ? null : root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        if (node != null && node.isEditable()) return node;
        for (AccessibilityWindowInfo window : getWindows()) {
            root = window.getRoot();
            node = root == null ? null : root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (node != null && node.isEditable()) return node;
        }
        return null;
    }

    private Field focused() {
        AccessibilityNodeInfo node = focusedNode();
        if (node == null) {
            Log.i(CoreService.TAG, "tidak ada kolom teks yang fokus");
            return null;
        }
        node.refresh(); // hindari isi lama dari cache
        Field field = new Field();
        field.node = node;
        CharSequence current = node.isShowingHintText() ? null : node.getText();
        field.text = current == null ? "" : current.toString();
        if (node.isPassword()) {
            // Isi kolom sandi terbaca sebagai titik-titik, jadi simpan sendiri yang diketik dari laptop.
            if (field.text.length() != passwordBuffer.length()) passwordBuffer = "";
            field.text = passwordBuffer;
            field.start = field.end = field.text.length();
            return field;
        }
        int a = node.getTextSelectionStart();
        int b = node.getTextSelectionEnd();
        if (a < 0 || b < 0) a = b = field.text.length();
        field.start = Math.min(Math.min(a, b), field.text.length());
        field.end = Math.min(Math.max(a, b), field.text.length());
        return field;
    }

    private void write(Field field, String text, int cursor) {
        Bundle arguments = new Bundle();
        arguments.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
        if (!field.node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments)) {
            Log.i(CoreService.TAG, "kolom menolak teks");
        }
        if (field.node.isPassword()) passwordBuffer = text;
        else select(field, cursor, cursor);
    }

    private void select(Field field, int start, int end) {
        Bundle arguments = new Bundle();
        arguments.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, start);
        arguments.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, end);
        field.node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, arguments);
    }

    private void insert(String text) {
        Field field = focused();
        if (field == null || text.isEmpty()) return;
        String result = field.text.substring(0, field.start) + text + field.text.substring(field.end);
        write(field, result, field.start + text.length());
    }

    private void edit(int code, boolean ctrl) {
        Field field = focused();
        if (field == null) return;
        String text = field.text;
        int start = field.start;
        int end = field.end;
        if (ctrl) {
            if (code == KeyEvent.KEYCODE_A) select(field, 0, text.length());
            else if (code == KeyEvent.KEYCODE_C) field.node.performAction(AccessibilityNodeInfo.ACTION_COPY);
            else if (code == KeyEvent.KEYCODE_X) field.node.performAction(AccessibilityNodeInfo.ACTION_CUT);
            return;
        }
        switch (code) {
            case KeyEvent.KEYCODE_DEL:
                if (start == end && start > 0) start -= Character.charCount(text.codePointBefore(start));
                write(field, text.substring(0, start) + text.substring(end), start);
                break;
            case KeyEvent.KEYCODE_FORWARD_DEL:
                if (start == end && end < text.length()) end += Character.charCount(text.codePointAt(end));
                write(field, text.substring(0, start) + text.substring(end), start);
                break;
            case KeyEvent.KEYCODE_ENTER:
                // Android 11+ punya aksi "kirim/cari"; di bawah itu hanya baris baru.
                if (android.os.Build.VERSION.SDK_INT >= 30
                        && field.node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())) {
                    break;
                }
                if (field.node.isMultiLine()) insert("\n");
                break;
            case KeyEvent.KEYCODE_DPAD_LEFT:
                select(field, Math.max(0, start - 1), Math.max(0, start - 1));
                break;
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                select(field, Math.min(text.length(), end + 1), Math.min(text.length(), end + 1));
                break;
            case KeyEvent.KEYCODE_MOVE_HOME:
                select(field, 0, 0);
                break;
            case KeyEvent.KEYCODE_MOVE_END:
                select(field, text.length(), text.length());
                break;
            default:
                break;
        }
    }

    // --- Rotasi -------------------------------------------------------------

    private void rotate() {
        if (!Settings.System.canWrite(this)) {
            CoreService core = CoreService.instance;
            if (core != null) core.send(CoreService.message("error", "msg", "Izinkan PhoneDesk \"Ubah setelan sistem\" untuk rotasi."));
            return;
        }
        if (savedRotation != null) {
            restoreRotation();
            return;
        }
        ContentResolver resolver = getContentResolver();
        int auto = Settings.System.getInt(resolver, Settings.System.ACCELEROMETER_ROTATION, 0);
        int user = Settings.System.getInt(resolver, Settings.System.USER_ROTATION, 0);
        savedRotation = new int[] {auto, user};
        Settings.System.putInt(resolver, Settings.System.ACCELEROMETER_ROTATION, 0);
        Settings.System.putInt(resolver, Settings.System.USER_ROTATION, auto == 0 && user % 2 == 1 ? 0 : 1);
    }

    void restoreRotation() {
        if (savedRotation == null) return;
        ContentResolver resolver = getContentResolver();
        Settings.System.putInt(resolver, Settings.System.USER_ROTATION, savedRotation[1]);
        Settings.System.putInt(resolver, Settings.System.ACCELEROMETER_ROTATION, savedRotation[0]);
        savedRotation = null;
    }
}
