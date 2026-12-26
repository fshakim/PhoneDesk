# PhoneDesk

[Bahasa Indonesia](README.md) · **English**

View and control an Android phone from a Linux or Windows laptop over USB, the same network (Wi-Fi/LAN), or
[Tailscale](https://tailscale.com). The phone screen, its notifications and the control buttons live in one window.

> The application interface is in Indonesian. Button names below are given as they appear on screen.

## Features

- **Phone screen** on the laptop: click to tap, drag to swipe, type with the laptop keyboard.
- **Phone notifications** in a side panel and as desktop notifications.
- **Controls:** Back, Home, Recents, volume, power, media, notification shade, rotate, screenshot, full screen.
- **Reply to, dismiss and clear all notifications** (needs the companion app; works in both modes). In USB mode the
  phone and laptop must also be on the same Wi-Fi or connected through Tailscale.
- **Lock screen guides:** where the PIN keys or pattern dots are when that screen shows as black on the laptop.
- **Phone discovery** on the LAN and Tailscale.
- Three video quality presets to match your network speed.

## Two ways to connect

| | **adb mode** ([scrcpy](https://github.com/Genymobile/scrcpy)) | **Companion app** |
|---|---|---|
| App installed on the phone | No | Once |
| Works without a cable | Depends on the phone | Yes |
| Reply / dismiss notifications | If the companion app is installed | Yes |
| Touch and typing | Smoother | Live; text is inserted into fields |
| Turn the phone screen off while mirroring | Yes | No |
| Android version | 5 and up | 9 and up |

## Requirements

- Linux (developed on Linux Mint 22.3) or Windows 10/11 ([see below](#windows))
- Node.js 20 or newer
- `adb` (Android platform-tools)
- Google Chrome or Chromium, or Microsoft Edge on Windows (WebCodecs is needed for video)
- Linux: `notify-send` for desktop notifications

## Installation on Linux

```bash
git clone https://github.com/fshakim/PhoneDesk.git
cd PhoneDesk
npm install                 # once
bash phonedesk.sh           # open the app
bash install-shortcut.sh    # optional: add it to the application menu
```

## Windows

1. Install the LTS version of [Node.js](https://nodejs.org).
2. Download [Android platform-tools](https://developer.android.com/tools/releases/platform-tools) and extract it to
   `C:\platform-tools` (not needed if Android Studio is already installed).
3. Download this project (`git clone` or **Code → Download ZIP**), then double-click **`phonedesk.cmd`**.
   Dependencies are installed automatically the first time.
4. Optional, create Desktop and Start menu shortcuts:
   `powershell -ExecutionPolicy Bypass -File windows\install-shortcut.ps1`

PhoneDesk opens in Google Chrome, or in Microsoft Edge if Chrome is missing. Some phones need a
[USB driver](https://developer.android.com/studio/run/oem-usb) before Windows sees them.

Settings are stored in `%APPDATA%\PhoneDesk`. Desktop notifications appear under the name *Windows PowerShell*.
If the companion app was installed from another computer, install it again from this one.

> On a GitHub Actions Windows machine the tests, launcher, notification script and shortcut installer run.
> It has **not been tested with a phone connected to a Windows computer** yet.

## Phone setup (once)

1. Settings → About phone → tap **Build number** 7 times.
2. Developer options → enable **USB debugging**.
3. Xiaomi/Redmi/POCO: also enable **USB debugging (Security settings)** so the laptop can send input.
4. Plug in the USB cable, tick **Always allow**, then tap **Allow**. The screen appears right away.

## Wireless: companion app (recommended)

1. Connect the phone over USB.
2. Press **Pasang aplikasi pendamping** (install companion app) on the phone in the device list. PhoneDesk installs
   the APK, grants its permissions (screen capture, notification access, accessibility, modify system settings,
   battery optimisation exemption, plus *Autostart* on Xiaomi) and pairs a key.
3. Unplug the cable. The phone shows up as **Aplikasi di HP** and connects over Wi-Fi or Tailscale.
4. On the phone, allow PhoneDesk to run in the background / auto-start (important on Oppo and Xiaomi).

If a permission could not be granted automatically, open the PhoneDesk app on the phone and enable the items marked ✗.

**Without any cable:** install [`vendor/phonedesk-companion.apk`](vendor/phonedesk-companion.apk) by hand, grant the
permissions in the app, then use **Tambah HP dengan kode** (add phone by code) on the laptop.

**To remove:** press **Hapus** in the device list, then uninstall PhoneDesk from the phone.

## Wireless: network debugging (adb mode)

- **Jadikan nirkabel** (make wireless): press it while the phone is on USB, then unplug. Repeat after a phone restart.
- **Pairing (Android 11+):** Developer options → *Wireless debugging* → *Pair device with pairing code*.
  Enter the IP, port and code in the pairing form, then connect using the IP and port shown on the
  *Wireless debugging* page (that port differs from the pairing port).

> **Some phones switch debugging off as soon as the cable is unplugged.** This happens on the Oppo CPH1923
> (Android 9). Use the companion app on such phones.

## Tailscale

Install Tailscale on the phone and the laptop with the same account, make sure both show *Connected*, then press
**Cari HP di jaringan** (find phones on the network). On mobile data, pick the **Hemat** (low data) quality.

## Controls

| On the laptop | On the phone |
|---|---|
| Click / hold / drag | Tap / long press / swipe |
| Mouse wheel | Scroll |
| Right click / Esc | Back |
| Middle click | Home |
| Typing (after clicking the screen) | Typing |
| Ctrl+V | Paste the laptop clipboard |

Screenshots are saved to `~/Pictures/PhoneDesk` in adb mode, and to the browser's download folder in app mode.

## Lock screen (PIN / pattern)

Android protects the PIN, pattern and password screens, so they may show as black on the laptop: in the companion
app, and in USB mode on Android 11 and up.
PhoneDesk draws **position guides**: pattern dots or number keys on top of the screen. Click or draw as usual.
Only the positions are sent, not the screen contents or what you enter. The guides come from the companion app, so
it must be installed, for USB mode too. USB mode on Android 10 and below shows the lock screen itself.

The guides are recognised from the stock Android lock screen. On a manufacturer's own lock screen they may not appear.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Phone does not appear when plugged in | Try another data cable; some cables only charge. |
| Status is *unauthorized* | On the phone, tick **Always allow** and tap **Allow**. |
| Screen shows but clicks do nothing | Xiaomi: *USB debugging (Security settings)*. Oppo/Realme: *Disable permission monitoring*. |
| Cannot connect over Tailscale | Check that the Tailscale VPN on the phone really is *Connected*. |
| Connection drops when unplugging | Use the companion app. |
| Notifications missing or cannot be dismissed | On the phone, open **Notification access**, turn PhoneDesk off and on again. Xiaomi: also enable **Autostart**. |
| The phone app gets killed | Disable battery optimisation and allow auto-start. |

## Test status

- adb mode: Android 14 emulator, and an Oppo CPH1923 (Android 9) over USB and Tailscale.
- Companion app: Android 9 emulator, Oppo CPH1923 (Android 9) and Xiaomi 2312DRA50G (Android 16, HyperOS).
- Live gestures, latency control, lock screen guides and clear-all notifications: fully tested on the Android 9
  emulator. On the Xiaomi, installation, the notification service and pattern lock detection were checked.

## Limitations

- Phone audio is not forwarded.
- Android only.
- Apps that block screen capture (banking apps, for example) show a black screen.
- adb mode without the companion app: notifications are polled about every 2.5 seconds; you can view and open
  them, but not reply or dismiss.
- App mode: text is inserted into the focused field (Enter does not send on Android 9). On a slow network the picture
  gets blurrier and some frames are skipped so it keeps up with the phone. On Android 14 and up, screen capture consent is asked on every connection.

## Security

- The laptop server listens on `127.0.0.1` only and requires a token.
- The phone app listens on port 27185, for local/Tailscale addresses only. Traffic is encrypted (AES-256-GCM)
  with the pairing key, stored in `~/.config/phonedesk/config.json` (readable by its owner only), or
  `%APPDATA%\PhoneDesk\config.json` on Windows.
- Anyone holding the pairing key can see and control the phone. Do not share it.
- **Jadikan nirkabel** opens adb port 5555 on the phone until it is restarted. Avoid it on public Wi-Fi.

## Development

```bash
npm test                  # unit tests
bash android/build.sh     # rebuild the APK (needs the Android SDK and a JDK)
```

| Folder | Contents |
|---|---|
| `server/` | Node.js server: adb, scrcpy protocol, companion app, notifications |
| `public/` | Web interface |
| `android/` | Companion app source (Java, no Gradle) |
| `test/` | Unit tests |
| `windows/` | Windows launcher and shortcut installer |
| `vendor/` | Companion APK and `scrcpy-server` |

The APK is signed with a local key generated at build time. If you rebuild it on another machine, uninstall the old
version from the phone before installing.

Environment variables: `PHONEDESK_PORT` (default 27184), `PHONEDESK_ADB` (path to adb),
`PHONEDESK_CONFIG` (default `~/.config/phonedesk`, on Windows `%APPDATA%\PhoneDesk`).

## Third-party components

- `vendor/scrcpy-server` is the server from [scrcpy](https://github.com/Genymobile/scrcpy) 4.0,
  [Apache 2.0](vendor/scrcpy-LICENSE) licensed.
- [ws](https://github.com/websockets/ws), MIT licensed.
