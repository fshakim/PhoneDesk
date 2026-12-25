// Server lokal PhoneDesk. Hanya mendengarkan di 127.0.0.1.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import * as device from './adb.js';
import * as companion from './companion.js';
import { createNotifier, watchNotifications } from './notifications.js';
import { Session } from './scrcpy.js';

const PORT = Number(process.env.PHONEDESK_PORT || 27184);
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const AUTO_EXIT = process.argv.includes('--auto-exit');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const FILES = new Set(['index.html', 'app.js', 'style.css', 'icon.svg']);

// Token mencegah halaman web atau pengguna lain di laptop ini mengendalikan HP.
function loadToken() {
  const file = join(device.CONFIG_DIR, 'token');
  try {
    const token = readFileSync(file, 'utf8').trim();
    if (token.length >= 32) return token;
  } catch {
    // belum ada
  }
  const token = randomBytes(24).toString('hex');
  mkdirSync(device.CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(file, token, { mode: 0o600 });
  chmodSync(file, 0o600);
  return token;
}

const TOKEN = loadToken();
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const validToken = (t) => {
  const a = Buffer.from(String(t || ''));
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
};

const http = createServer(async (req, res) => {
  if (!HOSTS.has(req.headers.host)) return res.writeHead(403).end();
  const name = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
  if (!FILES.has(name)) return res.writeHead(404).end();
  res.writeHead(200, {
    'Content-Type': `${TYPES[extname(name)]}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws://127.0.0.1:* ws://localhost:*",
    'Referrer-Policy': 'no-referrer',
  });
  res.end(await readFile(join(PUBLIC, name)));
});

const wss = new WebSocketServer({
  server: http,
  maxPayload: 1024 * 1024,
  verifyClient: ({ req }) =>
    HOSTS.has(req.headers.host) &&
    req.headers.origin === `http://${req.headers.host}` &&
    validToken(new URL(req.url, 'http://x').searchParams.get('token')),
});

// Sambungkan ulang alamat tersimpan: layanan debug di HP bisa restart (mis. saat kabel
// USB dicabut) dan Wi-Fi bisa putus sebentar.
const paused = new Set(); // diputus sendiri oleh pengguna
let reconnecting = false;
async function reconnectSaved() {
  if (reconnecting) return;
  reconnecting = true;
  try {
    const list = await device.listDevices();
    for (const address of device.savedAddresses().slice(0, 3)) {
      const state = list.find((d) => d.serial === address)?.state;
      // "unauthorized" menunggu pengguna mengetuk Izinkan; jangan diganggu.
      if (paused.has(address) || state === 'device' || state === 'unauthorized') continue;
      const [host, port] = address.split(':');
      await device.connect(host, port).catch(() => {});
    }
  } catch {
    // adb belum siap; dicoba lagi pada putaran berikutnya
  } finally {
    reconnecting = false;
  }
}

// adb boleh tidak ada: HP dengan aplikasi pendamping tidak memerlukannya.
async function allDevices() {
  const usb = await device.listDevices().catch(() => []);
  return [...usb, ...companion.companionDevices()];
}

let exitTimer;
function scheduleExit(ms) {
  clearTimeout(exitTimer);
  if (AUTO_EXIT && wss.clients.size === 0) exitTimer = setTimeout(() => process.exit(0), ms);
}

wss.on('connection', (ws) => {
  clearTimeout(exitTimer);
  let session = null;
  let stopNotifications = null;
  let side = null; // mode adb: sambungan tambahan ke aplikasi pendamping untuk notifikasi
  let desktop = true;
  let serial = null;
  let lastDevices = '';
  let savedRotation = null;

  const send = (msg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg));
  const info = (msg) => send({ t: 'info', msg });
  const fail = (e) => send({ t: 'error', msg: e.message || String(e) });

  async function refreshDevices(force) {
    try {
      const list = await allDevices();
      const json = JSON.stringify(list);
      if (force || json !== lastDevices) send({ t: 'devices', list });
      lastDevices = json;
    } catch (e) {
      fail(e);
    }
  }
  const deviceTimer = setInterval(refreshDevices, 3000);
  refreshDevices(true);

  async function restoreRotation() {
    const r = savedRotation;
    savedRotation = null;
    if (!r) return;
    await device.shell(r.serial, `settings put system user_rotation ${r.user}; settings put system accelerometer_rotation ${r.auto}`);
  }

  // Perintah rotasi scrcpy tidak berefek saat rotasi otomatis aktif, jadi kunci lewat pengaturan.
  async function rotate() {
    if (!serial) return;
    if (savedRotation) return restoreRotation();
    const out = await device.shell(serial, 'settings get system accelerometer_rotation; settings get system user_rotation');
    const [auto, user] = out.trim().split(/\s+/).map((v) => Number(v) || 0);
    savedRotation = { serial, auto, user };
    const target = !auto && user % 2 ? 0 : 1;
    await device.shell(serial, `settings put system accelerometer_rotation 0; settings put system user_rotation ${target}`);
  }

  function stop() {
    restoreRotation().catch(() => {});
    const s = session;
    session = null;
    s?.stop();
    stopNotifications?.();
    stopNotifications = null;
    const link = side;
    side = null;
    link?.stop();
    serial = null;
  }

  // Mode adb tidak bisa membalas atau menghapus notifikasi. Kalau HP ini sudah dipasangi aplikasi
  // pendamping, notifikasi (dan panduan layar kunci) diambil dari sana; bila gagal, tetap lewat adb.
  function attachSide(id, { current, onList, poll }) {
    const link = new companion.CompanionSession(id, 'sedang', { video: false });
    let listing = false;
    side = link;
    link.on('message', (m) => {
      if (side !== link || !current()) return;
      if (m.t === 'notifications') {
        if (!listing) {
          listing = true;
          stopNotifications?.();
          stopNotifications = null;
        }
        onList(m.list);
      } else if (['info', 'error', 'guide'].includes(m.t)) send(m);
    });
    link.on('close', () => {
      if (side !== link) return;
      side = null;
      if (!current()) return;
      send({ t: 'guide', items: [] });
      if (listing) stopNotifications = poll();
    });
    // Aplikasi versi lama tidak mengenal sambungan tanpa video.
    link.start().then(() => link.version < 2 && link.stop(), () => link.stop());
  }

  async function start(target, quality) {
    stop();
    const known = (await allDevices()).find((d) => d.serial === target && d.state === 'device');
    if (!known) return send({ t: 'stopped', reason: 'Perangkat tidak tersedia' });
    serial = target;
    const s = known.app ? new companion.CompanionSession(target, quality) : new Session(target, quality);
    session = s;
    const current = () => s === session && ws.readyState === ws.OPEN;
    const notify = createNotifier(() => desktop);
    const onList = (list) => {
      if (!current()) return;
      notify(list);
      send({ t: 'notifications', list });
    };
    s.on('name', (name) => current() && send({ t: 'started', serial: target, name, app: !!known.app }));
    s.on('close', (reason) => {
      if (s !== session) return;
      stop();
      send({ t: 'stopped', reason });
    });
    if (known.app) {
      s.on('packet', (frame) => current() && ws.send(frame));
      s.on('message', (m) => {
        if (m.t === 'notifications') onList(m.list);
        else if (current() && ['info', 'error', 'clipboard', 'guide'].includes(m.t)) send(m);
      });
    } else {
      s.on('size', (size) => current() && send({ t: 'size', ...size }));
      s.on('clipboard', (text) => current() && send({ t: 'clipboard', text }));
      s.on('packet', ({ config, key, pts, data }) => {
        if (!current()) return;
        const header = Buffer.alloc(9);
        header.writeUInt8((config ? 1 : 0) | (key ? 2 : 0), 0);
        header.writeBigUInt64BE(pts, 1);
        ws.send(Buffer.concat([header, data]));
      });
      const poll = () => watchNotifications(target, { onList, onError: fail });
      stopNotifications = poll();
      const paired = companion.companions().find((c) => c.device === target);
      if (paired) attachSide(companion.serialOf(paired), { current, onList, poll });
    }
    try {
      await s.start();
    } catch (e) {
      if (s !== session) return;
      s.stop(e.message);
    }
  }

  async function screenshot() {
    if (!serial) throw new Error('Belum tersambung ke HP');
    const png = await device.adb(['-s', serial, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', timeout: 30000 });
    const dir = join(homedir(), 'Pictures', 'PhoneDesk');
    await mkdir(dir, { recursive: true });
    const file = join(dir, `hp-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
    await writeFile(file, png);
    info(`Screenshot disimpan: ${file}`);
  }

  // Perintah kendali diteruskan apa adanya; tiap jenis sesi menerjemahkannya sendiri.
  const control = (m) => session?.command(m);
  const notificationAction = (m) => (side || session)?.command(m);

  const handlers = {
    list: () => refreshDevices(true),
    discover: async () => send({ t: 'discovered', list: await device.discover() }),
    connect: async (m) => {
      info(`Menyambungkan ke ${m.host}…`);
      paused.delete(`${m.host}:${m.port || 5555}`);
      const address = await device.connect(m.host, m.port);
      info(`Tersambung ke ${address}`);
      await refreshDevices(true);
    },
    pair: async (m) => {
      await device.pair(m.host, m.port, m.code);
      info('Pairing berhasil. Sekarang sambungkan memakai port di halaman "Proses debug nirkabel".');
    },
    wifi: async (m) => {
      info('Mengaktifkan sambungan jaringan…');
      paused.clear();
      const address = await device.enableWireless(m.serial);
      info(`Tersambung lewat jaringan: ${address}. Coba cabut kabel USB; sebagian HP ikut mematikan debug saat kabel dicabut (lihat README).`);
      await refreshDevices(true);
    },
    disconnect: async (m) => {
      if (m.serial === serial) {
        stop();
        send({ t: 'stopped', reason: '' });
      }
      paused.add(m.serial);
      await device.disconnect(m.serial);
      await refreshDevices(true);
    },
    forget: async (m) => {
      device.forgetAddress(m.address);
      await handlers.discover();
    },
    start: (m) => start(m.serial, m.quality),
    stop: () => {
      stop();
      send({ t: 'stopped', reason: '' });
    },
    touch: control,
    scroll: control,
    key: control,
    back: control,
    text: control,
    paste: control,
    screen: control,
    panel: control,
    openNotification: control,
    dismiss: notificationAction,
    dismissAll: notificationAction,
    reply: notificationAction,
    rotate: (m) => (session instanceof companion.CompanionSession ? control(m) : rotate()),
    installCompanion: async (m) => {
      const { companion: added, failed } = await companion.install(m.serial, info);
      if (failed.length) fail(new Error(`Terpasang, tetapi izin ini harus dinyalakan manual di HP: ${failed.join(', ')}`));
      else info(`Aplikasi pendamping terpasang di ${added.name}. Kabel boleh dicabut.`);
      await companion.probe();
      await refreshDevices(true);
    },
    addCompanion: async (m) => {
      companion.addByCode(m.host, m.code);
      info('HP ditambahkan.');
      await companion.probe();
      await refreshDevices(true);
    },
    forgetCompanion: async (m) => {
      if (m.serial === serial) {
        stop();
        send({ t: 'stopped', reason: '' });
      }
      companion.forget(String(m.serial).replace(/^app:/, ''));
      await refreshDevices(true);
    },
    screenshot,
    desktopNotifications: (m) => (desktop = !!m.on),
  };

  ws.on('message', async (raw) => {
    try {
      const msg = JSON.parse(raw);
      if (Object.hasOwn(handlers, msg.t)) await handlers[msg.t](msg);
    } catch (e) {
      fail(e);
    }
  });

  ws.on('close', () => {
    clearInterval(deviceTimer);
    stop();
    scheduleExit(8000);
  });
});

// Dimatikan paksa: tutup semua sesi dulu agar rotasi dan port adb dikembalikan.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    for (const ws of wss.clients) ws.terminate();
    setTimeout(() => process.exit(0), 1500);
  });
}

wss.on('error', () => {});
http.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} sudah dipakai. PhoneDesk mungkin sudah berjalan.` : e.message);
  process.exit(1);
});

http.listen(PORT, '127.0.0.1', () => {
  console.log(`PhoneDesk siap: http://127.0.0.1:${PORT}/#${TOKEN}`);
  console.log(`adb: ${device.ADB}`);
  scheduleExit(60000);
  reconnectSaved();
  companion.probe();
  setInterval(() => wss.clients.size && reconnectSaved(), 4000);
  setInterval(() => wss.clients.size && companion.probe(), 4000);
});
