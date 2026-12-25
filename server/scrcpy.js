// Klien protokol scrcpy-server 4.0: video H.264 + soket kendali.
import { EventEmitter } from 'node:events';
import { randomInt } from 'node:crypto';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { adb, spawnShell } from './adb.js';

// Versi harus sama persis dengan file vendor/scrcpy-server.
export const SERVER_VERSION = '4.0';
const SERVER_FILE = fileURLToPath(new URL('../vendor/scrcpy-server', import.meta.url));
const DEVICE_PATH = '/data/local/tmp/phonedesk-scrcpy-server.jar';

export const QUALITY = {
  hemat: { maxSize: 800, bitRate: 1_500_000, maxFps: 24 },
  sedang: { maxSize: 1280, bitRate: 4_000_000, maxFps: 40 },
  tinggi: { maxSize: 1920, bitRate: 10_000_000, maxFps: 60 },
};

// Membaca soket per blok berukuran pasti.
export class Reader {
  #chunks = [];
  #length = 0;
  #waiting = null;
  #error = null;

  constructor(stream) {
    stream.on('data', (c) => {
      this.#chunks.push(c);
      this.#length += c.length;
      this.#flush();
    });
    const fail = (e) => {
      this.#error ||= e || new Error('Sambungan ke HP terputus');
      this.#flush();
    };
    stream.on('error', fail);
    stream.on('close', () => fail());
  }

  read(n) {
    return new Promise((resolve, reject) => {
      this.#waiting = { n, resolve, reject };
      this.#flush();
    });
  }

  #flush() {
    const w = this.#waiting;
    if (!w) return;
    if (this.#length >= w.n) {
      const all = this.#chunks.length === 1 ? this.#chunks[0] : Buffer.concat(this.#chunks);
      this.#chunks = all.length > w.n ? [all.subarray(w.n)] : [];
      this.#length -= w.n;
      this.#waiting = null;
      w.resolve(all.subarray(0, w.n));
    } else if (this.#error) {
      this.#waiting = null;
      w.reject(this.#error);
    }
  }
}

// --- Pesan kendali -------------------------------------------------------

const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));

function position(buf, offset, { x, y, w, h }) {
  buf.writeInt32BE(Math.round(clamp(x, -65535, 65535)), offset);
  buf.writeInt32BE(Math.round(clamp(y, -65535, 65535)), offset + 4);
  buf.writeUInt16BE(clamp(w, 0, 65535), offset + 8);
  buf.writeUInt16BE(clamp(h, 0, 65535), offset + 10);
}

const fixed16 = (v) => Math.round(clamp(v, -1, 1) * 0x7fff);

export const encode = {
  key(action, keycode, meta = 0) {
    const b = Buffer.alloc(14);
    b.writeUInt8(0, 0);
    b.writeUInt8(action, 1);
    b.writeInt32BE(keycode, 2);
    b.writeInt32BE(meta, 10);
    return b;
  },
  text(text) {
    const data = Buffer.from(text, 'utf8');
    const b = Buffer.alloc(5);
    b.writeUInt8(1, 0);
    b.writeUInt32BE(data.length, 1);
    return Buffer.concat([b, data]);
  },
  touch({ action, ...pos }) {
    const b = Buffer.alloc(32);
    b.writeUInt8(2, 0);
    b.writeUInt8(action, 1);
    b.writeBigInt64BE(-2n, 2); // jari generik
    position(b, 10, pos);
    b.writeUInt16BE(action === 1 ? 0 : 0xffff, 22);
    return b;
  },
  scroll({ dx, dy, ...pos }) {
    const b = Buffer.alloc(21);
    b.writeUInt8(3, 0);
    position(b, 1, pos);
    b.writeInt16BE(fixed16(dx / 16), 13);
    b.writeInt16BE(fixed16(dy / 16), 15);
    return b;
  },
  backOrScreenOn: (action) => Buffer.from([4, action]),
  notificationPanel: () => Buffer.from([5]),
  settingsPanel: () => Buffer.from([6]),
  collapsePanels: () => Buffer.from([7]),
  clipboard(text, paste) {
    const data = Buffer.from(text, 'utf8');
    const b = Buffer.alloc(14);
    b.writeUInt8(9, 0);
    b.writeUInt8(paste ? 1 : 0, 9);
    b.writeUInt32BE(data.length, 10);
    return Buffer.concat([b, data]);
  },
  screenPower: (on) => Buffer.from([10, on ? 1 : 0]),
  startApp(name) {
    const data = Buffer.from(name, 'utf8').subarray(0, 255);
    return Buffer.concat([Buffer.from([16, data.length]), data]);
  },
};

// --- Sesi mirroring ------------------------------------------------------

// Peristiwa: name, size, packet, clipboard, close
export class Session extends EventEmitter {
  #serial;
  #quality;
  #process;
  #video;
  #control;
  #port;
  #log = '';
  #stopped = false;

  constructor(serial, quality = 'sedang') {
    super();
    this.#serial = serial;
    this.#quality = QUALITY[quality] || QUALITY.sedang;
  }

