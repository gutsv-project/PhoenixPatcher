import assert from "node:assert/strict";

import { launcherPlan } from "./install-launcher.ts";

const env = {
    exec: ["/usr/bin/node", "/repo/scripts/launch.ts"],
    home: "/home/me",
    appData: "C:\\Users\\me\\AppData\\Roaming"
};

// Linux: a .desktop entry whose Exec runs launch.ts.
const linux = launcherPlan("linux", env);
assert.equal(linux.files[0].path, "/home/me/.local/share/applications/discord-phoenix.desktop");
assert.match(linux.files[0].contents, /Exec="\/usr\/bin\/node" "\/repo\/scripts\/launch\.ts" %U/);
assert.match(linux.files[0].contents, /x-scheme-handler\/discord/);
assert.deepEqual(linux.remove, ["/home/me/.local/share/applications/discord-phoenix.desktop"]);

// macOS from a checkout: an app bundle with a stub that runs launch.ts.
const mac = launcherPlan("darwin", env);
const stub = mac.files.find(f => f.path.endsWith("/MacOS/launch"));
assert.ok(stub, "has a MacOS/launch stub");
assert.equal(stub.mode, 0o755, "stub is executable");
assert.match(stub.contents, /exec "\/usr\/bin\/node" "\/repo\/scripts\/launch\.ts"/);
assert.deepEqual(mac.copies, [], "nothing to copy without a binary or an icon");
assert.deepEqual(mac.remove, ["/home/me/Applications/Discord Phoenix.app"]);

// macOS standalone: the binary and Discord's icon are copied in, so the download can be deleted.
const macApp = launcherPlan("darwin", {
    exec: ["/dl/discord-phoenix-arm64"],
    home: "/home/me",
    icon: "/apps/Discord.app/Contents/Resources/Discord.icns"
});
const contents = "/home/me/Applications/Discord Phoenix.app/Contents";
assert.deepEqual(macApp.copies, [
    { from: "/dl/discord-phoenix-arm64", path: `${contents}/MacOS/launch`, mode: 0o755 },
    { from: "/apps/Discord.app/Contents/Resources/Discord.icns", path: `${contents}/Resources/AppIcon.icns` }
]);
assert.equal(macApp.files.length, 1, "no stub next to the binary");
assert.match(macApp.files[0].contents, /CFBundleIconFile<\/key>\s*<string>AppIcon</);
assert.doesNotMatch(macApp.files[0].contents, /CFBundleURLSchemes/, "leaves discord:// to Discord itself");

// Windows: PowerShell commands that create a Start Menu AND a Desktop .lnk pointing at launch.ts.
const win = launcherPlan("win32", env);
assert.equal(win.files.length, 0, "no plain files on Windows");
assert.equal(win.commands.length, 2, "one shortcut in the Start Menu, one on the Desktop");
const [startMenu, desktop] = win.commands;
assert.equal(startMenu.cmd, "powershell");
assert.match(startMenu.args.at(-1)!, /Start Menu\\\\Programs\\\\Discord Phoenix\.lnk/);
assert.match(startMenu.args.at(-1)!, /TargetPath = "\/usr\/bin\/node"/);
assert.match(desktop.args.at(-1)!, /Desktop\\\\Discord Phoenix\.lnk/);
assert.equal(win.remove.length, 2, "removes both shortcuts");

// A redirected Desktop (e.g. OneDrive) is honored instead of %USERPROFILE%\Desktop.
const redirected = launcherPlan("win32", { ...env, desktop: "C:\\Users\\me\\OneDrive\\Desktop" });
assert.match(redirected.commands[1].args.at(-1)!, /OneDrive\\\\Desktop\\\\Discord Phoenix\.lnk/);

// With an icon (the installed Phoenix .exe), both shortcuts set IconLocation.
const withIcon = launcherPlan("win32", { ...env, icon: "C:\\\\DP\\\\Discord.exe" });
assert.ok(
    withIcon.commands.every(c => /IconLocation = ".*Discord\.exe,0"/.test(c.args.at(-1)!)),
    "both shortcuts carry the app icon"
);
assert.ok(
    !win.commands.some(c => /IconLocation/.test(c.args.at(-1)!)),
    "no IconLocation when the app is not installed yet"
);

assert.throws(() => launcherPlan("freebsd" as NodeJS.Platform, env), /Unsupported platform/);

console.log("install-launcher self-test passed.");
