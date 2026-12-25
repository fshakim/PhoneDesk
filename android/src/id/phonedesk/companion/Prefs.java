package id.phonedesk.companion;

import android.content.Context;
import android.content.SharedPreferences;

import java.security.SecureRandom;

final class Prefs {
    static final int PORT = 27185;

    private static SharedPreferences of(Context c) {
        return c.getSharedPreferences("phonedesk", Context.MODE_PRIVATE);
    }

    /** Kunci pasangan 128-bit dalam bentuk heksadesimal; dibuat sekali. */
    static synchronized String key(Context c) {
        String key = of(c).getString("key", null);
        if (key == null) {
            byte[] raw = new byte[16];
            new SecureRandom().nextBytes(raw);
            StringBuilder hex = new StringBuilder();
            for (byte b : raw) hex.append(String.format("%02x", b & 0xff));
            key = hex.toString();
            of(c).edit().putString("key", key).apply();
        }
        return key;
    }

    static void setKey(Context c, String key) {
        of(c).edit().putString("key", key).apply();
    }

    static boolean enabled(Context c) {
        return of(c).getBoolean("enabled", true);
    }

    static void setEnabled(Context c, boolean enabled) {
        of(c).edit().putBoolean("enabled", enabled).apply();
    }
}
