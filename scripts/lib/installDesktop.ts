import { createWriteStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

import { desktopFiles, type DesktopPatchOptions } from "../../src/desktop/archive.ts";
import type { architectures, platforms } from "../../src/desktop/download.ts";
import { checkOutput } from "./output.ts";
import { trackBytes } from "./progress.ts";

function isRetryableRenameError(error: unknown): error is NodeJS.ErrnoException {
    return error instanceof Error && "code" in error && (error.code === "EPERM" || error.code === "EBUSY");
}

// Windows can briefly lock files a running Discord holds, so a rename over the live install may fail
// with EPERM/EBUSY; retry a few times with a small backoff. Ported from upstream PR #39.
async function renameWithRetry(source: string, destination: string) {
    const retries = 5;
    const retryDelay = 100;
    for (let attempt = 0; ; attempt++) {
        try {
            await rename(source, destination);
            return;
        } catch (error) {
            if (attempt === retries || !isRetryableRenameError(error)) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, retryDelay * (attempt + 1)));
        }
    }
}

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

// Discord Phoenix keeps its session and caches inside the install directory, so replacing it with a
// fresh build would log the user out. After the new build is live, move over every top-level entry
// from the previous install that the fresh build does not ship (the runtime-created user data). Top
// level only and best-effort: build components keep stable directory names across versions, so a
// whole top-level entry the new build lacks is user data, not a removed build file.
export async function preserveUserData(previous: string, current: string) {
    const entries = await readdir(previous, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
        const target = join(current, entry.name);
        if (existsSync(target)) {
            continue;
        }
        await rename(join(previous, entry.name), target).catch(() => undefined);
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
            await renameWithRetry(destination, backup);
        }
        try {
            await renameWithRetry(staging, destination);
        } catch (error) {
            if (replacing) {
                try {
                    await renameWithRetry(backup, destination);
                } catch (restoreError) {
                    keepBackup = true;
                    throw new Error(`Could not replace or restore ${destination}. Previous output is at ${backup}.`, {
                        cause: new AggregateError([error, restoreError])
                    });
                }
            }
            throw error;
        }
        if (replacing) {
            await preserveUserData(backup, destination);
        }
    } finally {
        if (!keepBackup) {
            await rm(stagingDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
    }
}
