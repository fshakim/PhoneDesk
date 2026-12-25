import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { adbCandidates, configDir } from '../server/adb.js';
import { notifyCommand } from '../server/notifications.js';

const env = { APPDATA: '/u/AppData/Roaming', LOCALAPPDATA: '/u/AppData/Local' };

test('Windows memakai adb.exe dan folder AppData', () => {
  const places = adbCandidates(env, 'win32', '/u');
  assert.ok(places.length && places.every((p) => p.endsWith('adb.exe')));
  assert.match(places[0], /AppData.Local.Android.Sdk/);
  assert.match(configDir(env, 'win32', '/u'), /AppData.Roaming.PhoneDesk$/);
});

test('Linux tetap seperti semula', () => {
  // Pemisah folder mengikuti OS yang menjalankan tes.
  assert.ok(adbCandidates({}, 'linux', '/home/u').every((p) => /[\\/]adb$/.test(p)));
  assert.equal(configDir({}, 'linux', '/home/u'), join('/home/u', '.config', 'phonedesk'));
  assert.equal(configDir({ PHONEDESK_CONFIG: '/x' }, 'win32', '/u'), '/x');
});

test('isi notifikasi Windows tidak pernah masuk ke skrip PowerShell', () => {
  const jahat = `'; Remove-Item C:\\ -Recurse; $(calc) "`;
  const { cmd, args, env: extra } = notifyCommand(jahat, jahat, 'win32');
  assert.equal(cmd, 'powershell.exe');
  assert.ok(!args.join(' ').includes('Remove-Item'));
  assert.equal(extra.PHONEDESK_TITLE, jahat);
  assert.equal(notifyCommand('a', '<b>', 'linux').args.at(-1), '&lt;b&gt;');
});
