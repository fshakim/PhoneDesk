const $ = (id) => document.getElementById(id);
const canvas = $('screen');
const ctx = canvas.getContext('2d');

// Token datang lewat fragmen URL (tidak pernah dikirim sebagai bagian permintaan HTTP).
if (location.hash.length > 1) {
  localStorage.token = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
}

const stored = (key, fallback) => localStorage.getItem(key) ?? fallback;

let ws;
let devices = [];
let notifications = [];
let active = null; // serial yang sedang ditampilkan
let wanted = null; // serial yang terakhir diminta
let userStopped = false; // dihentikan sendiri oleh pengguna: jangan sambung otomatis
let startedAt = 0; // waktu percobaan terakhir yang belum selesai
let decoder = null;
let config = null;
let waitingKey = true;
let screenOff = false;
let appMode = false; // tampilan datang dari aplikasi pendamping, bukan adb
let replyDraft = null; // { key, text } balasan yang sedang diketik
let toastTimer;

const send = (msg) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg));

function toast(msg, error = false) {
  const el = $('toast');
  el.textContent = msg;
  el.className = error ? 'error' : '';
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), error ? 8000 : 4000);
}

// Elemen dibuat dengan textContent: isi notifikasi tidak pernah dibaca sebagai HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

const button = (label, onclick, className = 'small') =>
  el('button', { type: 'button', textContent: label, className, onclick });

// --- Video ---------------------------------------------------------------

function codecFromConfig(data) {
  for (let i = 0; i + 4 < data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1 && (data[i + 3] & 0x1f) === 7) {
      return 'avc1.' + [...data.subarray(i + 4, i + 7)].map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  }
  return 'avc1.42e01f';
}

function resetDecoder() {
  if (decoder && decoder.state !== 'closed') decoder.close();
  decoder = null;
  waitingKey = true;
}

function createDecoder() {
  resetDecoder();
  decoder = new VideoDecoder({
    output(frame) {
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth;
        canvas.height = frame.displayHeight;
      }
      ctx.drawImage(frame, 0, 0);
      frame.close();
      canvas.hidden = false;
      $('placeholder').hidden = true;
    },
    error: (e) => toast(`Gagal menampilkan video: ${e.message}`, true),
  });
  decoder.configure({ codec: codecFromConfig(config), optimizeForLatency: true });
}

function onPacket(buffer) {
  const view = new DataView(buffer);
  const flags = view.getUint8(0);
  const pts = Number(view.getBigUint64(1));
  let data = new Uint8Array(buffer, 9);
  if (flags & 1) {
    config = data.slice();
    createDecoder();
    return;
  }
  const key = (flags & 2) !== 0;
  if (!decoder || decoder.state !== 'configured' || (waitingKey && !key)) return;
  if (key) {
    // Format Annex B: SPS/PPS harus mendahului key frame.
    const merged = new Uint8Array(config.length + data.length);
    merged.set(config);
    merged.set(data, config.length);
    data = merged;
    waitingKey = false;
  }
  decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: pts, data }));
}

// Panduan layar kunci: posisinya berupa pecahan layar HP, ditaruh tepat di atas canvas.
let guide = [];

function renderGuide() {
  const layer = $('guide');
  layer.replaceChildren();
  if (canvas.hidden) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  Object.assign(layer.style, { left: `${canvas.offsetLeft}px`, top: `${canvas.offsetTop}px`, width: `${width}px`, height: `${height}px` });
  for (const item of guide) {
    const size = Math.min(item.w * width, item.h * height) * 0.75;
    const dot = document.createElement('div');
    dot.textContent = item.l;
    Object.assign(dot.style, { left: `${item.x * 100}%`, top: `${item.y * 100}%`, width: `${size}px`, height: `${size}px`, fontSize: `${size * 0.42}px` });
    layer.append(dot);
  }
}
new ResizeObserver(renderGuide).observe(canvas);
window.addEventListener('resize', renderGuide);

function showPlaceholder(text) {
  resetDecoder();
  guide = [];
  $('guide').replaceChildren();
  canvas.hidden = true;
  $('placeholder').hidden = false;
  $('placeholderText').textContent = text;
}

// --- Sambungan ke server -------------------------------------------------

