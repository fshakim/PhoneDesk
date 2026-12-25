package id.phonedesk.companion;

import android.app.Activity;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Bundle;

/** Meminta izin rekam layar, lalu meneruskan hasilnya ke layanan. */
public class CaptureActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setShowWhenLocked(true);
        setTurnScreenOn(true);
        if (state == null) {
            startActivityForResult(getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(), 1);
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        Intent intent = new Intent(this, CoreService.class)
                .setAction(CoreService.ACTION_PROJECTION)
                .putExtra("code", result)
                .putExtra("data", result == RESULT_OK ? data : null);
        startForegroundService(intent);
        finish();
    }
}
