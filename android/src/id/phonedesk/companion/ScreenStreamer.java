package id.phonedesk.companion;

import android.content.Context;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.media.projection.MediaProjection;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Display;
import android.view.Surface;
import android.view.WindowManager;

import java.io.IOException;
import java.nio.ByteBuffer;

/** Merekam layar ke encoder H.264 dan menyerahkan hasilnya ke sesi. */
final class ScreenStreamer implements DisplayManager.DisplayListener {
    // Satu VirtualDisplay per MediaProjection (wajib sejak Android 14), dipakai ulang.
    private static VirtualDisplay display;

    private final Context context;
    private final MediaProjection projection;
    private final Session session;
    private final DisplayManager displays;
    private final Point screen;
    private MediaCodec codec;
    private Surface surface;
    private Thread drain;
    private volatile boolean running;

    ScreenStreamer(Context context, MediaProjection projection, Session session) {
        this.context = context;
        this.projection = projection;
        this.session = session;
        this.displays = context.getSystemService(DisplayManager.class);
        this.screen = screenSize(context);
    }

    @SuppressWarnings("deprecation")
    static Point screenSize(Context context) {
        Point size = new Point();
        DisplayManager displays = context.getSystemService(DisplayManager.class);
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealSize(size);
        return size;
    }

    void start() {
        float scale = Math.min(1f, (float) session.maxSize / Math.max(screen.x, screen.y));
        int width = Math.round(screen.x * scale) / 8 * 8;
        int height = Math.round(screen.y * scale) / 8 * 8;
        try {
            MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height);
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface);
            format.setInteger(MediaFormat.KEY_BIT_RATE, session.bitRate);
            format.setInteger(MediaFormat.KEY_FRAME_RATE, session.maxFps);
            format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 5);
            format.setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 200_000);
            format.setFloat("max-fps-to-encoder", session.maxFps);
            format.setInteger(MediaFormat.KEY_PRIORITY, 0); // waktu nyata
            codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            surface = codec.createInputSurface();
            codec.start();

            int dpi = context.getResources().getDisplayMetrics().densityDpi;
            if (display == null) {
                display = projection.createVirtualDisplay("PhoneDesk", width, height, dpi,
                        DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, null);
            } else {
                display.resize(width, height, dpi);
                display.setSurface(surface);
            }
        } catch (IOException | RuntimeException e) {
            Log.w(CoreService.TAG, "encoder gagal", e);
            session.send(CoreService.message("error", "msg", "Encoder video gagal: " + e.getMessage()));
            stop();
            return;
        }
        session.send(CoreService.message("size", "w", width));
        running = true;
        drain = new Thread(this::drainLoop, "pd-video");
        drain.start();
        displays.registerDisplayListener(this, new Handler(Looper.getMainLooper()));
    }

    private void drainLoop() {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        int bitRate = session.bitRate;
        try {
            while (running) {
                int index = codec.dequeueOutputBuffer(info, 100_000);
                if (index < 0) continue;
                ByteBuffer data = codec.getOutputBuffer(index);
                if (data != null && info.size > 0) {
                    data.position(info.offset);
                    data.limit(info.offset + info.size);
                    boolean config = (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0;
                    boolean key = (info.flags & MediaCodec.BUFFER_FLAG_KEY_FRAME) != 0;
                    if (session.video(config, key, info.presentationTimeUs, data)) requestKeyFrame();
                }
                codec.releaseOutputBuffer(index, false);
                if (session.currentBitRate() != bitRate) {
                    bitRate = session.currentBitRate();
                    Bundle parameters = new Bundle();
                    parameters.putInt(MediaCodec.PARAMETER_KEY_VIDEO_BITRATE, bitRate);
                    codec.setParameters(parameters);
                }
            }
        } catch (IllegalStateException e) {
            if (running) Log.w(CoreService.TAG, "encoder berhenti", e);
        }
    }

    private void requestKeyFrame() {
        Bundle parameters = new Bundle();
        parameters.putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0);
        codec.setParameters(parameters);
    }

    void stop() {
        running = false;
        displays.unregisterDisplayListener(this);
        if (display != null) display.setSurface(null);
        if (drain != null) {
            try {
                drain.join(1000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            drain = null;
        }
        if (codec != null) {
            try {
                codec.stop();
            } catch (IllegalStateException ignored) {
                // belum sempat berjalan
            }
            codec.release();
            codec = null;
        }
        if (surface != null) surface.release();
        surface = null;
    }

    static void releaseDisplay() {
        if (display != null) display.release();
        display = null;
    }

    @Override
    public void onDisplayChanged(int id) {
        // HP diputar: mulai ulang encoder dengan ukuran baru.
        if (id == Display.DEFAULT_DISPLAY && running && !screenSize(context).equals(screen)) {
            running = false;
            CoreService core = CoreService.instance;
            if (core != null) core.restartStream();
        }
    }

    @Override
    public void onDisplayAdded(int id) {
    }

    @Override
    public void onDisplayRemoved(int id) {
    }
}
