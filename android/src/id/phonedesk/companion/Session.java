package id.phonedesk.companion;

import android.os.SystemClock;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.Closeable;
import java.io.IOException;
import java.net.Socket;
import java.net.SocketException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.LinkedBlockingDeque;

/** Satu sambungan laptop yang sudah terbukti memegang kunci pasangan. */
final class Session {
    // Antrean selama ini: turunkan bitrate lebih dulu. Kalau tetap menumpuk, buang video yang basi.
    private static final long SLOW_VIDEO_LAG_MS = 100;
    private static final long MAX_VIDEO_LAG_MS = 350;
    private static final int MIN_BIT_RATE = 500_000;
    // Buffer kirim kecil, supaya antrean terlihat di sini dan bukan menumpuk di kernel.
    private static final int SEND_BUFFER = 48 * 1024;

    private static final class Item {
        final byte[] frame;
        final boolean delta; // frame video yang boleh dibuang
        final long at = SystemClock.uptimeMillis();

        Item(byte[] frame, boolean delta) {
            this.frame = frame;
            this.delta = delta;
        }
    }

    private final CoreService service;
    private final Socket socket;
    private final Channel channel;
    private final LinkedBlockingDeque<Item> queue = new LinkedBlockingDeque<>();
    private boolean dropping;
    private volatile int currentBitRate = 4_000_000;
    private long congestedAt;
    private long adjustedAt;
    private volatile boolean closed;
    private Thread writer;

    int maxSize = 1280;
    int bitRate = 4_000_000;
    int maxFps = 30;
    boolean wantsVideo = true; // false: laptop hanya butuh notifikasi dan panduan layar kunci

    Session(CoreService service, Socket socket, Channel channel) {
        this.service = service;
        this.socket = socket;
        this.channel = channel;
        try {
            socket.setSendBufferSize(SEND_BUFFER);
        } catch (SocketException ignored) {
            // pakai ukuran bawaan
        }
    }

    void quality(int maxSize, int bitRate, int maxFps) {
        this.maxSize = Math.max(320, Math.min(maxSize, 2560));
        this.bitRate = Math.max(200_000, Math.min(bitRate, 20_000_000));
        this.maxFps = Math.max(5, Math.min(maxFps, 60));
        currentBitRate = this.bitRate;
    }

    static JSONObject json(byte[] frame) throws IOException, JSONException {
        if (frame.length < 1 || frame[0] != Channel.JSON) throw new IOException("frame tidak dikenal");
        return new JSONObject(new String(frame, 1, frame.length - 1, StandardCharsets.UTF_8));
    }

    /** Membaca perintah sampai sambungan putus. */
    void run() {
        writer = new Thread(this::writeLoop, "pd-write");
        writer.start();
        try {
            socket.setSoTimeout(20_000); // laptop mengirim ping tiap 5 detik
            while (!closed) service.command(this, json(channel.read(1 << 20)));
        } catch (Exception ignored) {
            // sambungan putus
        } finally {
            close();
            service.onSessionClosed(this);
        }
    }

    private void writeLoop() {
        try {
            while (!closed) {
                channel.write(queue.take().frame);
            }
        } catch (Exception ignored) {
            close();
        }
    }

    void send(JSONObject object) {
        byte[] data = object.toString().getBytes(StandardCharsets.UTF_8);
        byte[] frame = new byte[data.length + 1];
        frame[0] = Channel.JSON;
        System.arraycopy(data, 0, frame, 1, data.length);
        if (!closed) queue.add(new Item(frame, false));
    }

    /**
     * Antrekan frame video. Saat jaringan tidak sanggup, frame yang basi dibuang dan bitrate diturunkan
     * agar tampilan tetap mengikuti HP. Mengembalikan true bila pemanggil perlu meminta key frame baru.
     */
    boolean video(boolean config, boolean key, long pts, ByteBuffer data) {
        if (closed) return false;
        boolean needKey = false;
        if (!config) {
            long now = SystemClock.uptimeMillis();
            Item head = queue.peek();
            long lag = head == null ? 0 : now - head.at;
            if (lag > MAX_VIDEO_LAG_MS) {
                queue.removeIf(item -> item.delta);
                congestedAt = now;
                adjust(now, 0.7f);
                dropping = true;
                needKey = !key;
            } else if (lag > SLOW_VIDEO_LAG_MS) {
                congestedAt = now;
                adjust(now, 0.8f);
            } else if (now - congestedAt > 3000) {
                adjust(now, 1.15f);
            }
            if (dropping && !key) return needKey;
            dropping = false;
        }
        byte[] frame = new byte[10 + data.remaining()];
        ByteBuffer header = ByteBuffer.wrap(frame);
        header.put((byte) Channel.VIDEO).put((byte) ((config ? 1 : 0) | (key ? 2 : 0))).putLong(pts);
        header.put(data);
        queue.add(new Item(frame, !config && !key));
        return false;
    }

    /** Turunkan paling sering dua kali per detik, naikkan paling sering sekali. */
    private void adjust(long now, float factor) {
        if (now - adjustedAt < (factor < 1 ? 500 : 1000)) return;
        adjustedAt = now;
        currentBitRate = Math.max(Math.min(MIN_BIT_RATE, bitRate), Math.min((int) (currentBitRate * factor), bitRate));
    }

    int currentBitRate() {
        return currentBitRate;
    }

    void close() {
        closed = true;
        closeQuietly(socket);
        if (writer != null) writer.interrupt();
    }

    static void closeQuietly(Closeable c) {
        try {
            c.close();
        } catch (IOException ignored) {
            // sudah tertutup
        }
    }
}
