// Pembungkus adb + pencarian perangkat di jaringan (LAN / Tailscale).
import { execFile, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Lokasi pengaturan dan adb berbeda di Windows; dibuat fungsi supaya bisa diuji di OS mana pun.
export function configDir(env = process.env, platform = process.platform, home = homedir()) {
  if (env.PHONEDESK_CONFIG) return env.PHONEDESK_CONFIG;
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'PhoneDesk');
  return join(home, '.config', 'phonedesk');
}

export function adbCandidates(env = process.env, platform = process.platform, home = homedir()) {
  const places = platform === 'win32'
    ? [
        join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
        'C:\\platform-tools\\adb.exe',
        join(home, 'platform-tools', 'adb.exe'),
        join(home, 'Downloads', 'platform-tools', 'adb.exe'),
        join(home, 'scrcpy', 'adb.exe'),
      ]
    : [
        join(home, 'Android/Sdk/platform-tools/adb'),
        join(home, '.local/platform-tools/adb'),
        join(home, 'Downloads/scrcpy/adb'),
      ];
  return [env.PHONEDESK_ADB, ...places].filter(Boolean);
}

export const CONFIG_DIR = configDir();
const CONFIG_FILE = join(CONFIG_DIR, 'config.json');

export const ADB = adbCandidates().find((p) => existsSync(p)) || 'adb';

// Installer Tailscale di Windows tidak selalu menambahkan dirinya ke PATH.
const windowsTailscale = join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
export const TAILSCALE = process.platform === 'win32' && existsSync(windowsTailscale) ? windowsTailscale : 'tailscale';

export function run(cmd, args, { timeout = 15000, encoding = 'utf8' } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, encoding, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || stdout || err.message).trim();
        reject(new Error(err.code === 'ENOENT' ? `${cmd} tidak ditemukan` : detail || err.message));
      } else resolve(stdout);
    });
  });
}

export const adb = (args, opts) => run(ADB, args, opts);
export const shell = (serial, command, opts) => adb(['-s', serial, 'shell', command], opts);
export const spawnShell = (serial, args) => spawn(ADB, ['-s', serial, 'shell', ...args], { windowsHide: true });

export function parseDevices(output) {
  return output
    .split('\n')
    .slice(1)
    .map((line) => line.trim().match(/^(\S+)\s+(device|unauthorized|offline|authorizing|connecting)\b(.*)$/))
    .filter(Boolean)
    .map(([, serial, state, rest]) => ({
      serial,
      state,
      model: (rest.match(/model:(\S+)/)?.[1] || serial).replaceAll('_', ' '),
      network: serial.includes(':') || serial.includes('_adb-tls'),
    }));
}

export const listDevices = async () => parseDevices(await adb(['devices', '-l']));

export function checkAddress(host, port) {
  const h = String(host || '').trim();
  const p = Number(port || 5555);
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(h)) throw new Error('Alamat IP / nama host tidak valid');
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error('Port tidak valid');
  return `${h}:${p}`;
}

export function loadConfig() {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return {};
  }
}

export const savedAddresses = () => loadConfig().addresses || [];

// Berisi kunci pasangan, jadi hanya boleh dibaca pemiliknya.
export function updateConfig(patch) {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(CONFIG_FILE, JSON.stringify({ ...loadConfig(), ...patch }, null, 2), { mode: 0o600 });
  chmodSync(CONFIG_FILE, 0o600);
}

const saveAddresses = (addresses) => updateConfig({ addresses });

export const forgetAddress = (address) => saveAddresses(savedAddresses().filter((a) => a !== address));

const stateOf = async (serial) => (await listDevices()).find((d) => d.serial === serial)?.state;

