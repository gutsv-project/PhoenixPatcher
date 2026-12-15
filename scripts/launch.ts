import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { type channels, isArchitecture, isChannel, isPlatform } from "../src/desktop/download.ts";
import { defaultDestination, hostPlatform, runOnce, savedChannel } from "./autoUpdate.ts";

// Root-level entry point suffix per platform. The base name is the build's own runtime_executable
// (development ships "DiscordDevelopment", stable "Discord"), read from its packaging manifest.
const entrypointSuffix = { linux: "", darwin: ".app", win32: ".exe" };
const developmentName = { linux: "DiscordDevelopment", darwin: "Discord Development", win32: "DiscordDevelopment" };

// Add the platform entry-point extension unless the name already carries it. Discord's
// Windows packaging manifest lists runtime_executable as "DiscordDevelopment.exe" already,
// so blindly appending ".exe" would spawn "DiscordDevelopment.exe.exe" (ENOENT).
export function withEntrypointSuffix(name: string, platform: keyof typeof entrypointSuffix) {
    const suffix = entrypointSuffix[platform];
    return suffix && !name.endsWith(suffix) ? name + suffix : name;
}

function entrypoint(destination: string) {
    const platform = process.platform as keyof typeof entrypointSuffix;
    if (!(platform in entrypointSuffix)) {
        throw new Error(`Unsupported platform: ${process.platform}`);
    }
    let name = developmentName[platform];
    try {
        const manifest = JSON.parse(readFileSync(join(destination, "discord-packaging.json"), "utf8"));
        if (typeof manifest.runtime_executable === "string" && manifest.runtime_executable) {
            name = manifest.runtime_executable;
        }
    } catch {
        // No readable manifest (e.g. nothing installed yet); fall back to the development launcher name.
    }
    return withEntrypointSuffix(name, platform);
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
        console.error(`Could not start Discord from ${destination}: ${error.message}`);
        process.exitCode = 1;
    });
    discord.unref();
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
    const channel =
        (typeof values.channel === "string" ? values.channel : undefined) ?? (await savedChannel(destination));
    if (!isChannel(channel)) {
        throw new Error("Choose --channel stable or development.");
    }
    await updateThenLaunch(destination, positionals as string[], channel);
}

if (import.meta.main) {
    main().catch(error => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}
