import assert from "node:assert/strict";

import { extraFiles, forms, oses, packageName, standaloneName, standaloneTargets } from "./buildRelease.ts";

assert.equal(packageName("linux", "portable"), "discord-phoenix-v2-portable-linux");
assert.equal(packageName("windows", "setup"), "discord-phoenix-v2-setup-windows");

// Standalone: one target per OS/arch; Windows gets a .exe.
assert.equal(standaloneName("macos", "arm64"), "discord-phoenix-standalone-macos-arm64");
assert.ok(
    standaloneTargets.some(t => t.os === "windows" && t.exe.endsWith(".exe")),
    "windows standalone is a .exe"
);
assert.ok(
    standaloneTargets.every(t => t.bun.startsWith("bun-")),
    "every target names a Bun compile target"
);

// Every package ships a README.
for (const os of oses) {
    for (const form of forms) {
        assert.ok(
            extraFiles(os, form).some(f => f.path === "README.txt"),
            `${os}/${form} has a README`
        );
    }
}

// Windows portable: a .bat that runs the bundled .exe into a local folder (no Node).
const winPortable = extraFiles("windows", "portable");
const bat = winPortable.find(f => f.path === "Discord Phoenix.bat");
assert.ok(bat, "windows portable has a .bat");
assert.match(bat.contents, /discord-phoenix\.exe" --output/);
assert.doesNotMatch(bat.contents, /node /, "windows portable does not require Node");

// Windows setup: install.bat downloads/patches then installs the app entry via the .exe.
const winSetup = extraFiles("windows", "setup");
const winInstall = winSetup.find(f => f.path === "install.bat");
assert.ok(winInstall, "windows setup has install.bat");
assert.match(winInstall.contents, /discord-phoenix\.exe" update/);
assert.match(winInstall.contents, /discord-phoenix\.exe" install/);

// macOS: double-clickable .command files that run the bundled binary (no Node).
const macPortable = extraFiles("macos", "portable").find(f => f.path === "Discord Phoenix.command");
assert.ok(macPortable, "macOS portable ships a .command");
assert.match(macPortable.contents, /exec "\$bin" --output "\$dir\/DiscordPhoenix"/);
const macInstall = extraFiles("macos", "setup").find(f => f.path === "install.command");
assert.ok(macInstall, "macOS setup ships install.command");
assert.match(
    macInstall.contents,
    /"\$bin" update --force \|\| exit 1\n"\$bin" install/,
    "installs before adding the app"
);
for (const form of forms) {
    for (const file of extraFiles("macos", form)) {
        assert.doesNotMatch(file.contents, /command -v node|Requires Node/, `${file.path} does not require Node`);
    }
}

// Linux setup: install + uninstall that call install-launcher.ts.
const linuxSetup = extraFiles("linux", "setup");
const install = linuxSetup.find(f => f.path === "install.sh");
assert.ok(install, "linux setup has install.sh");
assert.match(install.contents, /scripts\/install-launcher\.ts/);
assert.equal(install.mode, 0o100755, "install script is executable");
assert.ok(
    linuxSetup.some(f => f.path === "uninstall.sh" && /--uninstall/.test(f.contents)),
    "linux setup has uninstall.sh"
);

// Portable packages never run the installer.
assert.ok(!winPortable.some(f => f.path.startsWith("install")), "portable has no installer script");

console.log("buildRelease self-test passed.");
