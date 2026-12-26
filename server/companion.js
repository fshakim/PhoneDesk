// Sisi laptop untuk aplikasi pendamping di HP (tanpa debug USB).
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { adb, loadConfig, parseIpAddresses, parseTailscale, run, shell, updateConfig, TAILSCALE } from './adb.js';
import { QUALITY, Reader } from './scrcpy.js';

export const PORT = 27185;
export const PACKAGE = 'id.phonedesk.companion';
const APK = fileURLToPath(new URL('../vendor/phonedesk-companion.apk', import.meta.url));
const MAGIC = Buffer.from('PDSK1');
const JSON_FRAME = 1;
const VIDEO_FRAME = 2;

// --- Saluran terenkripsi (pasangannya: android/.../Channel.java) -----------

export function deriveKey(keyHex, label, clientNonce, serverNonce) {
  return createHmac('sha256', Buffer.from(keyHex, 'hex')).update(label).update(clientNonce).update(serverNonce).digest();
}

function iv(counter) {
  const b = Buffer.alloc(12);
  b.writeBigUInt64BE(BigInt(counter), 4);
  return b;
}

export function seal(key, counter, plain) {
  const cipher = createCipheriv('aes-256-gcm', key, iv(counter));
  const body = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

export function open(key, counter, body) {
  const decipher = createDecipheriv('aes-256-gcm', key, iv(counter));
  decipher.setAuthTag(body.subarray(body.length - 16));
  return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]);
}

function dial(host, port, timeout) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const fail = (e) => {
      socket.destroy();
      reject(e || new Error('waktu habis'));
    };
    socket.setTimeout(timeout, () => fail());
    socket.once('error', fail);
    socket.once('connect', () => {
      socket.setTimeout(0);
      socket.removeListener('error', fail);
      socket.on('error', () => {});
      socket.setNoDelay(true);
      resolve(socket);
    });
  });
}

// --- Daftar HP yang sudah dipasangkan --------------------------------------

export const companions = () => loadConfig().companions || [];

function save(list) {
  updateConfig({ companions: list });
}

export function forget(id) {
  save(companions().filter((c) => c.id !== id));
  reachable.delete(id);
}

export function addCompanion({ name, hosts, key, port = PORT, device }) {
  const list = companions();
  const same = list.find((c) => c.key === key || (device && c.device === device));
  const companion = {
    id: same?.id || randomUUID(),
    name,
    hosts: [...new Set(hosts)],
    key,
    port,
    device,
  };
  save([companion, ...list.filter((c) => c.id !== companion.id)]);
  return companion;
}

export function addByCode(host, code) {
  const key = String(code).replace(/[\s-]/g, '').toLowerCase();
  const h = String(host).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(h)) throw new Error('Alamat IP / nama host tidak valid');
  if (!/^[0-9a-f]{32}$/.test(key)) throw new Error('Kode pasangan harus 32 karakter seperti yang tampil di aplikasi HP');
  return addCompanion({ name: h, hosts: [h], key });
}

const reachable = new Map(); // id -> boolean

export async function probe() {
  await Promise.all(
    companions().map(async (c) => {
      const results = await Promise.all(
        c.hosts.map((host) => dial(host, c.port, 2500).then((s) => (s.destroy(), true), () => false)),
      );
      reachable.set(c.id, results.includes(true));
    }),
  );
}

export const serialOf = (c) => `app:${c.id}`;

export const companionDevices = () =>
  companions().map((c) => ({
    serial: serialOf(c),
    state: reachable.get(c.id) ? 'device' : 'offline',
    model: c.name,
    network: true,
    app: true,
    hosts: c.hosts,
  }));

// --- Sesi ------------------------------------------------------------------

// Peristiwa: name, size, packet (biner siap kirim), message, close
export class CompanionSession extends EventEmitter {
  #companion;
  #quality;
  #video;
  version = 1;
  #socket;
  #sendKey;
  #sent = 0;
  #stopped = false;
  #ping;

