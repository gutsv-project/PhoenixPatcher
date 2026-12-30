import { execFile } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

import { defaultDestination } from "./autoUpdate.ts";
import { entrypoint, withEntrypointSuffix } from "./launch.ts";

const run = promisify(execFile);

export interface LauncherEnv {
    // The command (argv) the app entry should run, already resolved: either
    // [nodePath, scriptPath] or [standaloneBinaryPath].
    exec: string[];
    home: string;
    appData?: string;
    // Absolute path to an icon source (on Windows, the installed Phoenix .exe, whose embedded Discord
    // Development logo is red; on macOS, the installed app's .icns). Omitted when the app is not installed
    // yet; the shortcut then has no icon.
    icon?: string;
    // Absolute path to the user's Desktop. Windows can redirect it (e.g. to OneDrive), so
    // %USERPROFILE%\Desktop may not exist; resolved from the system when omitted.
    desktop?: string;
}

interface PlanFile {
    path: string;
    contents: string;
    mode?: number;
}

interface Plan {
    files: PlanFile[];
    copies?: { from: string; path: string; mode?: number }[];
    commands: { cmd: string; args: string[] }[];
    // Paths/commands to undo an install.
    remove: string[];
    uninstallCommands?: { cmd: string; args: string[] }[];
    description: string;
}

function quoteArg(value: string) {
    return `"${value.replace(/"/g, '\\"')}"`;
}

// Describes the per-user app entry that runs launch.ts, so Phoenix shows up like
// a normal app and checks for updates at launch. Pure, so it can be asserted in
// tests without touching the real system.
export function launcherPlan(platform: NodeJS.Platform, env: LauncherEnv): Plan {
    const exec = env.exec.map(quoteArg).join(" ");
    const workingDir = dirname(env.exec[env.exec.length - 1]);
    if (platform === "linux") {
        const dir = join(env.home, ".local", "share", "applications");
        const path = join(dir, "discord-phoenix.desktop");
        const contents = `[Desktop Entry]
Name=Discord Phoenix
Comment=Discord Phoenix (patched, updates at launch)
Exec=${exec} %U
Icon=discord
Type=Application
Categories=Network;InstantMessaging;
StartupWMClass=discord
Terminal=false
MimeType=x-scheme-handler/discord;
`;
        return {
            files: [{ path, contents }],
            commands: [{ cmd: "update-desktop-database", args: [dir] }],
            remove: [path],
            description: `app menu entry ${path}`
        };
    }
    if (platform === "darwin") {
        const app = join(env.home, "Applications", "Discord Phoenix.app");
        const binary = join(app, "Contents", "MacOS", "launch");
        const plist = join(app, "Contents", "Info.plist");
        const icon = join(app, "Contents", "Resources", "AppIcon.icns");
        // The self-contained binary goes inside the bundle, so the app outlives the unzipped download.
        // A checkout (node + script) keeps a stub that runs it in place.
        const standalone = env.exec.length === 1;
        // LSUIElement keeps this short-lived updater out of the Dock, where Discord then shows up with its
        // own icon. discord:// links belong to Discord's bundle, which registers them itself.
        const info = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key>
    <string>Discord Phoenix</string>
    <key>CFBundleIdentifier</key>
    <string>com.acerhizmq.discord-phoenix</string>
    <key>CFBundleExecutable</key>
    <string>launch</string>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>LSUIElement</key>
    <true/>
</dict>
</plist>
`;
        return {
            files: [
                { path: plist, contents: info },
                ...(standalone ? [] : [{ path: binary, contents: `#!/bin/sh\nexec ${exec} "$@"\n`, mode: 0o755 }])
            ],
            copies: [
                ...(standalone ? [{ from: env.exec[0], path: binary, mode: 0o755 }] : []),
                ...(env.icon ? [{ from: env.icon, path: icon }] : [])
            ],
            commands: [],
            remove: [app],
            description: `app bundle ${app}`
        };
    }
    if (platform === "win32") {
        // win32.join so the .lnk paths use backslashes regardless of the host OS.
        const programs = win32.join(
            env.appData ?? win32.join(env.home, "AppData", "Roaming"),
            "Microsoft",
            "Windows",
            "Start Menu",
            "Programs"
        );
        // A Start Menu entry and a Desktop shortcut, both named "Discord Phoenix".
        const desktop = env.desktop ?? win32.join(env.home, "Desktop");
        const links = [win32.join(programs, "Discord Phoenix.lnk"), win32.join(desktop, "Discord Phoenix.lnk")];
        const target = env.exec[0];
        const args = env.exec
            .slice(1)
            .map(a => `"${a}"`)
            .join(" ");
        // PowerShell is the portable way to create a .lnk without extra tooling.
        const commands = links.map(link => {
            const ps = [
                `$s = (New-Object -ComObject WScript.Shell).CreateShortcut(${JSON.stringify(link)})`,
                `$s.TargetPath = ${JSON.stringify(target)}`,
                `$s.Arguments = ${JSON.stringify(args)}`,
                `$s.WorkingDirectory = ${JSON.stringify(workingDir)}`,
                ...(env.icon ? [`$s.IconLocation = ${JSON.stringify(`${env.icon},0`)}`] : []),
                `$s.Save()`
            ].join("; ");
            return { cmd: "powershell", args: ["-NoProfile", "-Command", ps] };
        });
        return {
            files: [],
            commands,
            remove: links,
            description: `Start Menu and Desktop shortcuts for Discord Phoenix`
        };
    }
    throw new Error(`Unsupported platform: ${platform}`);
}

