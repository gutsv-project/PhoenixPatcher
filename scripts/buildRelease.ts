import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { signAdHoc } from "../src/native/codesign.ts";
import type { Bytes } from "../src/shared/binary.ts";
import { compressFile, type Entry, pack } from "../src/shared/zip.ts";

const run = promisify(execFile);

const repoRoot = resolve(fileURLToPath(import.meta.url), "..", "..");
const outDir = join(repoRoot, "dist-release");

export const oses = ["linux", "macos", "windows"] as const;
export const forms = ["portable", "setup"] as const;
export type Os = (typeof oses)[number];
export type Form = (typeof forms)[number];

export function packageName(os: Os, form: Form) {
    return `discord-phoenix-v2-${form}-${os}`;
}

// Standalone (Node-free) binaries, one per OS/arch, built by compiling cli.ts with Bun.
export const standaloneTargets = [
    { os: "linux", arch: "x64", bun: "bun-linux-x64", exe: "discord-phoenix" },
    { os: "linux", arch: "arm64", bun: "bun-linux-arm64", exe: "discord-phoenix" },
    { os: "windows", arch: "x64", bun: "bun-windows-x64", exe: "discord-phoenix.exe" },
    { os: "macos", arch: "x64", bun: "bun-darwin-x64", exe: "discord-phoenix" },
    { os: "macos", arch: "arm64", bun: "bun-darwin-arm64", exe: "discord-phoenix" }
] as const;

export function standaloneName(os: string, arch: string) {
    return `discord-phoenix-standalone-${os}-${arch}`;
}

const standaloneReadme = `Discord Phoenix — standalone (no Node.js required)

Run the "discord-phoenix" binary to download the official Phoenix build from
Discord, patch out the account gate locally (Experiments on by default) and start
it. It re-patches automatically on the next launch after Discord ships an update.

  discord-phoenix            update, then launch (default)
  discord-phoenix install    add an app-menu / Start-Menu entry
  discord-phoenix uninstall  remove that entry
  discord-phoenix --help     all options

No Discord files are bundled; nothing is downloaded until you run it.
`;

const macReadme = `${standaloneReadme}
Opening it the first time: macOS blocks downloaded scripts that are not notarized by
Apple. Double-click the .command file once, close the warning, then go to System
Settings > Privacy & Security and choose "Open Anyway". On macOS 14 and older you
can right-click the file and choose Open instead.

The patched Discord is re-signed locally because patching breaks Discord's own
signature. macOS therefore treats it as a different app: it asks for microphone,
camera and screen recording access again, also after an update.
`;

const readmeText = `Discord Phoenix — patched, auto-updating

Requires Node.js 24 or newer: https://nodejs.org/en/download
No Discord files are bundled. On first run this downloads the official Phoenix
build from Discord, patches out the account gate (Experiments enabled by
default), and starts it. Later runs update and re-patch automatically when
Discord ships a new build.
`;

