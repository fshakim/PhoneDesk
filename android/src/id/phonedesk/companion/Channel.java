package id.phonedesk.companion;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Saluran terenkripsi (AES-256-GCM) dengan kunci sesi turunan dari kunci pasangan.
 * Harus sama persis dengan server/companion.js di laptop.
 */
final class Channel {
    static final int JSON = 1;
    static final int VIDEO = 2;
    private static final byte[] MAGIC = "PDSK1".getBytes(StandardCharsets.US_ASCII);

    private final DataInputStream in;
    private final OutputStream out;
    private final SecretKeySpec receiveKey;
    private final SecretKeySpec sendKey;
    private final Cipher decrypt;
    private final Cipher encrypt;
    private long received;
    private long sent;

    Channel(Socket socket, String pairingKey) throws IOException, GeneralSecurityException {
        in = new DataInputStream(socket.getInputStream());
        out = socket.getOutputStream();
        byte[] magic = new byte[MAGIC.length];
        in.readFully(magic);
        if (!Arrays.equals(magic, MAGIC)) throw new IOException("bukan PhoneDesk");
        byte[] clientNonce = new byte[16];
        in.readFully(clientNonce);
        byte[] serverNonce = new byte[16];
        new SecureRandom().nextBytes(serverNonce);
        out.write(serverNonce);
        out.flush();

        byte[] key = new byte[pairingKey.length() / 2];
        for (int i = 0; i < key.length; i++) {
            key[i] = (byte) Integer.parseInt(pairingKey.substring(i * 2, i * 2 + 2), 16);
        }
        receiveKey = derive(key, "c2s", clientNonce, serverNonce);
        sendKey = derive(key, "s2c", clientNonce, serverNonce);
        decrypt = Cipher.getInstance("AES/GCM/NoPadding");
        encrypt = Cipher.getInstance("AES/GCM/NoPadding");
    }

    private static SecretKeySpec derive(byte[] key, String label, byte[] a, byte[] b) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        mac.update(label.getBytes(StandardCharsets.US_ASCII));
        mac.update(a);
        mac.update(b);
        return new SecretKeySpec(mac.doFinal(), "AES");
    }

    private static GCMParameterSpec iv(long counter) {
        return new GCMParameterSpec(128, ByteBuffer.allocate(12).putInt(0).putLong(counter).array());
    }

    /** Mengembalikan isi frame; byte pertama adalah jenisnya. Gagal bila kuncinya salah. */
    byte[] read(int maxLength) throws IOException, GeneralSecurityException {
        int length = in.readInt();
        if (length < 17 || length > maxLength) throw new IOException("panjang frame tidak valid");
        byte[] data = new byte[length];
        in.readFully(data);
        decrypt.init(Cipher.DECRYPT_MODE, receiveKey, iv(received++));
        return decrypt.doFinal(data);
    }

    /** Hanya dipanggil dari satu utas penulis. */
    void write(byte[] frame) throws IOException, GeneralSecurityException {
        encrypt.init(Cipher.ENCRYPT_MODE, sendKey, iv(sent++));
        byte[] data = encrypt.doFinal(frame);
        out.write(ByteBuffer.allocate(4).putInt(data.length).array());
        out.write(data);
        out.flush();
    }
}
