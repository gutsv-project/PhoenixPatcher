import assert from "node:assert/strict";
import { join } from "node:path";

import { launchCommand, withEntrypointSuffix } from "./launch.ts";

// Regression: the platform suffix is added when missing but NEVER doubled, even when the
// packaging manifest already includes it (Windows "DiscordDevelopment.exe" -> .exe.exe bug).
assert.equal(withEntrypointSuffix("DiscordDevelopment", "win32"), "DiscordDevelopment.exe");
assert.equal(withEntrypointSuffix("DiscordDevelopment.exe", "win32"), "DiscordDevelopment.exe");
assert.equal(withEntrypointSuffix("DiscordDevelopment", "linux"), "DiscordDevelopment");
assert.equal(withEntrypointSuffix("Discord Development", "darwin"), "Discord Development.app");
assert.equal(withEntrypointSuffix("Discord Development.app", "darwin"), "Discord Development.app");

// The macOS manifest names the executable inside the bundle; the entry point is the bundle itself.
assert.equal(withEntrypointSuffix("Discord.app/Contents/MacOS/Discord", "darwin"), "Discord.app");

// On this host, the launcher runs the installed entrypoint and forwards args.
const { command, args } = launchCommand("/opt/DiscordPhoenix", ["discord://invite/x"]);
if (process.platform === "darwin") {
    assert.equal(command, "open", "macOS launches via open");
    assert.deepEqual(args, ["-a", "/opt/DiscordPhoenix/Discord Development.app", "--args", "discord://invite/x"]);
} else {
    const expected = join(
        "/opt/DiscordPhoenix",
        process.platform === "win32" ? "DiscordDevelopment.exe" : "DiscordDevelopment"
    );
    assert.equal(command, expected, "runs the installed entrypoint");
    assert.deepEqual(args, ["discord://invite/x"], "forwards launch args to Discord");
}

console.log("launch self-test passed.");