function openSocket() {
  ws = new WebSocket(`ws://${location.host}/?token=${encodeURIComponent(stored('token', ''))}`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => send({ t: 'desktopNotifications', on: $('desktopNotif').checked });
  ws.onmessage = ({ data }) => (typeof data === 'string' ? onMessage(JSON.parse(data)) : onPacket(data));
  ws.onclose = () => {
    active = null;
    startedAt = 0;
    setControls();
    showPlaceholder('Server PhoneDesk tidak terhubung.\nJalankan lagi PhoneDesk; halaman ini akan tersambung sendiri.');
    setTimeout(openSocket, 2000);
  };
}

function onMessage(msg) {
  switch (msg.t) {
    case 'devices':
      devices = msg.list;
      renderDevices();
      maybeStart();
      break;
    case 'discovered':
      renderDiscovered(msg.list);
      break;
    case 'started':
      active = msg.serial;
      appMode = !!msg.app;
      startedAt = 0;
      localStorage.lastSerial = msg.serial;
      screenOff = false;
      document.title = `${msg.name} — PhoneDesk`;
      setControls();
      renderDevices();
      break;
    case 'stopped':
      active = null;
      notifications = [];
      document.title = 'PhoneDesk';
      setControls();
      renderDevices();
      renderNotifications();
      showPlaceholder(msg.reason ? `Sambungan terputus: ${msg.reason}\nMencoba menyambung lagi…` : 'Tampilan dihentikan.');
      startedAt = 0;
      break;
    case 'notifications':
      notifications = msg.list;
      renderNotifications();
      break;
    case 'guide':
      guide = msg.items;
      renderGuide();
      break;
    case 'clipboard':
      navigator.clipboard.writeText(msg.text).then(() => toast('Teks dari HP disalin ke clipboard laptop'), () => {});
      break;
    case 'info':
      toast(msg.msg);
      break;
    case 'error':
      toast(msg.msg, true);
      break;
  }
}

// --- Perangkat -----------------------------------------------------------

function start(serial) {
  if (!('VideoDecoder' in window)) return toast('Browser ini tidak mendukung WebCodecs. Pakai Google Chrome.', true);
  wanted = serial;
  userStopped = false;
  startedAt = Date.now();
  active = null;
  setControls();
  showPlaceholder('Menyambungkan…');
  send({ t: 'start', serial, quality: $('quality').value });
}

// Dipanggil berkala: sambungkan bila belum ada tampilan dan ada HP yang siap.
function maybeStart() {
  if (active || userStopped || Date.now() - startedAt < 10000) return;
  const ready = devices.filter((d) => d.state === 'device');
  // HP yang sama bisa muncul beberapa kali: utamakan yang terakhir dipakai, lalu USB, lalu aplikasi pendamping.
  const target =
    ready.find((d) => d.serial === wanted) ||
    ready.find((d) => d.serial === stored('lastSerial', '')) ||
    ready.find((d) => !d.network) ||
    ready.find((d) => d.app) ||
    ready[0];
  if (target) start(target.serial);
}

function renderDevices() {
  const list = $('devices');
  if (!devices.length) {
    list.replaceChildren(el('li', { className: 'empty', textContent: 'Tidak ada perangkat' }));
    return;
  }
  list.replaceChildren(
    ...devices.map((d) => {
      const actions = el('div', { className: 'actions' });
      if (d.state === 'device') {
        if (d.serial === active) {
          actions.append(button('Hentikan', () => {
            userStopped = true;
            send({ t: 'stop' });
          }));
        } else actions.append(button('Tampilkan', () => start(d.serial), 'small primary'));
        if (!d.network && !d.app) {
          actions.append(button('Pasang aplikasi pendamping', () => send({ t: 'installCompanion', serial: d.serial })));
          if (!d.serial.startsWith('emulator-')) {
            actions.append(button('Jadikan nirkabel', () => send({ t: 'wifi', serial: d.serial })));
          }
        }
      }
      if (d.app) {
        actions.append(button('Hapus', () => send({ t: 'forgetCompanion', serial: d.serial })));
      }
      if (d.network && !d.app) {
        actions.append(button('Putuskan', () => {
          if (d.serial === active) userStopped = true;
          send({ t: 'disconnect', serial: d.serial });
        }));
      }
      const address = d.app ? d.hosts.join(', ') : d.serial;
      const state = d.app ? (d.state === 'device' ? 'Aplikasi di HP' : 'Aplikasi di HP tidak terjangkau') : {
        device: d.network ? 'Jaringan' : 'USB',
        unauthorized: 'Ketuk "Izinkan" di layar HP',
        offline: 'Offline',
      }[d.state] || d.state;
      return el('li', { className: d.serial === active ? 'active' : '' },
        el('div', { className: 'title', textContent: d.model }),
        el('div', { className: 'sub', textContent: `${state} · ${address}` }),
        actions);
    }),
  );
}

function renderDiscovered(found) {
  const list = $('discovered');
  if (!found.length) {
    list.replaceChildren(el('li', { className: 'empty', textContent: 'Tidak ada HP ditemukan' }));
    return;
  }
  list.replaceChildren(
    ...found.map((f) => {
      const actions = el('div', { className: 'actions' });
      if (f.pairing) {
        actions.append(button('Isi form pairing', () => {
          $('pairForm').closest('details').open = true;
          $('pairHost').value = f.host;
          $('pairPort').value = f.port;
          $('pairCode').focus();
        }));
      } else {
        actions.append(button('Sambung', () => send({ t: 'connect', host: f.host, port: f.port })));
      }
      if (f.source === 'Tersimpan') actions.append(button('Lupakan', () => send({ t: 'forget', address: f.name })));
      return el('li', {},
        el('div', { className: 'title', textContent: f.name }),
        el('div', { className: 'sub', textContent: `${f.source}${f.online ? '' : ' (offline)'} · ${f.host}:${f.port}` }),
        actions);
    }),
  );
}

// --- Notifikasi ----------------------------------------------------------

function renderNotifications() {
  const list = $('notifications');
  const shown = notifications.filter((n) => $('showOngoing').checked || !n.ongoing);
  $('dismissAll').hidden = !notifications.some((n) => n.canDismiss);
  if (!shown.length) {
    list.replaceChildren(el('li', { className: 'empty', textContent: active ? 'Tidak ada notifikasi' : 'Sambungkan HP untuk melihat notifikasi' }));
    return;
  }
  list.replaceChildren(...shown.map(renderNotification));
  // Daftar lewat adb saja tidak punya tanda canDismiss sama sekali.
  if (shown.every((n) => n.canDismiss === undefined)) {
    list.append(el('li', { className: 'empty', textContent: 'Untuk membalas dan menghapus, pasang aplikasi pendamping dan aktifkan akses notifikasinya.' }));
  }
  // Daftar digambar ulang tiap ada pembaruan; kembalikan fokus ke balasan yang sedang diketik.
  list.querySelector('.reply input')?.focus();
}

$('dismissAll').onclick = () => send({ t: 'dismissAll' });

function renderNotification(n) {
  const open = () => send({ t: 'openNotification', key: n.key, pkg: n.pkg });
  const item = el('li', {
    tabIndex: 0,
    title: 'Klik untuk membukanya di HP',
    onclick: open,
    onkeydown: (e) => e.key === 'Enter' && open(),
  },
  el('div', { className: 'meta' },
    el('span', { textContent: n.app }),
    el('time', { textContent: n.when ? new Date(n.when).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '' })),
  el('div', { className: 'title', textContent: n.title }),
  el('div', { className: 'body', textContent: n.text }));

  // Balas dan hapus hanya tersedia lewat aplikasi pendamping.
  if (!n.canReply && !n.canDismiss) return item;
  const quietly = (action) => (e) => {
    e.stopPropagation();
    action();
  };
  const actions = el('div', { className: 'actions' });
  if (n.canReply) {
    actions.append(button('Balas', quietly(() => {
      replyDraft = { key: n.key, text: '' };
      renderNotifications();
    })));
  }
  if (n.canDismiss) actions.append(button('Hapus', quietly(() => send({ t: 'dismiss', key: n.key }))));
  item.append(actions);

  if (replyDraft?.key === n.key) {
    const input = el('input', { value: replyDraft.text, placeholder: 'Ketik balasan, Enter untuk kirim', ariaLabel: 'Balasan' });
    input.onclick = (e) => e.stopPropagation();
    input.oninput = () => (replyDraft.text = input.value);
    input.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && input.value.trim()) send({ t: 'reply', key: n.key, text: input.value });
      else if (e.key !== 'Escape') return;
      replyDraft = null;
      renderNotifications();
    };
    item.append(el('div', { className: 'reply' }, input));
  }
  return item;
}

