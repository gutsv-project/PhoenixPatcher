import { createHash } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { pipeline } from "node:stream/promises";
import { parseArgs, styleText } from "node:util";
import { createBrotliDecompress } from "node:zlib";

import type { DesktopPatchOptions } from "../src/desktop/archive.ts";
import {
    type architectures,
    channels,
    defaultChannel,
    downloadDesktopPackage,
    getDesktopPackage,
    isArchitecture,
    isChannel,
    isPlatform,
    type platforms
} from "../src/desktop/download.ts";
import { writeDesktopDirectory } from "./lib/installDesktop.ts";
import { createProgressDisplay, trackBytes } from "./lib/progress.ts";

const stateFile = join(homedir(), ".phoenix-updater-state.json");

interface Installation {
    sha256: string;
    version: string;
    platform: keyof typeof platforms;
    arch: keyof typeof architectures;
    channel: keyof typeof channels;
    experiments: boolean;
    updatedAt: string;
}

interface State {
    version: 1;
    installs: Record<string, Installation>;
}

// Pure decision used by the self-test: when must we (re)patch and install?
export function needsUpdate(options: {
    installedSha?: string;
    latestSha: string;
    destinationExists: boolean;
    force: boolean;
}) {
    if (options.force || !options.destinationExists) {
        return true;
    }
    return options.installedSha !== options.latestSha;
}

export async function readState(path = stateFile): Promise<State> {
    const empty: State = { version: 1, installs: {} };
    let raw: string;
    try {
        raw = await readFile(path, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return empty;
        }
        throw error;
    }
    let parsed: Partial<State>;
    try {
        parsed = JSON.parse(raw) as Partial<State>;
    } catch {
        return empty;
    }
    if (parsed?.version !== 1 || typeof parsed.installs !== "object" || parsed.installs === null) {
        return empty;
    }
    return { version: 1, installs: parsed.installs };
}

export async function writeState(state: State, path = stateFile) {
    const staging = `${path}.${process.pid}.tmp`;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(staging, `${JSON.stringify(state, null, 2)}\n`);
    await rename(staging, path);
}

export function defaultDestination() {
    const home = homedir();
    switch (process.platform) {
        case "win32":
            return join(process.env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "DiscordPhoenix");
        case "darwin":
            return join(home, "Applications", "DiscordPhoenix");
        default:
            return join(home, ".local", "share", "DiscordPhoenix");
    }
}

// The channel this install follows (persisted in the state file), or the default.
export async function savedChannel(destination: string): Promise<keyof typeof channels> {
    const saved = (await readState()).installs[destination]?.channel;
    return typeof saved === "string" && isChannel(saved) ? saved : defaultChannel;
}

// Ask once, on a fresh install, which track to follow. Only prompts on an interactive terminal
// (the Windows install.bat or a shell); a GUI launch has no TTY and silently takes the default.
async function promptChannel(): Promise<keyof typeof channels> {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        return defaultChannel;
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
        const answer = (
            await rl.question(
                "Hangi Phoenix sürümü kurulsun? [1] Stable  [2] Development (kırmızı ikon)\nSeçim [1/2, varsayılan 1]: "
            )
        )
            .trim()
            .toLowerCase();
        return answer === "2" || answer.startsWith("d") ? "development" : "stable";
    } finally {
        rl.close();
    }
}

// The channel for this run: an explicit --channel wins; otherwise the choice saved for this install;
// otherwise ask (fresh install), falling back to the default when not running interactively.
export async function resolveChannel(destination: string, flag?: string): Promise<keyof typeof channels> {
    if (typeof flag === "string" && flag) {
        if (!isChannel(flag)) {
            throw new Error("Choose --channel stable or development.");
        }
        return flag;
    }
    const saved = (await readState()).installs[destination]?.channel;
    if (typeof saved === "string" && isChannel(saved)) {
        return saved;
    }
    return promptChannel();
}

function versionFromFilename(filename: string) {
    return /^discord-phoenix-(.+)-(?:linux|osx|win)-(?:x64|arm64)\.zip$/.exec(filename)?.[1] ?? "unknown";
}

// A complete install always carries Discord's packaging manifest; treat its absence as "not installed"
// so a half-written or externally broken directory self-heals on the next run instead of launching nothing.
async function installExists(destination: string) {
    const info = await stat(join(destination, "discord-packaging.json")).catch(() => undefined);
    return info?.isFile() ?? false;
}

const progress = createProgressDisplay();

