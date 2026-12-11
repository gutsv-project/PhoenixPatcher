import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

import { desktopFiles, type DesktopPatchOptions } from "../../src/desktop/archive.ts";
import type { architectures, platforms } from "../../src/desktop/download.ts";
import { checkOutput } from "./output.ts";
import { trackBytes } from "./progress.ts";

async function extractDesktop(
    tar: Blob,
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    directory: string,
    options: DesktopPatchOptions
) {
    const total = tar.size;
    for await (const { name, file, permissions, start } of desktopFiles(tar, platform, arch, options)) {
        const parts = name.split("/");
        if (process.platform === "win32" && parts.some(part => /[ .]$/.test(part))) {
            throw new Error(`Invalid Windows file path: ${name}`);
        }
        const destination = join(directory, ...parts);
        await mkdir(dirname(destination), { recursive: true });

        const status = `Extracting ${name}`;
        const stream = file.pipeThrough(
            trackBytes(bytesRead => options.onProgress?.({ status, completed: start + bytesRead, total }))
        );
        await pipeline(stream, createWriteStream(destination, { flags: "wx", mode: permissions }));
    }
}

// Patches the build into a staging directory, then atomically swaps it into place.
// A previous install is kept as a backup and restored if the swap fails, so the
// existing (working) app is never lost to a bad update.
export async function writeDesktopDirectory(
    tar: Blob,
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    destination: string,
    force: boolean,
    options: DesktopPatchOptions
) {
    const stagingDirectory = await mkdtemp(join(dirname(destination), ".discord-phoenix-"));
    const staging = join(stagingDirectory, "app");
    const backup = join(stagingDirectory, "previous");
    let keepBackup = false;
    try {
        await extractDesktop(tar, platform, arch, staging, options);
        const replacing = checkOutput(destination, force, "directory");
        if (replacing) {
            await rename(destination, backup);
        }
        try {
            await rename(staging, destination);
        } catch (error) {
            if (replacing) {
                try {
                    await rename(backup, destination);
                } catch (restoreError) {
                    keepBackup = true;
                    throw new Error(`Could not replace or restore ${destination}. Previous output is at ${backup}.`, {
                        cause: new AggregateError([error, restoreError])
                    });
                }
            }
            throw error;
        }
    } finally {
        if (!keepBackup) {
            await rm(stagingDirectory, { recursive: true, force: true });
        }
    }
}