// --- Sentuh, gulir, keyboard ---------------------------------------------

function point(e) {
  const rect = canvas.getBoundingClientRect();
  const limit = (v, max) => Math.min(max - 1, Math.max(0, Math.round(v)));
  return {
    x: limit(((e.clientX - rect.left) * canvas.width) / rect.width, canvas.width),
    y: limit(((e.clientY - rect.top) * canvas.height) / rect.height, canvas.height),
    w: canvas.width,
    h: canvas.height,
  };
}

let pressed = false;
canvas.addEventListener('pointerdown', (e) => {
  canvas.focus();
  if (e.button === 2) return send({ t: 'back' });
  if (e.button === 1) return send({ t: 'key', code: 3 });
  pressed = true;
  canvas.setPointerCapture(e.pointerId);
  send({ t: 'touch', action: 0, ...point(e) });
});
canvas.addEventListener('pointermove', (e) => pressed && send({ t: 'touch', action: 2, ...point(e) }));
for (const type of ['pointerup', 'pointercancel']) {
  canvas.addEventListener(type, (e) => {
    if (!pressed) return;
    pressed = false;
    send({ t: 'touch', action: 1, ...point(e) });
  });
}
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  send({ t: 'scroll', ...point(e), dx: e.deltaX / 100, dy: -e.deltaY / 100 });
}, { passive: false });