  // video: false dipakai mode adb, yang hanya butuh notifikasi dan panduan layar kunci.
  constructor(serial, quality = 'sedang', { video = true } = {}) {
    super();
    this.#video = video;
    this.#companion = companions().find((c) => serialOf(c) === serial);
    this.#quality = QUALITY[quality] || QUALITY.sedang;
  }

  async start() {
    const c = this.#companion;
    if (!c) throw new Error('Pasangan HP tidak ditemukan');
    const attempts = c.hosts.map((host) => dial(host, c.port, 6000));
    this.#socket = await Promise.any(attempts).catch(() => {
      throw new Error('Aplikasi di HP tidak bisa dihubungi. Pastikan PhoneDesk di HP menyala dan satu Wi-Fi / Tailscale aktif.');
    });
    for (const attempt of attempts) attempt.then((s) => s !== this.#socket && s.destroy(), () => {});
    if (this.#stopped) return this.#socket.destroy();
    const reader = new Reader(this.#socket);

    const clientNonce = randomBytes(16);
    this.#socket.write(Buffer.concat([MAGIC, clientNonce]));
    const serverNonce = Buffer.from(await reader.read(16));
    this.#sendKey = deriveKey(c.key, 'c2s', clientNonce, serverNonce);
    const receiveKey = deriveKey(c.key, 's2c', clientNonce, serverNonce);
    this.command({ t: 'hello', ...this.#quality, video: this.#video });

    this.#socket.setTimeout(15000, () => this.stop('HP tidak merespons'));
    this.#ping = setInterval(() => this.command({ t: 'ping' }), 5000);

    let received = 0;
    let greeted;
    const greeting = new Promise((resolve, reject) => (greeted = { resolve, reject }));
    const loop = async () => {
      while (!this.#stopped) {
        const length = (await reader.read(4)).readUInt32BE(0);
        if (length < 17 || length > 8 * 1024 * 1024) throw new Error('Data dari HP tidak valid');
        const frame = open(receiveKey, received++, await reader.read(length));
        if (frame[0] === VIDEO_FRAME) this.emit('packet', frame.subarray(1));
        else if (frame[0] === JSON_FRAME) this.#onMessage(JSON.parse(frame.subarray(1)), greeted);
      }
    };
    loop().catch((e) => {
      // Sambungan ditutup sebelum ada jawaban: hampir pasti kuncinya beda.
      const error = received ? e : new Error('HP menolak pasangan ini. Pasang ulang aplikasi pendamping atau masukkan kode yang baru.');
      greeted.reject(error);
      this.stop(error.message);
    });
    await greeting;
  }

  #onMessage(m, greeted) {
    if (m.t === 'hello') {
      this.version = m.v || 1;
      // HP melaporkan alamatnya sendiri, jadi IP baru (Wi-Fi lain, Tailscale) ikut tersimpan.
      const ips = (m.ips || []).filter((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip));
      const names = this.#companion.hosts.filter((h) => !/^\d+\./.test(h));
      addCompanion({ ...this.#companion, name: String(m.name || this.#companion.name), hosts: [...ips, ...names, ...this.#companion.hosts].slice(0, 6) });
      this.emit('name', String(m.name));
      greeted.resolve();
    } else if (m.t !== 'pong') this.emit('message', m);
  }

  command(message) {
    if (!this.#sendKey || !this.#socket?.writable) return;
    const data = Buffer.from(JSON.stringify(message));
    this.#socket.write(seal(this.#sendKey, this.#sent++, Buffer.concat([Buffer.from([JSON_FRAME]), data])));
  }

  stop(reason = '') {
    if (this.#stopped) return;
    this.#stopped = true;
    clearInterval(this.#ping);
    this.#socket?.destroy();
    this.emit('close', reason);
  }
}

// --- Pemasangan lewat kabel ------------------------------------------------

export async function install(serial, progress = () => {}) {
  progress('Memasang aplikasi di HP… lihat layar HP bila muncul konfirmasi.');
  // Pasang untuk pengguna yang sedang aktif. Tanpa ini, HP dengan pengguna kedua (mis. Ruang Aman Xiaomi)
  // yang pernah menghapus aplikasinya di ruang utama hanya memperbarui salinan di ruang kedua.
  const user = (await shell(serial, 'am get-current-user')).trim().match(/^\d+$/)?.[0] || '0';
  try {
    await adb(['-s', serial, 'install', '-r', '-g', '--user', user, APK], { timeout: 180000 });
  } catch (e) {
    if (/UPDATE_INCOMPATIBLE|signatures do not match/i.test(e.message)) {
      throw new Error('Versi lama ditandatangani kunci lain. Hapus aplikasi PhoneDesk di HP lalu coba lagi.');
    }
    throw new Error(`Pemasangan gagal: ${e.message}`);
  }

  progress('Memberi izin…');
  const failed = [];
  const attempt = async (label, command) => {
    try {
      const out = await shell(serial, command);
      if (/exception|error:/i.test(out)) failed.push(label);
    } catch {
      failed.push(label);
    }
  };
  const control = `${PACKAGE}/${PACKAGE}.ControlService`;
  await attempt('rekam layar', `appops set ${PACKAGE} PROJECT_MEDIA allow`);
  // HyperOS/MIUI tidak menjalankan layanan notifikasi tanpa izin "Mulai otomatis" (operasi 10008).
  // Harus sebelum izin notifikasi: kalau terbalik, sistem menolak layanannya dan tidak mencoba lagi.
  if (/xiaomi/i.test(await shell(serial, 'getprop ro.product.manufacturer'))) {
    await attempt('mulai otomatis', `appops set ${PACKAGE} 10008 allow`);
  }
  // Cabut dulu lalu izinkan lagi: setelah APK diperbarui, layanan notifikasi kadang tidak tersambung ulang.
  const listener = `${PACKAGE}/${PACKAGE}.NotifService`;
  await attempt('notifikasi', `cmd notification disallow_listener ${listener}; sleep 1; cmd notification allow_listener ${listener}`);
  await attempt('rotasi', `appops set ${PACKAGE} WRITE_SETTINGS allow`);
  await attempt('tanpa penghematan baterai', `dumpsys deviceidle whitelist +${PACKAGE}`);
  const enabled = (await shell(serial, 'settings get secure enabled_accessibility_services')).trim();
  // Nama layanan hanya berisi huruf, titik, garis miring, dan titik dua.
  const others = (enabled && enabled !== 'null' ? enabled.split(':') : []).filter((s) => s !== control && /^[\w./$]+$/.test(s));
  const set = (list) => `settings put secure enabled_accessibility_services '${list.join(':')}'`;
  // Matikan dulu lalu nyalakan lagi, supaya konfigurasi dari versi APK baru dibaca ulang.
  await attempt('aksesibilitas', `${set(others)}; sleep 1; ${set([...others, control])} && settings put secure accessibility_enabled 1`);

  progress('Memasangkan…');
  const key = companions().find((c) => c.device === serial)?.key || randomBytes(16).toString('hex');
  await shell(serial, `am start -n ${PACKAGE}/.MainActivity`);
  const out = await shell(serial, `am broadcast -f 32 -n ${PACKAGE}/.PairReceiver --es key ${key}`);
  if (!/result=1\b/.test(out)) throw new Error(`Aplikasi terpasang, tetapi pemasangan kunci gagal: ${out.trim()}`);

  const name = (await shell(serial, 'getprop ro.product.model')).trim() || 'HP Android';
  const hosts = parseIpAddresses(await shell(serial, 'ip -o -f inet addr show')).map((i) => i.ip);
  // Kalau Tailscale sedang mati saat memasang, cari HP ini di daftar Tailscale laptop.
  try {
    const peers = parseTailscale(await run(TAILSCALE, ['status', '--json']));
    hosts.push(...peers.filter((p) => p.name.toLowerCase() === name.toLowerCase()).map((p) => p.host));
  } catch {
    // Tailscale tidak dipakai
  }
  if (!hosts.length) throw new Error('HP belum punya alamat IP. Nyalakan Wi-Fi atau Tailscale lalu pasang lagi.');
  const companion = addCompanion({ name, hosts, key, device: serial });
  return { companion, failed };
}
