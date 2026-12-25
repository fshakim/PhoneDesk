package id.phonedesk.companion;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Menerima kunci pasangan dari laptop lewat kabel USB (adb). */
public class PairReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String key = intent.getStringExtra("key");
        if (key == null || !key.matches("[0-9a-f]{32}")) return;
        Prefs.setKey(context, key);
        Prefs.setEnabled(context, true);
        CoreService.start(context);
        setResultCode(1);
    }
}
