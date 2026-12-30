import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { type channels, isArchitecture, isPlatform } from "../src/desktop/download.ts";
import { defaultDestination, hostPlatform, resolveChannel, runOnce, savedChannel } from "./autoUpdate.ts";
import { macMessage } from "./lib/macos.ts";

// Root-level entry point suffix per platform. The base name is the build's own runtime_executable
// (development ships "DiscordDevelopment", stable "Discord"), read from its packaging manifest.
const entrypointSuffix = { linux: "", darwin: ".app", win32: ".exe" };
const developmentName = { linux: "DiscordDevelopment", darwin: "Discord Development", win32: "DiscordDevelopment" };

// Root launcher base names per platform, most common first. Used when the packaging manifest is
// missing or names a file that is not actually installed (e.g. a stable install has "Discord", not
// the development default), so we never spawn a path that does not exist.
const launcherCandidates: Record<keyof typeof entrypointSuffix, string[]> = {
    linux: ["Discord", "DiscordDevelopment", "DiscordCanary", "DiscordPtb"],
    darwin: ["Discord", "Discord Development", "Discord Phoenix", "Discord Canary", "Discord PTB"],
    win32: ["Discord", "DiscordDevelopment", "DiscordCanary", "DiscordPTB"]
};

// Add the platform entry-point extension unless the name already carries it. Discord's
// Windows packaging manifest lists runtime_executable as "DiscordDevelopment.exe" already,
// so blindly appending ".exe" would spawn "DiscordDevelopment.exe.exe" (ENOENT).
export function withEntrypointSuffix(name: string, platform: keyof typeof entrypointSuffix) {
    const suffix = entrypointSuffix[platform];
    if (platform === "darwin") {
        // The macOS manifest names the executable inside the bundle ("Discord.app/Contents/MacOS/Discord").
        name = name.split("/")[0];
    }
    return suffix && !name.endsWith(suffix) ? name + suffix : name;
}

export function entrypoint(destination: string) {
    const platform = process.platform as keyof typeof entrypointSuffix;
    if (!(platform in entrypointSuffix)) {
        throw new Error(`Unsupported platform: ${process.platform}`);
    }
    // Prefer the build's own manifest, but only when the file it names is actually present: a stable
    // install names "Discord", and a missing/stale manifest must not strand us on a nonexistent path.
    try {
        const manifest = JSON.parse(readFileSync(join(destination, "discord-packaging.json"), "utf8"));
        if (typeof manifest.runtime_executable === "string" && manifest.runtime_executable) {
            const named = withEntrypointSuffix(manifest.runtime_executable, platform);
            if (existsSync(join(destination, named))) {
                return named;
            }
        }
    } catch {
        // No readable manifest (e.g. nothing installed yet); scan for whichever launcher is installed.
    }
    for (const candidate of launcherCandidates[platform]) {
        const named = withEntrypointSuffix(candidate, platform);
        if (existsSync(join(destination, named))) {
            return named;
        }
    }
    // Nothing is installed yet; keep the development default so the error names a concrete file.
    return withEntrypointSuffix(developmentName[platform], platform);
}

export function launchCommand(destination: string, forward: string[]) {
    const target = join(destination, entrypoint(destination));
    // macOS apps are bundles, so hand them to `open` instead of exec'ing a file.
    if (process.platform === "darwin") {
        return { command: "open", args: ["-a", target, "--args", ...forward] };
    }
    return { command: target, args: forward };
}

// Starts the installed Discord, detached, forwarding any launch args (e.g. discord:// URLs).
export function launchDiscord(destination: string, forward: string[]) {
    const { command, args } = launchCommand(destination, forward);
    const discord = spawn(command, args, { detached: true, stdio: "ignore" });
    discord.on("error", error => {
        reportFailure(new Error(`Could not start Discord from ${destination}: ${error.message}`));
    });
    if (process.platform === "darwin") {
        // `open` returns right away; its exit code is the only sign that macOS refused the app.
        discord.on("exit", code => {
            if (code) {
                reportFailure(new Error(`macOS could not open Discord from ${destination}.`));
            }
        });
        return;
    }
    discord.unref();
}

export function reportFailure(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    macMessage("alert", message);
    process.exitCode = 1;
}

// Best-effort update check, then start Discord. Shared by the Node launcher and the
// standalone binary; never blocks starting Discord on a failed/offline check.
export async function updateThenLaunch(destination: string, forward: string[], channel?: keyof typeof channels) {
    const platform = hostPlatform();
    const arch = process.arch;
    if (isPlatform(platform) && isArchitecture(arch)) {
        const controller = new AbortController();
        try {
            await runOnce(
                platform,
                arch,
                destination,
                true,
                false,
                false,
                channel ?? (await savedChannel(destination)),
                controller.signal
            );
        } catch (error) {
            // Without an install there is nothing to fall back to, so say why instead of opening nothing.
            if (!existsSync(join(destination, entrypoint(destination)))) {
                throw error;
            }
            console.warn(
                `Update check did not complete; starting the current install. ${error instanceof Error ? error.message : String(error)}`
            );
        }
    }
    launchDiscord(destination, forward);
}

async function main() {
    const { values, positionals } = parseArgs({
        options: { output: { type: "string" }, channel: { type: "string" }, help: { type: "boolean", short: "h" } },
        allowPositionals: true,
        strict: false
    });
    if (values.help) {
        console.log(
            `
Usage: pnpm launch [--output DIR] [-- <args passed to Discord>]

Checks for a Phoenix update (fast when already current), applies it, then starts
Discord. This is how Phoenix behaves like the normal client: it looks for updates
at launch instead of running a background service. If the check fails (e.g. offline),
Discord still starts.`.trim()
        );
        return;
    }
    const destination = resolve(
        typeof values.output === "string" && values.output ? values.output : defaultDestination()
    );
    const channel = await resolveChannel(destination, typeof values.channel === "string" ? values.channel : undefined);
    await updateThenLaunch(destination, positionals as string[], channel);
}

if (import.meta.main) {
    main().catch(reportFailure);
}