// The per-OS, per-form entry scripts. Pure, so the layout can be asserted in tests.
export function extraFiles(os: Os, form: Form): { path: string; contents: string; mode: number }[] {
    // Windows and macOS packages carry the self-contained binary, so they use the Node-free readme.
    const files: { path: string; contents: string; mode: number }[] = [
        {
            path: "README.txt",
            contents: { windows: standaloneReadme, macos: macReadme, linux: readmeText }[os],
            mode: 0o100644
        }
    ];
    const exec = 0o100755;

    if (os === "windows") {
        // Windows ships the self-contained discord-phoenix.exe (no Node needed); the .bat wrappers call it.
        if (form === "portable") {
            files.push({
                path: "Discord Phoenix.bat",
                contents: `@echo off\r\n"%~dp0discord-phoenix.exe" --output "%~dp0DiscordPhoenix" %*\r\n`,
                mode: exec
            });
        } else {
            files.push({
                path: "install.bat",
                contents: `@echo off\r\necho Discord Phoenix indiriliyor ve kuruluyor...\r\n"%~dp0discord-phoenix.exe" update || (pause & exit /b 1)\r\n"%~dp0discord-phoenix.exe" install || (pause & exit /b 1)\r\necho Kuruldu. Masaustunden veya Baslat Menusunden "Discord Phoenix" ile acabilirsin.\r\npause\r\n`,
                mode: exec
            });
            files.push({
                path: "uninstall.bat",
                contents: `@echo off\r\n"%~dp0discord-phoenix.exe" uninstall\r\npause\r\n`,
                mode: exec
            });
        }
        return files;
    }

    if (os === "macos") {
        // .command files are double-clickable in Finder. They pick the bundled binary for this Mac's chip and
        // clear its download quarantine: the user already approved the package by opening this script.
        const header = `#!/bin/sh
dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
arch=x64
[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] && arch=arm64
bin="$dir/discord-phoenix-$arch"
xattr -d com.apple.quarantine "$bin" 2>/dev/null
`;
        if (form === "portable") {
            files.push({
                path: "Discord Phoenix.command",
                contents: `${header}exec "$bin" --output "$dir/DiscordPhoenix" "$@"\n`,
                mode: exec
            });
        } else {
            // --force: an install left by an older package has a broken signature but looks up to date.
            files.push({
                path: "install.command",
                contents: `${header}echo "Discord Phoenix indiriliyor ve kuruluyor..."\n"$bin" update --force || exit 1\n"$bin" install || exit 1\necho "Kuruldu. Launchpad'den veya ~/Applications klasöründen 'Discord Phoenix' ile açabilirsin."\n`,
                mode: exec
            });
            files.push({ path: "uninstall.command", contents: `${header}"$bin" uninstall\n`, mode: exec });
        }
        return files;
    }

    const header = `#!/bin/sh\ndir=$(CDPATH= cd "$(dirname "$0")" && pwd)\ncommand -v node >/dev/null 2>&1 || { echo "Node.js 24+ gerekli: https://nodejs.org"; exit 1; }\n`;
    if (form === "portable") {
        files.push({
            path: "Discord Phoenix.sh",
            contents: `${header}exec node "$dir/scripts/launch.ts" --output "$dir/DiscordPhoenix" "$@"\n`,
            mode: exec
        });
    } else {
        files.push({
            path: "install.sh",
            contents: `${header}node "$dir/scripts/install-launcher.ts" || exit 1\necho "Kuruldu. Uygulama menüsünden 'Discord Phoenix' ile açabilirsin."\n`,
            mode: exec
        });
        files.push({
            path: "uninstall.sh",
            contents: `${header}node "$dir/scripts/install-launcher.ts" --uninstall\n`,
            mode: exec
        });
    }
    return files;
}

