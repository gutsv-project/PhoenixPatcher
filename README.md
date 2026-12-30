# PhoenixPatcher

Unlock Discord Phoenix on your own machine. PhoenixPatcher downloads the official Phoenix build from Discord, patches out the **"No Access — this client is only available for select users"** gate locally, turns on Experiments, and re-patches itself every time Discord ships an update. Works on Windows, Linux, and macOS.

**[Download the latest release](https://github.com/gutsv-project/PhoenixPatcher/releases/latest)** · **[Join our Discord](https://discord.gg/gutsv)**

## What is Discord Phoenix, and why "No Access"?

Phoenix is Discord's next-generation desktop client (shown in-app as "Discord Development"). Discord ships it behind an allowlist, so most accounts open it and hit:

> **No Access** — This client is only available for select users. Log out to use another account.

PhoenixPatcher removes that account gate from a local copy of the build. Your account then opens Phoenix like an allowed one, with the Experiments page turned on. No Discord files ship with this tool, nothing downloads until you run it, and the patch touches only your local copy.

## Features

- **Opens Phoenix on any account** — patches out the access gate, so you never see "No Access".
- **Experiments on by default** — unlocks the Experiments page in Settings.
- **Survives updates** — re-downloads and re-patches whenever Discord ships a new build, so the bypass does not disappear on the next launch.
- **Cross-platform** — Windows, Linux, and macOS, on x64 and ARM64.
- **No Node.js on Windows and macOS** — these packages ship a self-contained binary and add an app shortcut.

## Download and install

Pick the package for your system from **[Releases](https://github.com/gutsv-project/PhoenixPatcher/releases/latest)**.

### Windows

- **Setup** (`...-setup-windows.zip`) — unzip, run `install.bat`. It downloads and patches Phoenix, then adds a **Desktop** and **Start Menu** shortcut with the Phoenix icon.
- **Portable** (`...-portable-windows.zip`) — unzip, run `Discord Phoenix.bat` to launch in place.

Both are self-contained. Windows needs no Node.js.

### macOS

- **Setup** (`...-setup-macos.zip`) — unzip, run `install.command`. It downloads and patches Phoenix, then adds **Discord Phoenix** to `~/Applications`.
- **Portable** (`...-portable-macos.zip`) — unzip, run `Discord Phoenix.command` to launch in place.

Both are self-contained, for Apple Silicon and Intel. macOS needs no Node.js.

> macOS note: patching breaks Discord's code signature, so the patcher re-signs the app locally. macOS asks for microphone, camera and screen recording access again, and may ask you to log in again. The package itself is not notarized: the first time, allow it under System Settings → Privacy & Security → **Open Anyway**.

### Linux

- **Setup** (`...-setup-linux.zip`) — unzip, run `install.sh`. It downloads and patches Phoenix, then adds an app entry.
- **Portable** (`...-portable-linux.zip`) — unzip, run `Discord Phoenix.sh` to run it in place.

These need Node.js 24 or newer (https://nodejs.org).

## How it works

1. PhoenixPatcher fetches the official Phoenix build straight from Discord's servers and checks its SHA-256.
2. It flips the host's account-access check to "granted" and enables the Experiments settings page, in a local copy only.
3. It launches that patched copy.
4. On the next launch after Discord ships a new build, it re-downloads, re-patches, and keeps the previous install as a backup.

Patching is local and reversible: delete the install folder to remove it.

## Fixing "No Access" on Discord Phoenix

If Phoenix shows **"No Access — only available for select users"** and you want in, run PhoenixPatcher once. It patches the gate and opens the client on your account. If a Discord update brings the gate back, the next launch re-applies the patch automatically.

## Community and support

Questions, help, build requests, and release news live in our Discord:

**[discord.gg/gutsv](https://discord.gg/gutsv)**

## Thanks

Thanks to Vendicated.

## Disclaimer

PhoenixPatcher patches a local copy of Discord's own build for personal use. You run it on your own account and machine. Modifying the client can violate Discord's Terms of Service; use it at your own risk.
