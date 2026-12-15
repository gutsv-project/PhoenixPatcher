import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { isArchitecture, isChannel, isPlatform } from "../src/desktop/download.ts";
import { defaultDestination, hostPlatform, runOnce, savedChannel } from "./autoUpdate.ts";
import { installLauncher } from "./install-launcher.ts";
import { updateThenLaunch } from "./launch.ts";

const HELP = `Discord Phoenix — standalone (no Node.js required)

Usage:
  discord-phoenix [--output DIR] [-- <args for Discord>]    Update, then launch (default)
  discord-phoenix update [--check] [--force] [--output DIR]  Download/patch the install
  discord-phoenix install                                    Add an app entry (menu/shortcut)
  discord-phoenix uninstall                                  Remove the app entry

Downloads the official Phoenix build from Discord and patches out the account gate
locally (Experiments on by default). No Discord files are bundled; updates re-patch
automatically on the next launch. Use --channel stable|development to pick the track
(remembered per install; default stable).`;

const commands = new Set(["update", "install", "uninstall", "launch"]);

async function main() {
    const argv = process.argv.slice(2);
    const sub = argv[0] && commands.has(argv[0]) ? argv.shift()! : "launch";

    const { values, positionals } = parseArgs({
        args: argv,
        options: {
            output: { type: "string" },
            channel: { type: "string" },
            check: { type: "boolean", default: false },
            force: { type: "boolean", short: "f", default: false },
            help: { type: "boolean", short: "h" }
        },
        allowPositionals: true,
        strict: false
    });
    if (values.help) {
        console.log(HELP);
        return;
    }

    const destination = resolve(
        typeof values.output === "string" && values.output ? values.output : defaultDestination()
    );

    if (sub === "install" || sub === "uninstall") {
        // The app entry runs this standalone binary (default subcommand = launch).
        await installLauncher([process.execPath], sub === "uninstall", destination);
        return;
    }

    const channel =
        (typeof values.channel === "string" ? values.channel : undefined) ?? (await savedChannel(destination));
    if (!isChannel(channel)) {
        throw new Error("Choose --channel stable or development.");
    }

    if (sub === "update") {
        const platform = hostPlatform();
        const arch = process.arch;
        if (!isPlatform(platform) || !isArchitecture(arch)) {
            throw new Error("Unsupported platform or architecture.");
        }
        const controller = new AbortController();
        process.on("SIGINT", () => controller.abort());
        await runOnce(
            platform,
            arch,
            destination,
            true,
            Boolean(values.force),
            Boolean(values.check),
            channel,
            controller.signal
        );
        return;
    }

    await updateThenLaunch(destination, positionals as string[], channel);
}

if (import.meta.main) {
    main().catch(error => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}
