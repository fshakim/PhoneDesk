import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, statSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.PHONEDESK_CONFIG = mkdtempSync(join(tmpdir(), 'phonedesk-test-'));
const companion = await import('../server/companion.js');
const { Reader } = await import('../server/scrcpy.js');
const { deriveKey, seal, open } = companion;

// Tiruan aplikasi HP (protokol yang sama dengan Channel.java).
function fakePhone(key, onHello) {
  return net.createServer(async (socket) => {
    socket.on('error', () => {});
    const reader = new Reader(socket);
    try {
      const intro = await reader.read(21);
      const serverNonce = randomBytes(16);
      socket.write(serverNonce);
      const c2s = deriveKey(key, 'c2s', intro.subarray(5), serverNonce);
      const s2c = deriveKey(key, 's2c', intro.subarray(5), serverNonce);
      const length = (await reader.read(4)).readUInt32BE(0);
      const hello = JSON.parse(open(c2s, 0, await reader.read(length)).subarray(1));
      onHello?.(hello);
      const send = (type, data, n) => socket.write(seal(s2c, n, Buffer.concat([Buffer.from([type]), data])));
      send(1, Buffer.from(JSON.stringify({ t: 'hello', name: 'HP Uji', ips: ['127.0.0.1'] })), 0);
      send(2, Buffer.from('video'), 1);
    } catch {
      socket.destroy();
    }
  });
}

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

test('sesi pendamping: salam, video, dan berkas kunci privat', async () => {
  const key = randomBytes(16).toString('hex');
  let hello;
  const server = fakePhone(key, (h) => (hello = h));
  const port = await listen(server);
  const c = companion.addCompanion({ name: 'x', hosts: ['127.0.0.1'], key, port });
  const session = new companion.CompanionSession(companion.serialOf(c), 'hemat');
  const packet = new Promise((r) => session.once('packet', r));
  let name;
  session.once('name', (n) => (name = n));
  await session.start();
  assert.equal(String(await packet), 'video');
  assert.equal(name, 'HP Uji');
  assert.equal(hello.maxSize, 800);
  // Windows tidak memakai bit izin ala Unix.
  if (process.platform !== 'win32') assert.equal(statSync(join(process.env.PHONEDESK_CONFIG, 'config.json')).mode & 0o077, 0);
  session.stop();
  server.close();
});

test('kunci yang salah ditolak dengan pesan yang jelas', async () => {
  const server = fakePhone(randomBytes(16).toString('hex'));
  const port = await listen(server);
  const c = companion.addCompanion({ name: 'y', hosts: ['127.0.0.1'], key: randomBytes(16).toString('hex'), port });
  const session = new companion.CompanionSession(companion.serialOf(c));
  const closed = new Promise((r) => session.once('close', r));
  await assert.rejects(session.start(), /menolak pasangan/);
  assert.match(await closed, /menolak pasangan/);
  server.close();
});

test('kode pasangan manual divalidasi', () => {
  assert.throws(() => companion.addByCode('1.2.3.4', 'abcd'));
  assert.throws(() => companion.addByCode('a b', '0'.repeat(32)));
  assert.deepEqual(companion.addByCode('1.2.3.4', 'ABCD 0123 '.repeat(4)).key, 'abcd0123'.repeat(4));
});
