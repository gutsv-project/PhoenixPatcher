import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { signAdHoc } from "./codesign.ts";

// A tiny Mach-O: header, LC_CODE_SIGNATURE, two and a half pages of content, then a signature that holds a
// team-signed, hardened code directory followed by an entitlements blob. The directory covers only the first
// page, like an executable that grew after it was signed.
const pageSize = 4096;
const codeLimit = pageSize * 2 + 100;
const specialSlots = 7;
const hashes = 96 + specialSlots * 32;
const directorySize = hashes + 32;
const signatureSize = 1024;

const file = Buffer.alloc(codeLimit + signatureSize, 0x5a);
file.fill(0, 0, 48);
[0xfeedfacf, 0x0100000c, 0, 2, 1, 16, 0, 0, 0x1d, 16, codeLimit, signatureSize].forEach((value, index) =>
    file.writeUInt32LE(value, index * 4)
);
const original = file.subarray(codeLimit);
[0xfade0cc0, 28 + directorySize + 16, 2, 0, 28, 5, 28 + directorySize].forEach((value, index) =>
    original.writeUInt32BE(value, index * 4)
);
const source = original.subarray(28, 28 + directorySize);
source.fill(0, 0, 96);
[0xfade0c02, directorySize, 0x20500, 0x10000, hashes, 92, specialSlots, 1, pageSize].forEach((value, index) =>
    source.writeUInt32BE(value, index * 4)
);
source.set([32, 2, 0, 12], 36);
source.writeUInt32BE(92, 48); // team
source.writeUInt32BE(0x0d0000, 88); // hardened runtime version
source.fill(0xaa, 96); // every hash is stale
[0xfade7171, 16].forEach((value, index) => original.writeUInt32BE(value, 28 + directorySize + index * 4));

const signed = new Uint8Array(file);
await signAdHoc(signed);

assert.deepEqual(signed.subarray(0, codeLimit), new Uint8Array(file.subarray(0, codeLimit)), "code is untouched");
const signature = Buffer.from(signed.subarray(codeLimit));
assert.equal(signature.readUInt32BE(8), 1, "only the code directory remains");
const directory = signature.subarray(signature.readUInt32BE(16));
assert.equal(directory.readUInt32BE(12), 0x2, "ad-hoc, without the hardened runtime");
assert.equal(directory.readUInt32BE(28), 3, "every page has a slot");
assert.equal(directory.readUInt32BE(32), codeLimit, "covers everything up to the signature");
assert.equal(directory.readUInt32BE(48), 0, "no team");
assert.equal(directory.readUInt32BE(88), 0, "no runtime version");
for (let slot = 1; slot <= specialSlots; slot++) {
    const kept = slot === 1 || slot === 3;
    const hash = directory.subarray(hashes - slot * 32, hashes - (slot - 1) * 32);
    assert.ok(
        hash.every(byte => byte === (kept ? 0xaa : 0)),
        `special slot ${slot}`
    );
}
for (let slot = 0; slot < 3; slot++) {
    const page = signed.subarray(slot * pageSize, Math.min((slot + 1) * pageSize, codeLimit));
    assert.deepEqual(
        directory.subarray(hashes + slot * 32, hashes + (slot + 1) * 32),
        createHash("sha256").update(page).digest(),
        `page ${slot}`
    );
}

await assert.rejects(signAdHoc(new Uint8Array(64)), /Mach-O/);

console.log("codesign self-test passed.");