// Tooling shared by every package: the desktop patch path and its sources. No
// node_modules and no Discord binaries — just the scripts that patch locally.
async function commonFiles() {
    const roots = ["src/desktop", "src/native", "src/shared"];
    const skip = /\.test\.ts$|(^|\/)(buildRelease|patchAndroid)\.ts$/;
    const out: { zipPath: string; absPath: string }[] = [
        { zipPath: "package.json", absPath: join(repoRoot, "package.json") }
    ];

    for (const entry of await readdir(join(repoRoot, "scripts"), { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const abs = join(entry.parentPath, entry.name);
        const zipPath = relative(repoRoot, abs).split(sep).join("/");
        if (!skip.test(zipPath)) {
            out.push({ zipPath, absPath: abs });
        }
    }
    for (const root of roots) {
        for (const entry of await readdir(join(repoRoot, root), { recursive: true, withFileTypes: true })) {
            if (!entry.isFile()) continue;
            const abs = join(entry.parentPath, entry.name);
            const zipPath = relative(repoRoot, abs).split(sep).join("/");
            if (!skip.test(zipPath)) {
                out.push({ zipPath, absPath: abs });
            }
        }
    }
    return out;
}

function toStream(data: Uint8Array): ReadableStream<Bytes> {
    // Copy into a fresh ArrayBuffer-backed view so the chunk type matches Bytes.
    const bytes = new Uint8Array(data.length);
    bytes.set(data);
    let sent = false;
    return new ReadableStream<Bytes>({
        pull(controller) {
            if (sent) {
                controller.close();
            } else {
                controller.enqueue(bytes);
                sent = true;
            }
        }
    });
}

async function buildPackage(
    os: Os,
    form: Form,
    common: { zipPath: string; absPath: string }[],
    exes: Map<string, string>
) {
    const name = packageName(os, form);
    const entries: Entry[] = [];
    // Self-contained packages ship the compiled binary, not the Node scripts.
    if (os === "windows") {
        const exeBytes = await readFile(exes.get("windows-x64")!);
        entries.push(await compressFile(`${name}/discord-phoenix.exe`, toStream(exeBytes), 0o100755));
    } else if (os === "macos") {
        for (const arch of ["arm64", "x64"]) {
            const exeBytes = await readFile(exes.get(`macos-${arch}`)!);
            entries.push(await compressFile(`${name}/discord-phoenix-${arch}`, toStream(exeBytes), 0o100755));
        }
    } else {
        for (const file of common) {
            const bytes = await readFile(file.absPath);
            entries.push(await compressFile(`${name}/${file.zipPath}`, toStream(bytes), 0o100644));
        }
    }
    for (const file of extraFiles(os, form)) {
        entries.push(await compressFile(`${name}/${file.path}`, toStream(Buffer.from(file.contents)), file.mode));
    }
    const { files, directory, end } = pack(entries);
    const blob = new Blob([files, directory, end]);
    const zipPath = join(outDir, `${name}.zip`);
    await writeFile(zipPath, Buffer.from(await blob.arrayBuffer()));
    return zipPath;
}

// Compiles cli.ts into a standalone binary per target with Bun and zips each.
// Skipped (with a warning) when Bun or zip is unavailable, so Node-only machines
// can still build the Node-based packages above.
async function buildStandalone() {
    // Returns the compiled binaries by `${os}-${arch}` so the Windows and macOS packages can embed theirs,
    // plus the staged directories to clean up afterwards. Empty when Bun is missing (Node-only machines still
    // build the Linux packages; the others are skipped since they need the binary).
    const exes = new Map<string, string>();
    const stages: string[] = [];
    let built = 0;
    try {
        await run("bun", ["--version"]);
    } catch {
        console.warn("Skipping standalone packages: Bun is not installed (https://bun.sh).");
        return { exes, stages, built };
    }
    const cli = join(repoRoot, "scripts", "cli.ts");
    for (const target of standaloneTargets) {
        const name = standaloneName(target.os, target.arch);
        const stage = join(outDir, name);
        stages.push(stage);
        await mkdir(stage, { recursive: true });
        const exe = join(stage, target.exe);
        await run("bun", ["build", "--compile", `--target=${target.bun}`, cli, "--outfile", exe], {
            maxBuffer: 64 * 1024 * 1024
        });
        if (target.bun === "bun-darwin-x64") {
            // Bun embeds the script but keeps its own, now stale, x64 signature (it re-signs only arm64).
            const bytes = new Uint8Array(await readFile(exe));
            await signAdHoc(bytes);
            await writeFile(exe, bytes);
        }
        // No standalone .zip is shipped; the compiled binary is only embedded in the
        // Windows and macOS portable/setup packages below.
        exes.set(`${target.os}-${target.arch}`, exe);
    }
    return { exes, stages, built };
}

async function main() {
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    const common = await commonFiles();
    // Build the standalone binaries first: the Windows and macOS packages embed theirs.
    const { exes, stages, built } = await buildStandalone();
    let count = built;
    for (const os of oses) {
        if (os !== "linux" && !exes.size) {
            console.warn(`Skipping ${os} packages: they bundle the standalone binary, which needs Bun.`);
            continue;
        }
        for (const form of forms) {
            const path = await buildPackage(os, form, common, exes);
            console.log(`Built ${relative(repoRoot, path)}`);
            count++;
        }
    }
    for (const stage of stages) {
        await rm(stage, { recursive: true, force: true });
    }
    console.log(`\n${count} packages in ${relative(repoRoot, outDir)}/`);
}

if (import.meta.main) {
    main().catch(error => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}
