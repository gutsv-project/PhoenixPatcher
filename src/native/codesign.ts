import { type Bytes, view } from "../shared/binary.ts";

const embeddedSignature = 0xfade0cc0;
const codeDirectory = 0xfade0c02;

// Special slots that stay valid: Info.plist (1) and the bundle's CodeResources (3). The others hash the
// signer's requirements and entitlements, which an ad-hoc signature must not claim: macOS kills an ad-hoc
// app that carries Discord's team-restricted entitlements.
const keptSpecialSlots = new Set([1, 3]);

function findSignature(bytes: Bytes) {
    const data = view(bytes);
    if (data.byteLength < 32 || data.getUint32(0, true) !== 0xfeedfacf) {
        throw new Error("Expected a 64-bit Mach-O executable.");
    }
    let command = 32;
    for (let index = data.getUint32(16, true); index > 0; index--) {
        const size = data.getUint32(command + 4, true);
        if (size < 8 || command + size > bytes.length) {
            throw new Error("Invalid Mach-O load command.");
        }
        if (data.getUint32(command, true) === 0x1d) {
            const offset = data.getUint32(command + 8, true);
            return {
                codeLimit: offset,
                signature: bytes.subarray(offset, offset + data.getUint32(command + 12, true))
            };
        }
        command += size;
    }
    throw new Error("The Mach-O executable has no code signature to replace.");
}

// Replaces the signature of a patched Mach-O with an ad-hoc one, in place. macOS kills an executable
// whose pages no longer match its signature, so a patched build cannot start without this. Reusing the
// original code directory keeps the file layout, and needs neither a Mac nor Apple's codesign.
export async function signAdHoc(bytes: Bytes) {
    const { codeLimit, signature } = findSignature(bytes);
    const blobs = view(signature);
    if (blobs.getUint32(0) !== embeddedSignature) {
        throw new Error("Unsupported Mach-O code signature.");
    }
    let original: Bytes | undefined;
    for (let index = 0; index < blobs.getUint32(8); index++) {
        const offset = blobs.getUint32(12 + index * 8 + 4);
        // Hash type 2 is SHA-256; older builds may carry a SHA-1 directory next to it.
        if (blobs.getUint32(offset) === codeDirectory && signature[offset + 37] === 2) {
            original = signature.slice(offset, offset + blobs.getUint32(offset + 4));
            break;
        }
    }
    if (!original) {
        throw new Error("The Mach-O code signature has no SHA-256 code directory.");
    }

    const version = view(original).getUint32(8);
    const hashes = view(original).getUint32(16);
    const specialSlots = view(original).getUint32(24);
    const pageSize = 2 ** original[39];
    // Everything up to the signature must be covered. Bun grows an executable without extending its
    // signature, so size the hash list by the file rather than by the original directory.
    const codeSlots = Math.ceil(codeLimit / pageSize);
    const directory: Bytes = new Uint8Array(hashes + codeSlots * 32);
    if (
        original[36] !== 32 ||
        hashes + view(original).getUint32(28) * 32 !== original.length ||
        20 + directory.length > signature.length
    ) {
        throw new Error("Unsupported Mach-O code directory.");
    }

    directory.set(original.subarray(0, hashes));
    const header = view(directory);
    header.setUint32(4, directory.length);
    header.setUint32(12, 0x2); // CS_ADHOC, without the hardened runtime
    header.setUint32(28, codeSlots);
    header.setUint32(32, codeLimit);
    if (version >= 0x20200) {
        header.setUint32(48, 0); // no team
    }
    if (version >= 0x20500) {
        header.setUint32(88, 0); // no hardened runtime version
    }
    for (let slot = 1; slot <= specialSlots; slot++) {
        if (!keptSpecialSlots.has(slot)) {
            directory.fill(0, hashes - slot * 32, hashes - (slot - 1) * 32);
        }
    }
    for (let slot = 0; slot < codeSlots; slot++) {
        const page = bytes.subarray(slot * pageSize, Math.min((slot + 1) * pageSize, codeLimit));
        directory.set(new Uint8Array(await crypto.subtle.digest("SHA-256", page)), hashes + slot * 32);
    }

    // A super blob whose only entry is the code directory, like the linker's own ad-hoc signatures.
    signature.fill(0);
    [embeddedSignature, 20 + directory.length, 1, 0, 20].forEach((value, index) => blobs.setUint32(index * 4, value));
    signature.set(directory, 20);
}
