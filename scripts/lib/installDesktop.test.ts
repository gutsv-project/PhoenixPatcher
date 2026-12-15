import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { preserveUserData } from "./installDesktop.ts";

// preserveUserData carries runtime user data (session, caches) from the previous install into the
// fresh build, without clobbering files the new build ships.
const root = await mkdtemp(join(tmpdir(), "phoenix-preserve-"));
try {
    const previous = join(root, "previous");
    const current = join(root, "current");

    // Previous install: a build file (also shipped by the new build) + runtime user data.
    await mkdir(join(previous, "Local Storage"), { recursive: true });
    await writeFile(join(previous, "Local Storage", "token"), "SESSION");
    await writeFile(join(previous, "Discord.exe"), "old");

    // Fresh build: only the build file.
    await mkdir(current, { recursive: true });
    await writeFile(join(current, "Discord.exe"), "new");

    await preserveUserData(previous, current);

    assert.equal(await readFile(join(current, "Local Storage", "token"), "utf8"), "SESSION", "session preserved");
    assert.equal(await readFile(join(current, "Discord.exe"), "utf8"), "new", "new build file not clobbered");
} finally {
    await rm(root, { recursive: true, force: true });
}

console.log("installDesktop self-test passed.");
