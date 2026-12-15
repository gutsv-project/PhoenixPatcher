import type { APIRoute } from "astro";

import { defaultChannel, downloadDesktop, isArchitecture, isChannel, isPlatform } from "../../../desktop/download.ts";

export const prerender = false;

export const GET: APIRoute = async ({ url, request }) => {
    const platform = url.searchParams.get("platform") ?? "";
    const arch = url.searchParams.get("arch") ?? "";
    const channelParam = url.searchParams.get("channel") ?? "";
    const channel = isChannel(channelParam) ? channelParam : defaultChannel;
    if (!isPlatform(platform) || !isArchitecture(arch)) {
        return new Response("Unsupported desktop platform or architecture.", { status: 400 });
    }
    try {
        const { body, filename } = await downloadDesktop(platform, arch, channel, request.signal);
        const headers = {
            "Cache-Control": "no-store",
            "Content-Type": "application/x-tar",
            "X-Zip-Filename": filename
        };
        if (import.meta.env.DEV) {
            // Miniflare's dev proxy decodes Brotli responses but leaves the compressed Content-Length.
            const tar = body.pipeThrough(new DecompressionStream("brotli" as CompressionFormat));
            return new Response(tar, { headers });
        }
        return new Response(body, {
            encodeBody: "manual",
            headers: { ...headers, "Content-Encoding": "br" }
        });
    } catch (error) {
        return new Response(error instanceof Error ? error.message : "Desktop download failed.", { status: 502 });
    }
};