const SPECIAL = { Enter: 66, Backspace: 67, Delete: 112, Tab: 61, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22, Home: 122, End: 123 };
const CTRL = { a: 29, c: 31, x: 52, z: 54 };

canvas.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey) {
    const code = CTRL[e.key.toLowerCase()];
    if (code) send({ t: 'key', code, meta: 0x1000 });
    else return; // Ctrl+V ditangani peristiwa "paste"
  } else if (e.key === 'Escape') send({ t: 'back' });
  else if (SPECIAL[e.key]) send({ t: 'key', code: SPECIAL[e.key] });
  else if (e.key.length === 1) send({ t: 'text', text: e.key });
  else return;
  e.preventDefault();
});
document.addEventListener('paste', (e) => {
  if (document.activeElement !== canvas) return;
  const text = e.clipboardData.getData('text');
  if (text) send({ t: 'paste', text });
});

// --- Tombol --------------------------------------------------------------

function setControls() {
  $('controls').classList.toggle('disabled', !active);
  $('screenPower').classList.toggle('on', screenOff);
  $('screenPower').hidden = !!active && appMode; // tidak bisa dilakukan tanpa adb
}

// Lewat aplikasi pendamping, foto layar diambil dari gambar yang sedang tampil.
function saveFrame() {
  canvas.toBlob((blob) => {
    const name = `hp-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
    const link = el('a', { href: URL.createObjectURL(blob), download: name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    toast(`Foto layar diunduh: ${name}`);
  });
}

$('controls').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (appMode && b.dataset.send === '{"t":"screenshot"}') saveFrame();
  else if (b.dataset.key) send({ t: 'key', code: Number(b.dataset.key) });
  else if (b.dataset.send) send(JSON.parse(b.dataset.send));
  else if ('back' in b.dataset) send({ t: 'back' });
  else if (b.id === 'screenPower') {
    screenOff = !screenOff;
    send({ t: 'screen', on: !screenOff });
    setControls();
  } else if (b.id === 'fullscreen') {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.querySelector('main').requestFullscreen();
  }
});

$('connectForm').addEventListener('submit', (e) => {
  e.preventDefault();
  send({ t: 'connect', host: $('host').value.trim(), port: $('port').value });
});
$('pairForm').addEventListener('submit', (e) => {
  e.preventDefault();
  send({ t: 'pair', host: $('pairHost').value.trim(), port: $('pairPort').value, code: $('pairCode').value.trim() });
});
$('codeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  send({ t: 'addCompanion', host: $('codeHost').value.trim(), code: $('code').value });
});
$('discover').addEventListener('click', () => {
  $('discovered').replaceChildren(el('li', { className: 'empty', textContent: 'Mencari…' }));
  send({ t: 'discover' });
});

$('quality').value = stored('quality', 'sedang');
$('quality').addEventListener('change', () => {
  localStorage.quality = $('quality').value;
  if (active) start(active);
});
$('desktopNotif').checked = stored('desktopNotif', 'true') === 'true';
$('desktopNotif').addEventListener('change', () => {
  localStorage.desktopNotif = $('desktopNotif').checked;
  send({ t: 'desktopNotifications', on: $('desktopNotif').checked });
});
$('showOngoing').addEventListener('change', renderNotifications);

setControls();
renderDevices();
renderNotifications();
openSocket();
setInterval(maybeStart, 2000);