// Downloads the latest build, verifies Discord's SHA-256, patches it (same
// inject/bypass as the manual patcher) and installs it into destination with
// the backup/rollback that writeDesktopDirectory provides.
async function patchAndInstall(
    pkg: Awaited<ReturnType<typeof getDesktopPackage>>,
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    destination: string,
    experiments: boolean,
    signal: AbortSignal
) {
    const { body, sha256, size } = await downloadDesktopPackage(pkg, signal);
    // Stage on the destination's filesystem, not tmpdir(): the unpacked build is
    // multiple GB and a small /tmp (often tmpfs) would run out of space.
    await mkdir(dirname(destination), { recursive: true });
    const directory = await mkdtemp(join(dirname(destination), ".discord-phoenix-tmp-"));
    try {
        const tarPath = join(directory, "full.tar");
        const hash = createHash("sha256");
        const status = "Downloading and unpacking the build";
        progress.message(status);
        const checked = body.pipeThrough(
            trackBytes(
                completed => progress.update({ status, completed, total: size }),
                chunk => hash.update(chunk)
            )
        );
        await pipeline(checked, createBrotliDecompress(), createWriteStream(tarPath));
        if (hash.digest("hex") !== sha256) {
            throw new Error("The downloaded package does not match Discord's SHA-256 digest.");
        }

        const tar = await openAsBlob(tarPath);
        const options: DesktopPatchOptions = {
            experiments,
            onProgress: progress.update,
            onWarning(message) {
                progress.clear();
                console.warn(message);
            }
        };
        progress.message("Patching and installing the app…");
        await writeDesktopDirectory(tar, platform, arch, destination, true, options);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

export function hostPlatform() {
    return ({ darwin: "osx", win32: "win", linux: "linux" } as Record<string, string>)[process.platform];
}

export async function runOnce(
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    destination: string,
    experiments: boolean,
    force: boolean,
    checkOnly: boolean,
    channel: keyof typeof channels,
    signal: AbortSignal
) {
    progress.message(`Checking the latest Phoenix build for ${platform} ${arch} (${channels[channel]})…`);
    const pkg = await getDesktopPackage(platform, arch, channel, signal);
    const version = versionFromFilename(pkg.filename);
    const state = await readState();
    const installed = state.installs[destination];
    const exists = await installExists(destination);

    // Persist the channel choice even when no update follows, so later launches keep it —
    // but never on a dry --check run, which must not mutate the saved state.
    if (!checkOnly && installed && installed.channel !== channel) {
        installed.channel = channel;
        await writeState(state);
    }

    if (!needsUpdate({ installedSha: installed?.sha256, latestSha: pkg.sha256, destinationExists: exists, force })) {
        progress.finish();
        console.log(`Already up to date (version ${installed?.version ?? version}).`);
        return false;
    }

    if (checkOnly) {
        progress.finish();
        console.log(
            exists ? `Update available: version ${version}.` : `Not installed yet; version ${version} available.`
        );
        return true;
    }

    await patchAndInstall(pkg, platform, arch, destination, experiments, signal);
    state.installs[destination] = {
        sha256: pkg.sha256,
        version,
        platform,
        arch,
        channel,
        experiments,
        updatedAt: new Date().toISOString()
    };
    await writeState(state);

    progress.update({ status: "Update complete", completed: 1, total: 1 });
    progress.finish();
    if (platform === "osx") {
        console.warn("Patching invalidates Discord's code signature. macOS may refuse to run the modified app.");
    }
    console.log(`Installed version ${version} to ${destination}`);
    return true;
}

function sleep(ms: number, signal: AbortSignal) {
    return new Promise<void>(done => {
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            done();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            done();
        };
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

async function main() {
    const { values } = parseArgs({
        options: {
            platform: { type: "string" },
            architecture: { type: "string", default: process.arch },
            channel: { type: "string" },
            output: { type: "string" },
            "no-experiments": { type: "boolean" },
            daemon: { type: "boolean", default: false },
            interval: { type: "string", default: "3600" },
            check: { type: "boolean", default: false },
            force: { type: "boolean", short: "f", default: false },
            help: { type: "boolean", short: "h" }
        }
    });
    if (values.help) {
        console.log(
            `
Usage: pnpm update [--output DIR] [--platform linux|osx|win] [--architecture x64|arm64]
                   [--no-experiments] [--daemon] [--interval SECONDS] [--check] [--force|-f]

Keeps a patched Discord Phoenix install up to date. On the first run it performs the
initial install (the "setup"); afterwards it re-downloads, re-patches and reinstalls
whenever Discord ships a new build, so the bypass survives updates.

--output     Install directory to manage (default: a per-user location for this OS).
--channel    Which Phoenix track to follow: stable or development (default: the saved
             choice, else stable). The choice is remembered per install.
--check      Only report whether an update is available; install nothing.
--daemon     Keep running and check every --interval seconds.
--interval   Seconds between daemon checks (default: 3600).
--force, -f  Reinstall even if already up to date.
The install state is stored in ${stateFile}.`.trim()
        );
        return;
    }

    const platform = values.platform ?? hostPlatform();
    const arch = values.architecture;
    if (!isPlatform(platform) || !isArchitecture(arch)) {
        throw new Error("Choose --platform linux|osx|win and --architecture x64|arm64.");
    }
    if (values.output === "") {
        throw new Error("--output cannot be empty");
    }
    const interval = Number(values.interval);
    if (!Number.isFinite(interval) || interval < 60) {
        throw new Error("--interval must be a number of seconds (at least 60).");
    }

    const destination = resolve(values.output ?? defaultDestination());
    const experiments = !values["no-experiments"];
    const channel = await resolveChannel(destination, values.channel);

    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);

    if (!values.daemon) {
        await runOnce(platform, arch, destination, experiments, values.force, values.check, channel, controller.signal);
        return;
    }

    console.log(`Daemon started. Checking ${destination} every ${interval}s. Ctrl+C to stop.`);
    while (!controller.signal.aborted) {
        try {
            await runOnce(platform, arch, destination, experiments, false, false, channel, controller.signal);
        } catch (error) {
            progress.clear();
            console.error(`Update check failed: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (controller.signal.aborted) {
            break;
        }
        await sleep(interval * 1000, controller.signal);
    }
    console.log("Daemon stopped.");
}

if (import.meta.main) {
    main().catch(error => {
        progress.clear();
        console.error(styleText("red", error instanceof Error ? error.message : String(error)));
        process.exitCode = 1;
    });
}
