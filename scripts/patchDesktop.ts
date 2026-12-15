import { createHash } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { createBrotliDecompress } from "node:zlib";

import { type DesktopPatchOptions, desktopZip } from "../src/desktop/archive.ts";
import {
    defaultChannel,
    downloadDesktopPackage,
    getDesktopPackage,
    isArchitecture,
    isChannel,
    isPlatform
} from "../src/desktop/download.ts";
import { writeArchive } from "./lib/archiveOutput.ts";
import { writeDesktopDirectory } from "./lib/installDesktop.ts";
import { checkOutput } from "./lib/output.ts";
import { createProgressDisplay, trackBytes } from "./lib/progress.ts";

const progress = createProgressDisplay();

function parseSha256(value: string) {
    if (/^[a-f0-9]{64}$/i.test(value)) {
        return value.toLowerCase();
    }
    const sri = /^sha256-([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (sri) {
        const digest = Buffer.from(sri[1], "base64");
        if (digest.length === 32) {
            return digest.toString("hex");
        }
    }
    throw new Error("--sha256 must be a 64-character hex digest or a sha256-<base64> SRI hash.");
}

async function openLocalArchive(input: string, sha256?: string) {
    const path = resolve(input);
    const info = await stat(path).catch(() => undefined);
    if (!info?.isFile()) {
        throw new Error(`Input archive not found: ${input}`);
    }
    const archive = await openAsBlob(path);
    return {
        body: archive.stream(),
        sha256,
        size: archive.size
    };
}

async function main() {
    const { values } = parseArgs({
        options: {
            platform: { type: "string" },
            architecture: { type: "string", default: process.arch },
            channel: { type: "string" },
            input: { type: "string" },
            sha256: { type: "string" },
            output: { type: "string" },
            force: { type: "boolean", short: "f", default: false },
            "no-experiments": { type: "boolean" },
            help: { type: "boolean", short: "h" }
        }
    });
    if (values.help) {
        console.log(
            `
Usage: pnpm patch-desktop [--input FILE.distro] [--sha256 HASH] [--platform linux|osx|win] [--architecture x64|arm64] [--channel stable|development] [--output PATH] [--force|-f] [--no-experiments]

Without --input, downloads the latest Phoenix build for this computer's platform and architecture.
With --input, patches an already downloaded full.distro archive instead, which also works offline.
--channel picks the stable or development Phoenix track when downloading (default: stable).
--sha256 accepts a hex digest or an SRI hash (sha256-…) and verifies the input archive.
--no-experiments skips the optional patch that enables Experiments in Settings.
Saves the patched app to a directory. Use --output FILE.zip to write a ZIP.
--force, -f replaces the existing output ZIP or the entire output directory.`.trim()
        );
        return;
    }
    const hostPlatforms: Record<string, string> = { darwin: "osx", win32: "win", linux: "linux" };
    const platform = values.platform ?? hostPlatforms[process.platform];
    const arch = values.architecture;
    if (!isPlatform(platform) || !isArchitecture(arch)) {
        throw new Error("Choose --platform linux|osx|win and --architecture x64|arm64.");
    }
    const channel = values.channel ?? defaultChannel;
    if (!isChannel(channel)) {
        throw new Error("Choose --channel stable or development.");
    }

    if (values.input === "") {
        throw new Error("--input cannot be empty");
    }
    if (values.output === "") {
        throw new Error("--output cannot be empty");
    }
    if (values.sha256 === "") {
        throw new Error("--sha256 cannot be empty");
    }
    if (values.sha256 && !values.input) {
        throw new Error("--sha256 cannot be used without --input");
    }

    const expectedSha256 = values.sha256 ? parseSha256(values.sha256) : undefined;
    const input = values.input;
    let output = values.output;
    let desktopPackage;
    if (output === undefined) {
        if (input) {
            output = `discord-phoenix-${platform}-${arch}`;
        } else {
            progress.message(`Looking up the latest Phoenix desktop build for ${platform} ${arch}…`);
            desktopPackage = await getDesktopPackage(platform, arch, channel);
            output = basename(desktopPackage.filename, ".zip");
        }
    }
    const destination = resolve(output);
    const zip = output.toLowerCase().endsWith(".zip");
    checkOutput(destination, values.force, zip ? "file" : "directory");

    progress.message(
        input
            ? `Patching the existing build for ${platform} ${arch}…`
            : `Downloading the Phoenix desktop build for ${platform} ${arch}…`
    );
    const { body, sha256, size } = input
        ? await openLocalArchive(input, expectedSha256)
        : await downloadDesktopPackage(desktopPackage ?? (await getDesktopPackage(platform, arch, channel)));

    const directory = await mkdtemp(join(tmpdir(), "discord-phoenix-"));
    try {
        const tarPath = join(directory, "full.tar");
        const hash = createHash("sha256");
        const downloadStatus = input ? "Reading and unpacking the build" : "Downloading and unpacking the build";
        progress.message(downloadStatus);
        const checked = body.pipeThrough(
            trackBytes(
                completed => progress.update({ status: downloadStatus, completed, total: size }),
                chunk => hash.update(chunk)
            )
        );
        await pipeline(checked, createBrotliDecompress(), createWriteStream(tarPath));
        const digest = hash.digest("hex");
        if (sha256) {
            progress.message("Verifying the SHA-256…");
            if (digest !== sha256) {
                throw new Error(
                    input
                        ? "The input archive does not match the expected SHA-256 digest."
                        : "The downloaded package does not match Discord's SHA-256 digest."
                );
            }
        }

        const tar = await openAsBlob(tarPath);
        const options: DesktopPatchOptions = {
            experiments: !values["no-experiments"],
            onProgress: progress.update,
            onWarning(message) {
                progress.clear();
                console.warn(message);
            }
        };
        if (zip) {
            progress.message("Patching and compressing the app…");
            const archive = await desktopZip(tar, platform, arch, options);
            const writeStatus = "Writing the ZIP";
            progress.message(writeStatus);
            await writeArchive(archive, destination, values.force, writeStatus, progress.update);
        } else {
            progress.message("Patching and extracting the app…");
            await writeDesktopDirectory(tar, platform, arch, destination, values.force, options);
        }
        progress.update({ status: "Desktop patch complete", completed: 1, total: 1 });
        progress.finish();
        if (platform === "osx") {
            console.warn("Patching invalidates Discord's code signature. macOS may refuse to run the modified app.");
        }
        console.log(output);
    } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}

main().catch(error => {
    progress.clear();
    console.error(error.message);
    process.exitCode = 1;
});
