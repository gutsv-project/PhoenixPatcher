import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultChannel, isChannel } from "../src/desktop/download.ts";
import { needsUpdate, readState, resolveChannel, writeState } from "./autoUpdate.ts";

// Channel validation + default.
assert.ok(isChannel("stable") && isChannel("development"), "known channels are valid");
assert.ok(!isChannel("nightly") && !isChannel(""), "unknown channels are rejected");
assert.ok(isChannel(defaultChannel), "the default is a valid channel");

// resolveChannel: an explicit --channel wins and is validated; a fresh, non-interactive install
// (no saved record, no TTY under the test runner) falls back to the default instead of hanging.
assert.equal(await resolveChannel("/x", "development"), "development", "explicit --channel wins");
await assert.rejects(() => resolveChannel("/x", "nightly"), /stable or development/, "bad --channel rejected");
assert.equal(
    await resolveChannel(`/no/such/install/${Date.now()}`, undefined),
    defaultChannel,
    "fresh non-interactive install uses the default"
);

// needsUpdate: install when forced, when missing, or when the hash changed.
assert.equal(needsUpdate({ latestSha: "a", destinationExists: true, force: true }), true, "force always updates");
assert.equal(needsUpdate({ latestSha: "a", destinationExists: false, force: false }), true, "missing dir installs");
assert.equal(
    needsUpdate({ installedSha: "a", latestSha: "b", destinationExists: true, force: false }),
    true,
    "changed hash updates"
);
assert.equal(
    needsUpdate({ installedSha: "a", latestSha: "a", destinationExists: true, force: false }),
    false,
    "same hash is up to date"
);
assert.equal(
    needsUpdate({ latestSha: "a", destinationExists: true, force: false }),
    true,
    "no record but dir exists still updates"
);

// State: missing file reads as empty; a write round-trips; corrupt file is ignored.
const dir = await mkdtemp(join(tmpdir(), "phoenix-state-"));
try {
    const path = join(dir, "state.json");
    assert.deepEqual(await readState(path), { version: 1, installs: {} }, "missing file is empty");

    const install = {
        sha256: "deadbeef",
        version: "1.2.3",
        platform: "linux" as const,
        arch: "x64" as const,
        channel: "stable" as const,
        experiments: true,
        updatedAt: new Date().toISOString()
    };
    await writeState({ version: 1, installs: { "/opt/phoenix": install } }, path);
    const back = await readState(path);
    assert.deepEqual(back.installs["/opt/phoenix"], install, "write round-trips");

    const { writeFile } = await import("node:fs/promises");
    await writeFile(path, "not json");
    assert.deepEqual(await readState(path), { version: 1, installs: {} }, "corrupt file is empty");
} finally {
    await rm(dir, { recursive: true, force: true });
}

console.log("autoUpdate self-test passed.");
