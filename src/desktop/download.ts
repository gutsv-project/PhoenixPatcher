export const platforms = { linux: "Linux", osx: "macOS", win: "Windows" };
export const architectures = { x64: "x64", arm64: "ARM64" };
// Discord serves Phoenix on both a stable and a development track; the user picks which to follow.
export const channels = { stable: "Stable", development: "Development" };
export const defaultChannel: keyof typeof channels = "stable";

export function isPlatform(value: string): value is keyof typeof platforms {
    return Object.hasOwn(platforms, value);
}

export function isArchitecture(value: string): value is keyof typeof architectures {
    return Object.hasOwn(architectures, value);
}

export function isChannel(value: string): value is keyof typeof channels {
    return Object.hasOwn(channels, value);
}

export async function getDesktopPackage(
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    channel: keyof typeof channels = defaultChannel,
    signal?: AbortSignal
) {
    const manifest = new URL("https://updates.discord.com/distributions/phoenix/manifests/latest");
    manifest.search = new URLSearchParams({ platform, arch, channel }).toString();
    const response = await fetch(manifest, { signal });
    if (!response.ok) {
        throw new Error(`Discord's desktop manifest returned HTTP ${response.status}.`);
    }

    const { full } = (await response.json()) as {
        full: {
            host_version: number[];
            package_sha256: string;
            package_size: number;
            url: string;
        };
    };
    if (
        !Array.isArray(full?.host_version) ||
        !full.host_version.length ||
        !full.host_version.every(part => Number.isSafeInteger(part) && part >= 0) ||
        !Number.isSafeInteger(full.package_size) ||
        full.package_size <= 0 ||
        !/^[a-f0-9]{64}$/.test(full.package_sha256)
    ) {
        throw new Error("Missing full package in Discord's desktop manifest.");
    }

    const version = full.host_version.join(".");
    const url = new URL(full.url);
    // Only require a Discord-owned HTTPS host: the package is served from regional CDNs whose hostname
    // varies between networks, and the downloaded bytes are verified against package_sha256 regardless.
    if (url.protocol !== "https:" || (url.hostname !== "discordapp.net" && !url.hostname.endsWith(".discordapp.net"))) {
        throw new Error("Unexpected desktop package URL in Discord's manifest.");
    }

    return {
        url,
        sha256: full.package_sha256,
        size: full.package_size,
        filename: `discord-phoenix-${version}-${platform}-${arch}.zip`
    };
}

export async function downloadDesktopPackage(
    { url, sha256, size, filename }: Awaited<ReturnType<typeof getDesktopPackage>>,
    signal?: AbortSignal
) {
    // Follow redirects: some networks and regional CDNs answer the manifest URL with a 3xx to the real
    // host. Integrity does not rely on the transport here — the caller verifies package_sha256 after the
    // full download — so a proxy that drops or rewrites Content-Length must not fail the download either.
    const download = await fetch(url, { signal });
    if (!download.ok || !download.body) {
        throw new Error(`Discord's desktop package returned HTTP ${download.status}.`);
    }
    return {
        body: download.body,
        sha256,
        size,
        filename
    };
}

export async function downloadDesktop(
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    channel: keyof typeof channels = defaultChannel,
    signal?: AbortSignal
) {
    const desktopPackage = await getDesktopPackage(platform, arch, channel, signal);
    return downloadDesktopPackage(desktopPackage, signal);
}
