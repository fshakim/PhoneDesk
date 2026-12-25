package id.phonedesk.companion;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.Closeable;
import java.io.IOException;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.LinkedBlockingDeque;
import java.util.concurrent.atomic.AtomicLong;

/** Satu sambungan laptop yang sudah terbukti memegang kunci pasangan. */
final class Session {
    private static final int MAX_QUEUED_VIDEO = 1_500_000;

    private final CoreService service;
    private final Socket socket;
    private final Channel channel;
    private final LinkedBlockingDeque<byte[]> queue = new LinkedBlockingDeque<>();
    private final AtomicLong queuedVideo = new AtomicLong();
    private boolean dropping;
    private volatile boolean closed;
    private Thread writer;

    int maxSize = 1280;
    int bitRate = 4_000_000;
    int maxFps = 30;

    Session(CoreService service, Socket socket, Channel channel) {
        this.service = service;
        this.socket = socket;
        this.channel = channel;
    }

    void quality(int maxSize, int bitRate, int maxFps) {
        this.maxSize = Math.max(320, Math.min(maxSize, 2560));
        this.bitRate = Math.max(200_000, Math.min(bitRate, 20_000_000));
        this.maxFps = Math.max(5, Math.min(maxFps, 60));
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
                byte[] frame = queue.take();
                if (frame[0] == Channel.VIDEO) queuedVideo.addAndGet(-frame.length);
                channel.write(frame);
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
        if (!closed) queue.add(frame);
    }

    /**
     * Antrekan frame video. Saat jaringan lambat, frame dibuang sampai key frame berikutnya.
     * Mengembalikan true bila pemanggil perlu meminta key frame baru.
     */
    boolean video(boolean config, boolean key, long pts, ByteBuffer data) {
        if (closed) return false;
        if (!config) {
            if (dropping && !key) return false;
            if (!key && queuedVideo.get() > MAX_QUEUED_VIDEO) {
                dropping = true;
                return true;
            }
            dropping = false;
        }
        byte[] frame = new byte[10 + data.remaining()];
        ByteBuffer header = ByteBuffer.wrap(frame);
        header.put((byte) Channel.VIDEO).put((byte) ((config ? 1 : 0) | (key ? 2 : 0))).putLong(pts);
        header.put(data);
        queuedVideo.addAndGet(frame.length);
        queue.add(frame);
        return false;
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
