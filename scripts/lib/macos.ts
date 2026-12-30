import { spawn } from "node:child_process";

// An app opened from Finder has no terminal, so console output is invisible there. Shows `message` as
// a native dialog or notification instead; does nothing elsewhere. The text is passed as an argument,
// never spliced into the script.
export function macMessage(kind: "alert" | "notification", message: string) {
    if (process.platform !== "darwin" || process.stdout.isTTY) {
        return;
    }
    const show =
        kind === "alert"
            ? 'display alert "Discord Phoenix" message (item 1 of argv) as critical'
            : 'display notification (item 1 of argv) with title "Discord Phoenix"';
    spawn("/usr/bin/osascript", ["-e", "on run argv", "-e", show, "-e", "end run", message], {
        detached: true,
        stdio: "ignore"
    })
        .on("error", () => undefined)
        .unref();
}
