package id.phonedesk.companion;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.List;

public class MainActivity extends Activity {
    private LinearLayout root;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int padding = (int) (20 * getResources().getDisplayMetrics().density);
        root.setPadding(padding, padding, padding, padding);
        ScrollView scroll = new ScrollView(this);
        scroll.setFitsSystemWindows(true);
        scroll.addView(root);
        setContentView(scroll);

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (Prefs.enabled(this)) CoreService.start(this);
        render();
        root.postDelayed(this::render, 800); // status layanan menyusul
    }

    private void render() {
        root.removeAllViews();
        boolean enabled = Prefs.enabled(this);
        text(enabled ? "Layanan menyala" : "Layanan mati", 20);
        button(enabled ? "Matikan" : "Nyalakan", v -> {
            Prefs.setEnabled(this, !enabled);
            if (enabled) stopService(new Intent(this, CoreService.class));
            else CoreService.start(this);
            render();
            root.postDelayed(this::render, 800);
        });

        boolean notifications = listed("enabled_notification_listeners", NotifService.class);
        text((notifications ? "✓ " : "✗ ") + "Akses notifikasi", 16);
        if (!notifications) button("Izinkan akses notifikasi", v -> startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)));

        boolean control = listed(Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, ControlService.class);
        text((control ? "✓ " : "✗ ") + "Kendali (Aksesibilitas)", 16);
        if (!control) button("Aktifkan di Aksesibilitas", v -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));

        boolean settings = Settings.System.canWrite(this);
        text((settings ? "✓ " : "✗ ") + "Ubah setelan sistem (untuk rotasi)", 16);
        if (!settings) button("Izinkan", v -> startActivity(new Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:" + getPackageName()))));

        text("Izin rekam layar akan diminta saat laptop tersambung.", 14);

        text("\nAlamat HP ini", 16);
        List<String> addresses = CoreService.ipAddresses();
        text(addresses.isEmpty() ? "Belum ada jaringan" : String.join("\n", addresses), 18);
        text("\nKode pasangan (hanya bila dipasangkan tanpa kabel)", 16);
        String key = Prefs.key(this).toUpperCase(java.util.Locale.ROOT);
        text(key.replaceAll("(.{4})", "$1 ").trim(), 18);
        text("\nJangan berikan kode ini kepada orang lain: pemegangnya bisa melihat dan mengendalikan HP ini.", 13);
    }

    private boolean listed(String setting, Class<?> service) {
        String value = Settings.Secure.getString(getContentResolver(), setting);
        if (value == null) return false;
        ComponentName wanted = new ComponentName(this, service);
        for (String entry : value.split(":")) {
            if (wanted.equals(ComponentName.unflattenFromString(entry))) return true;
        }
        return false;
    }

    private void text(String value, int size) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setPadding(0, 8, 0, 8);
        root.addView(view);
    }

    private void button(String label, View.OnClickListener listener) {
        Button view = new Button(this);
        view.setText(label);
        view.setOnClickListener(listener);
        root.addView(view);
    }
}
