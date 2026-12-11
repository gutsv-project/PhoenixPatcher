import assert from "node:assert/strict";
import { join } from "node:path";

import { launchCommand } from "./launch.ts";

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