export async function connect(host, port) {
  const address = checkAddress(host, port);
  // Sambungan lama yang macet membuat adb hanya menjawab "already connected"; buang dulu.
  if (['offline', 'unauthorized'].includes(await stateOf(address))) await adb(['disconnect', address]).catch(() => {});
  const hint = `Tidak bisa menyambung ke ${address}. Pastikan VPN Tailscale di HP berstatus Connected (atau Wi-Fi-nya sama), lalu tekan Jadikan nirkabel lewat USB.`;
  let out;
  try {
    out = (await adb(['connect', address], { timeout: 12000 })).trim();
  } catch {
    throw new Error(hint);
  }
  // "adb connect" tetap keluar dengan kode 0 walau gagal, dan "connected" belum tentu bisa dipakai.
  const state = await stateOf(address);
  if (state === 'unauthorized' || /failed to authenticate/i.test(out)) {
    throw new Error('HP belum mengizinkan laptop ini. Buka layar HP, centang "Selalu izinkan", ketuk Izinkan, lalu tekan Sambung lagi.');
  }
  if (state === 'offline') {
    throw new Error(`Sambungan ke ${address} macet (offline). Sambungkan memakai nama Tailscale HP, atau jalankan "adb kill-server" lalu coba lagi.`);
  }
  if (!/^(already )?connected to/i.test(out)) throw new Error(`${hint} (${out})`);
  saveAddresses([address, ...savedAddresses().filter((a) => a !== address)].slice(0, 8));
  return address;
}

export async function disconnect(serial) {
  await adb(['disconnect', serial]);
}

export async function pair(host, port, code) {
  if (!port) throw new Error('Isi port yang tampil di layar "Pasangkan perangkat"');
  const address = checkAddress(host, port);
  if (!/^\d{6}$/.test(String(code))) throw new Error('Kode pairing harus 6 angka');
  const out = (await adb(['pair', address, String(code)], { timeout: 20000 })).trim();
  if (!/successfully paired/i.test(out)) throw new Error(out);
}

// Format "ip -o": "30: wlan0    inet 192.168.1.7/24 ...". Data seluler (rmnet) dilewati.
export function parseIpAddresses(output) {
  return [...output.matchAll(/^\d+:\s+(\S+)\s+inet (\d+\.\d+\.\d+\.\d+)\//gm)]
    .map(([, iface, ip]) => ({ ip, iface }))
    .filter(({ iface }) => /^(wlan|tun|eth|ap|swlan)/.test(iface));
}

// Dari HP yang tersambung USB: buka adb lewat jaringan, lalu sambungkan.
export async function enableWireless(serial) {
  const ips = parseIpAddresses(await shell(serial, 'ip -o -f inet addr show'));
  if (!ips.length) throw new Error('HP belum punya alamat IP. Nyalakan Wi-Fi atau Tailscale di HP.');
  await adb(['-s', serial, 'tcpip', '5555']);
  await new Promise((r) => setTimeout(r, 2500));
  ips.sort((a, b) => Number(b.iface.startsWith('wlan')) - Number(a.iface.startsWith('wlan')));
  let lastError;
  for (const { ip } of ips) {
    try {
      const address = await connect(ip, 5555);
      // Simpan juga alamat lain (mis. Tailscale) untuk dipakai di luar rumah.
      const others = ips.filter((i) => i.ip !== ip).map((i) => `${i.ip}:5555`);
      saveAddresses([...new Set([address, ...others, ...savedAddresses()])].slice(0, 8));
      return address;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

export function parseMdns(output) {
  return output
    .split('\n')
    .map((l) => l.trim().match(/^(\S+)\s+(_adb[\w-]*)\._tcp\.?\s+(\d+\.\d+\.\d+\.\d+):(\d+)/))
    .filter(Boolean)
    .map(([, name, type, host, port]) => ({
      name,
      host,
      port: Number(port),
      source: 'LAN',
      pairing: type.includes('pairing'),
      online: true,
    }));
}

export function parseTailscale(json) {
  return Object.values(JSON.parse(json).Peer || {})
    .filter((p) => p.OS === 'android')
    .map((p) => ({
      name: p.HostName,
      host: (p.TailscaleIPs || []).find((ip) => ip.includes('.')),
      port: 5555,
      source: 'Tailscale',
      online: !!p.Online,
    }))
    .filter((p) => p.host);
}

export async function discover() {
  const [mdns, tailscale] = await Promise.allSettled([
    adb(['mdns', 'services']).then(parseMdns),
    run(TAILSCALE, ['status', '--json']).then(parseTailscale),
  ]);
  const saved = savedAddresses().map((a) => {
    const [host, port] = a.split(':');
    return { name: a, host, port: Number(port), source: 'Tersimpan', online: true };
  });
  return [...saved, ...(mdns.value || []), ...(tailscale.value || [])];
}
