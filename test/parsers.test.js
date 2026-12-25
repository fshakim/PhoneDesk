import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkAddress, parseDevices, parseIpAddresses, parseMdns, parseTailscale } from '../server/adb.js';
import { parseNotifications } from '../server/notifications.js';
import { encode, Reader } from '../server/scrcpy.js';
import { PassThrough } from 'node:stream';

test('daftar perangkat adb', () => {
  const out = 'List of devices attached\nR58M12ABC device usb:1-1 model:SM_A525F transport_id:1\n100.1.2.3:5555 offline\nabc unauthorized usb:1-2\n\n';
  assert.deepEqual(parseDevices(out).map((d) => [d.model, d.state, d.network]), [
    ['SM A525F', 'device', false],
    ['100.1.2.3:5555', 'offline', true],
    ['abc', 'unauthorized', false],
  ]);
});

test('alamat jaringan divalidasi', () => {
  assert.equal(checkAddress(' 192.168.1.5 ', ''), '192.168.1.5:5555');
  for (const bad of ['', '-x', 'a;rm -rf', 'a b']) assert.throws(() => checkAddress(bad, 5555));
  assert.throws(() => checkAddress('1.2.3.4', 70000));
});

test('IP Wi-Fi dan Tailscale dari HP, data seluler diabaikan', () => {
  const out = [
    '1: lo    inet 127.0.0.1/8 scope host lo\\       valid_lft forever',
    '30: wlan0    inet 192.168.1.7/24 brd 192.168.1.255 scope global wlan0\\       valid_lft forever',
    '31: tun0    inet 100.90.1.2/32 scope global tun0\\       valid_lft forever',
    '12: rmnet0    inet 10.5.5.5/30 scope global rmnet0\\       valid_lft forever',
  ].join('\n');
  // "ip -o" mengakhiri baris dengan info lifetime setelah garis miring terbalik.
  assert.deepEqual(parseIpAddresses(out).map((i) => i.ip), ['192.168.1.7', '100.90.1.2']);
});

test('mDNS dan Tailscale', () => {
  const mdns = parseMdns('List of discovered mdns services\nadb-X\t_adb-tls-pairing._tcp\t192.168.1.7:37001\n');
  assert.equal(mdns[0].pairing, true);
  const ts = parseTailscale(JSON.stringify({ Peer: {
    a: { OS: 'android', HostName: 'hp', TailscaleIPs: ['100.1.1.1', 'fd7a::1'], Online: false },
    b: { OS: 'windows', HostName: 'pc', TailscaleIPs: ['100.1.1.2'] },
  } }));
  assert.deepEqual(ts.map((p) => [p.name, p.host, p.online]), [['hp', '100.1.1.1', false]]);
});

test('notifikasi: isi multi-baris, ringkasan grup, dan arsip', () => {
  const record = (key, flags, title, text) => `    NotificationRecord(0x1: pkg=com.whatsapp user=UserHandle{0} id=1 tag=null importance=4 key=${key}: Notification(channel=x))
      flags=${flags}
      extras={
        android.title=String (${title})
        android.text=String (${text})
      }
      mCreationTimeMs=1700000000000
`;
  const dump = `Current Notification Manager state:
  Notification List:
${record('0|com.whatsapp|1|null|10', '0x0', 'Budi (kantor)', 'baris satu\nbaris dua :)')}${record('0|com.whatsapp|2|null|10', '0x200', 'ringkasan', '2 pesan')}
  Ranker:
${record('0|com.whatsapp|3|null|10', '0x0', 'arsip', 'lama')}`;
  const list = parseNotifications(dump);
  assert.equal(list.length, 1);
  assert.equal(list[0].app, 'WhatsApp');
  assert.equal(list[0].title, 'Budi (kantor)');
  assert.equal(list[0].text, 'baris satu\nbaris dua :)');
});

test('panjang pesan kendali sesuai protokol scrcpy', () => {
  const pos = { x: 10, y: 20, w: 720, h: 1280 };
  assert.equal(encode.key(0, 3).length, 14);
  assert.equal(encode.touch({ action: 0, ...pos }).length, 32);
  assert.equal(encode.scroll({ dx: 0, dy: -1, ...pos }).length, 21);
  assert.equal(encode.clipboard('hai', true).length, 17);
  assert.equal(encode.text('hai').length, 8);
});

test('Reader menyusun potongan data', async () => {
  const stream = new PassThrough();
  const reader = new Reader(stream);
  const first = reader.read(4);
  stream.write('ab');
  stream.write('cdef');
  assert.equal(String(await first), 'abcd');
  assert.equal(String(await reader.read(2)), 'ef');
  stream.destroy();
  await assert.rejects(reader.read(1));
});