  async start() {
    const serial = this.#serial;
    await adb(['-s', serial, 'push', SERVER_FILE, DEVICE_PATH], { timeout: 60000 });
    const scid = randomInt(1, 0x7fffffff).toString(16).padStart(8, '0');
    this.#port = Number((await adb(['-s', serial, 'forward', 'tcp:0', `localabstract:scrcpy_${scid}`])).trim());
    if (this.#stopped) return this.#cleanup();

    const q = this.#quality;
    this.#process = spawnShell(serial, [
      `CLASSPATH=${DEVICE_PATH}`, 'app_process', '/', 'com.genymobile.scrcpy.Server', SERVER_VERSION,
      `scid=${scid}`, 'log_level=info', 'tunnel_forward=true', 'audio=false', 'control=true',
      'video_codec=h264', `max_size=${q.maxSize}`, `video_bit_rate=${q.bitRate}`, `max_fps=${q.maxFps}`,
    ]);
    const collect = (c) => (this.#log = (this.#log + c).slice(-2000));
    this.#process.stdout.on('data', collect);
    this.#process.stderr.on('data', collect);
    this.#process.on('exit', () => setTimeout(() => this.stop('Server di HP berhenti'), 300));

    const video = await this.#openVideo();
    this.#video = video.socket;
    this.#control = await this.#open();
    if (this.#stopped) return this.#cleanup();
    this.#readDeviceMessages(new Reader(this.#control));

    const reader = video.reader;
    const name = (await reader.read(64)).toString('utf8').replace(/\0+$/, '');
    this.emit('name', name);
    await reader.read(4); // id codec
    this.#readVideo(reader).catch((e) => this.stop(e.message));
  }

  #open() {
    return new Promise((resolve, reject) => {
      const socket = net.connect(this.#port, '127.0.0.1');
      socket.setNoDelay(true);
      socket.on('error', reject);
      socket.once('connect', () => resolve(socket));
    });
  }

  // adb menerima koneksi walau server di HP belum siap; tunggu byte penanda.
  async #openVideo() {
    for (let i = 0; i < 100 && !this.#stopped; i++) {
      const socket = await this.#open();
      const reader = new Reader(socket);
      try {
        await reader.read(1);
        return { socket, reader };
      } catch {
        socket.destroy();
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    throw new Error(`Server di HP tidak merespons. ${this.#log.trim()}`);
  }

  async #readVideo(reader) {
    while (!this.#stopped) {
      const header = await reader.read(12);
      if (header[0] & 0x80) {
        this.emit('size', { w: header.readUInt32BE(4), h: header.readUInt32BE(8) });
        continue;
      }
      const flags = header.readBigUInt64BE(0);
      const data = await reader.read(header.readUInt32BE(8));
      this.emit('packet', {
        config: (header[0] & 0x40) !== 0,
        key: (header[0] & 0x20) !== 0,
        pts: flags & ((1n << 61n) - 1n),
        data,
      });
    }
  }

  async #readDeviceMessages(reader) {
    try {
      while (!this.#stopped) {
        const type = (await reader.read(1))[0];
        if (type === 0) {
          const length = (await reader.read(4)).readUInt32BE(0);
          this.emit('clipboard', (await reader.read(length)).toString('utf8'));
        } else if (type === 1) {
          await reader.read(8);
        } else if (type === 2) {
          await reader.read((await reader.read(4)).readUInt16BE(2));
        } else break;
      }
    } catch {
      // soket ditutup; penutupan ditangani oleh pembaca video
    }
  }

  send(message) {
    if (this.#control?.writable) this.#control.write(message);
  }

  // Terjemahkan perintah dari antarmuka ke pesan kendali scrcpy.
  command(m) {
    switch (m.t) {
      case 'touch':
        this.send(encode.touch(m));
        break;
      case 'scroll':
        this.send(encode.scroll(m));
        break;
      case 'key':
        this.send(encode.key(0, m.code | 0, m.meta | 0));
        this.send(encode.key(1, m.code | 0, m.meta | 0));
        break;
      case 'back':
        this.send(encode.backOrScreenOn(0));
        this.send(encode.backOrScreenOn(1));
        break;
      case 'text': {
        const text = String(m.text);
        // Injeksi teks Android hanya andal untuk ASCII; selain itu pakai tempel.
        if (/^[\x20-\x7e]{1,300}$/.test(text)) this.send(encode.text(text));
        else this.send(encode.clipboard(text.slice(0, 50000), true));
        break;
      }
      case 'paste':
        this.send(encode.clipboard(String(m.text).slice(0, 50000), true));
        break;
      case 'screen':
        this.send(encode.screenPower(!!m.on));
        break;
      case 'panel':
        this.send(m.name === 'settings' ? encode.settingsPanel() : m.name === 'close' ? encode.collapsePanels() : encode.notificationPanel());
        break;
      case 'openApp':
      case 'openNotification':
        if (/^[\w.]+$/.test(m.pkg)) this.send(encode.startApp(m.pkg));
        break;
    }
  }

  stop(reason = '') {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#cleanup();
    const detail = this.#log.match(/ERROR: .*/)?.[0];
    this.emit('close', [reason, detail].filter(Boolean).join(' — '));
  }

  #cleanup() {
    this.#video?.destroy();
    this.#control?.destroy();
    this.#process?.kill();
    if (this.#port) adb(['-s', this.#serial, 'forward', '--remove', `tcp:${this.#port}`]).catch(() => {});
    this.#port = 0;
  }
}
