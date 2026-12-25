// Peluncur untuk Windows: jalankan server (bila belum jalan), lalu buka jendela PhoneDesk.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CONFIG_DIR } from '../server/adb.js';

const PORT = Number(process.env.PHONEDESK_PORT || 27184);
const LOG = join(CONFIG_DIR, 'server.log');
const SERVER = fileURLToPath(new URL('../server/index.js', import.meta.url));

const running = () => fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false);

mkdirSync(CONFIG_DIR, { recursive: true });
if (!(await running())) {
  const log = openSync(LOG, 'w');
  spawn(process.execPath, [SERVER, '--auto-exit'], { detached: true, windowsHide: true, stdio: ['ignore', log, log] }).unref();
  for (let i = 0; i < 50 && !(await running()); i++) await sleep(100);
  if (!(await running())) {
    console.error(`Server gagal jalan:\n${readFileSync(LOG, 'utf8')}`);
    process.exit(1);
  }
}

const url = `http://127.0.0.1:${PORT}/#${readFileSync(join(CONFIG_DIR, 'token'), 'utf8').trim()}`;

// Chrome lebih dulu; Edge sudah ada di semua Windows 10/11 dan juga mendukung WebCodecs.
const { ProgramFiles, LOCALAPPDATA } = process.env;
const browser = [ProgramFiles, process.env['ProgramFiles(x86)'], LOCALAPPDATA]
  .filter(Boolean)
  .flatMap((base) => [join(base, 'Google/Chrome/Application/chrome.exe'), join(base, 'Microsoft/Edge/Application/msedge.exe')])
  .sort((a, b) => a.endsWith('msedge.exe') - b.endsWith('msedge.exe'))
  .find((path) => existsSync(path));

if (process.argv.includes('--no-browser')) console.log('Server PhoneDesk jalan.');
else if (browser) spawn(browser, [`--app=${url}`], { detached: true, stdio: 'ignore' }).unref();
else {
  console.error('Google Chrome atau Microsoft Edge tidak ditemukan.');
  process.exit(1);
}
