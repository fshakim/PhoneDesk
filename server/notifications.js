// Membaca notifikasi HP lewat "dumpsys notification" (tanpa aplikasi tambahan di HP).
import { execFile } from 'node:child_process';
import { shell } from './adb.js';

const APP_NAMES = {
  'com.whatsapp': 'WhatsApp',
  'com.whatsapp.w4b': 'WhatsApp Business',
  'org.telegram.messenger': 'Telegram',
  'com.google.android.gm': 'Gmail',
  'com.google.android.apps.messaging': 'Pesan',
  'com.instagram.android': 'Instagram',
  'com.facebook.orca': 'Messenger',
  'com.google.android.dialer': 'Telepon',
  'com.android.server.telecom': 'Telepon',
  'com.discord': 'Discord',
  'com.slack': 'Slack',
  'com.google.android.youtube': 'YouTube',
  'com.ss.android.ugc.trill': 'TikTok',
  'com.zhiliaoapp.musically': 'TikTok',
  'com.shopee.id': 'Shopee',
  'com.tokopedia.tkpd': 'Tokopedia',
  'com.gojek.app': 'Gojek',
  'com.grabtaxi.passenger': 'Grab',
  'com.android.shell': 'Shell',
  android: 'Sistem Android',
};

const appName = (pkg) => APP_NAMES[pkg] || pkg.split('.').filter((p) => !['com', 'android', 'app'].includes(p)).pop() || pkg;

// Nilai extras berbentuk "key=Tipe (isi)" dan isinya bisa lebih dari satu baris.
function extra(block, key) {
  const start = block.match(new RegExp(`^\\s*${key.replace('.', '\\.')}=(?:String|SpannableString|SpannedString|SpannableStringBuilder) \\(`, 'm'));
  if (!start) return '';
  const rest = block.slice(start.index + start[0].length);
  const end = rest.match(/\)[ \t]*\n(?=\s*(?:[\w.$]+=|\}))|\)[ \t]*$/);
  return (end ? rest.slice(0, end.index) : rest.split('\n')[0]).trim();
}

export function parseNotifications(dump) {
  const list = dump.split(/^ {0,2}Notification List:\s*$/m)[1];
  if (!list) return [];
  // Berhenti di judul bagian berikutnya (tepat dua spasi). Baris lanjutan teks
  // multi-baris mulai dari kolom 0, jadi tidak ikut memotong.
  const section = list.split(/^ {2}(?=\S)/m)[0];
  const result = new Map();

  for (const block of section.split(/^\s*NotificationRecord\(/m).slice(1)) {
    const head = block.split('\n')[0];
    const pkg = head.match(/pkg=([\w.]+)/)?.[1];
    if (!pkg) continue;
    const key = head.match(/key=([^:]+(?::[^ ]*?)?)(?:: |\s+appImportanceLocked|\))/)?.[1] || head;
    const flags = block.match(/^\s*flags=(\S+)/m)?.[1] || '';
    // Ringkasan grup hanya menduplikasi isi anggotanya.
    const isSummary = /GROUP_SUMMARY/.test(flags) || (flags.startsWith('0x') && (parseInt(flags, 16) & 0x200) !== 0);
    const ongoing = /ONGOING_EVENT/.test(flags) || (flags.startsWith('0x') && (parseInt(flags, 16) & 0x2) !== 0);
    const title = extra(block, 'android.title') || extra(block, 'android.title.big');
    const text = extra(block, 'android.bigText') || extra(block, 'android.text');
    if (isSummary || (!title && !text)) continue;
    const when = Number(block.match(/^\s*(?:mCreationTimeMs|mUpdateTimeMs)=(\d{12,})/m)?.[1] || block.match(/\bwhen=(\d{12,})/)?.[1] || 0);
    result.set(key, { key, pkg, app: appName(pkg), title, text, ongoing, when });
  }
  return [...result.values()].sort((a, b) => b.when - a.when);
}

const escapeMarkup = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Teks notifikasi dikirim lewat variabel lingkungan, tidak pernah disisipkan ke dalam skrip.
const TOAST_SCRIPT = [
  "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
  "$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
  "$text = $xml.GetElementsByTagName('text')",
  "$text.Item(0).AppendChild($xml.CreateTextNode($env:PHONEDESK_TITLE)) | Out-Null",
  "$text.Item(1).AppendChild($xml.CreateTextNode($env:PHONEDESK_BODY)) | Out-Null",
  "$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'",
  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($xml))",
].join('; ');

export function notifyCommand(title, body, platform = process.platform) {
  if (platform === 'win32') {
    return {
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', TOAST_SCRIPT],
      env: { PHONEDESK_TITLE: title, PHONEDESK_BODY: body },
    };
  }
  return { cmd: 'notify-send', args: ['-a', 'PhoneDesk', '-i', 'phone', '--', title, escapeMarkup(body)], env: {} };
}

function desktopNotify(n) {
  const { cmd, args, env } = notifyCommand(`${n.app}: ${n.title}`.slice(0, 120), n.text.slice(0, 300));
  execFile(cmd, args, { env: { ...process.env, ...env }, windowsHide: true }, () => {});
}

// Memunculkan notifikasi desktop untuk yang baru saja; daftar pertama hanya dicatat.
export function createNotifier(enabled) {
  let seen = null;
  return (list) => {
    const id = (n) => `${n.key}|${n.title}|${n.text}`;
    if (seen && enabled()) list.filter((n) => !n.ongoing && !seen.has(id(n))).slice(0, 5).forEach(desktopNotify);
    seen = new Set(list.map(id));
  };
}

export function watchNotifications(serial, { onList, onError, interval = 2500 }) {
  let timer;
  let stopped = false;
  let previous = '';

  async function poll() {
    try {
      const list = parseNotifications(await shell(serial, 'dumpsys notification --noredact'));
      if (stopped) return;
      const json = JSON.stringify(list);
      if (json !== previous) {
        previous = json;
        onList(list);
      }
    } catch (e) {
      if (!stopped) onError(e);
    }
    if (!stopped) timer = setTimeout(poll, interval);
  }

  poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