// The Windows build ships its own channel icon as app.ico (stable = blue, development = red); point
// the shortcuts at it. Falls back to the installed executable, then to no icon (nothing downloaded
// yet). Using app.ico also avoids referencing the multi-hundred-MB runtime executable.
async function phoenixIcon(destination: string | undefined) {
    if (process.platform === "darwin" && destination) {
        const resources = join(destination, entrypoint(destination), "Contents", "Resources");
        const icon = (await readdir(resources).catch(() => [])).find(name => name.endsWith(".icns"));
        return icon && join(resources, icon);
    }
    if (process.platform !== "win32" || !destination) {
        return undefined;
    }
    const candidates = [win32.join(destination, "app.ico")];
    try {
        const manifest = JSON.parse(await readFile(win32.join(destination, "discord-packaging.json"), "utf8"));
        // runtime_executable already carries ".exe" on Windows; withEntrypointSuffix won't double it.
        if (typeof manifest.runtime_executable === "string" && manifest.runtime_executable) {
            candidates.push(win32.join(destination, withEntrypointSuffix(manifest.runtime_executable, "win32")));
        }
    } catch {
        // No readable manifest; the app.ico candidate above still covers a normal install.
    }
    for (const candidate of candidates) {
        try {
            await stat(candidate);
            return candidate;
        } catch {
            // Try the next candidate.
        }
    }
    return undefined;
}

// Windows can redirect the Desktop (e.g. to OneDrive), so %USERPROFILE%\Desktop may not exist and
// writing a .lnk there throws DirectoryNotFoundException. Ask Windows for the real Desktop folder;
// fall back to the default on any failure.
async function desktopDirectory() {
    if (process.platform !== "win32") {
        return undefined;
    }
    try {
        const { stdout } = await run("powershell", [
            "-NoProfile",
            "-Command",
            "[Environment]::GetFolderPath('DesktopDirectory')"
        ]);
        return stdout.trim() || undefined;
    } catch {
        return undefined;
    }
}

// Creates (or with uninstall=true, removes) the per-user app entry that runs `exec`.
export async function installLauncher(exec: string[], uninstall: boolean, destination?: string) {
    const icon = uninstall ? undefined : await phoenixIcon(destination);
    const desktop = await desktopDirectory();
    const plan = launcherPlan(process.platform, { exec, home: homedir(), appData: process.env.APPDATA, icon, desktop });

    if (uninstall) {
        for (const path of plan.remove) {
            await rm(path, { recursive: true, force: true });
        }
        for (const { cmd, args } of plan.uninstallCommands ?? []) {
            await run(cmd, args).catch(() => undefined);
        }
        console.log(`Removed ${plan.description}`);
        return;
    }

    // Copied by content, so a browser's quarantine flag on the download does not follow the binary.
    const copies = await Promise.all(
        (plan.copies ?? []).map(async ({ from, path, mode }) => ({ path, mode, contents: await readFile(from) }))
    );
    for (const file of [...plan.files, ...copies]) {
        await mkdir(dirname(file.path), { recursive: true });
        // Replace rather than overwrite: macOS kills a signed executable rewritten in place.
        await rm(file.path, { force: true });
        await writeFile(file.path, file.contents);
        if (file.mode !== undefined) {
            await chmod(file.path, file.mode);
        }
    }
    for (const { cmd, args } of plan.commands) {
        // update-desktop-database is optional; a missing tool must not fail the install.
        await run(cmd, args).catch(error => {
            console.warn(`Skipped '${cmd}': ${error instanceof Error ? error.message : String(error)}`);
        });
    }
    console.log(`Installed ${plan.description}`);
}

async function main() {
    const { values } = parseArgs({
        options: { uninstall: { type: "boolean", default: false }, help: { type: "boolean", short: "h" } }
    });
    if (values.help) {
        console.log(
            `
Usage: pnpm install-launcher [--uninstall]

Creates a per-user app entry that runs scripts/launch.ts, so Discord Phoenix opens
like a normal app and checks for updates on launch. Linux writes a .desktop entry,
macOS an app bundle in ~/Applications, Windows a Start Menu shortcut.
--uninstall removes it.`.trim()
        );
        return;
    }

    const script = resolve(fileURLToPath(import.meta.url), "..", "launch.ts");
    await installLauncher([process.execPath, script], Boolean(values.uninstall), defaultDestination());
}

if (import.meta.main) {
    main().catch(error => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}
