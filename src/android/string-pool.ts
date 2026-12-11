import { type Bytes, concat, padded, text, utf8, view } from "../shared/binary.ts";
import { chunk } from "./chunks.ts";

const noEntry = 0xffffffff;
const utf16 = new TextDecoder("utf-16le", { ignoreBOM: true });

function length8(value: number): number[] {
    if (value > 0x7fff) {
        throw new Error("Android UTF-8 resource string is too long.");
    }
    return value < 128 ? [value] : [(value >> 8) | 128, value & 255];
}

export function encodeUtf16(value: string): Bytes {
    const bytes = new Uint8Array(value.length * 2);
    const data = view(bytes);
    for (let i = 0; i < value.length; i++) {
        data.setUint16(i * 2, value.charCodeAt(i), true);
    }
    return bytes;
}

export class StringPool {
    strings: string[] = [];
    styles: (Bytes | undefined)[] = [];
    useUtf8: boolean;

    constructor(useUtf8: boolean) {
        this.useUtf8 = useUtf8;
    }

    static read(bytes: Bytes): StringPool {
        const data = view(bytes);
        const count = data.getUint32(8, true);
        const styleCount = data.getUint32(12, true);
        const pool = new StringPool(Boolean(data.getUint32(16, true) & 0x100));
        const start = data.getUint32(20, true);
        const offsets = data.getUint16(2, true);
        for (let i = 0; i < count; i++) {
            let pos = start + data.getUint32(offsets + i * 4, true);
            if (pool.useUtf8) {
                pos += bytes[pos] & 128 ? 2 : 1;
                let length = bytes[pos++];
                if (length & 128) {
                    length = ((length & 127) << 8) | bytes[pos++];
                }
                pool.strings.push(text.decode(bytes.subarray(pos, pos + length)));
            } else {
                let length = data.getUint16(pos, true);
                pos += 2;
                if (length & 0x8000) {
                    length = (length & 0x7fff) * 65536 + data.getUint16(pos, true);
                    pos += 2;
                }
                pool.strings.push(utf16.decode(bytes.subarray(pos, pos + length * 2)));
            }
        }
        for (let i = 0; i < styleCount; i++) {
            const offset = data.getUint32(offsets + (count + i) * 4, true);
            if (offset !== noEntry) {
                const start = data.getUint32(24, true) + offset;
                let end = start;
                while (data.getUint32(end, true) !== noEntry) {
                    end += 12;
                }
                pool.styles[i] = bytes.slice(start, end + 4);
            }
        }
        return pool;
    }

    append(other: StringPool): number {
        const offset = this.strings.length;
        for (const value of other.strings) {
            this.strings.push(value);
        }
        other.styles.forEach((spans, index) => {
            if (spans) {
                const copy = spans.slice();
                const data = view(copy);
                for (let pos = 0; pos < copy.length - 4; pos += 12) {
                    data.setUint32(pos, data.getUint32(pos, true) + offset, true);
                }
                this.styles[offset + index] = copy;
            }
        });
        return offset;
    }

    write(): Bytes {
        const header = new Uint8Array(28);
        const data = view(header);
        data.setUint16(0, 1, true);
        data.setUint16(2, 28, true);
        data.setUint32(8, this.strings.length, true);
        data.setUint32(12, this.styles.length, true);
        data.setUint32(16, this.useUtf8 ? 0x100 : 0, true);
        const offsets = new Uint8Array((this.strings.length + this.styles.length) * 4);
        const indices = view(offsets);
        const strings: Bytes[] = [];
        let size = 0;
        for (const [i, value] of this.strings.entries()) {
            let encoded: Bytes;
            if (this.useUtf8) {
                const body = utf8.encode(value);
                const lengths = new Uint8Array([...length8(value.length), ...length8(body.length)]);
                encoded = concat(lengths, body, new Uint8Array(1));
            } else {
                const length = new Uint8Array(value.length < 0x8000 ? 2 : 4);
                const prefix = view(length);
                if (length.length === 4) {
                    prefix.setUint16(0, 0x8000 | (value.length >>> 16), true);
                }
                prefix.setUint16(length.length - 2, value.length & 0xffff, true);
                encoded = concat(length, encodeUtf16(value), new Uint8Array(2));
            }
            indices.setUint32(i * 4, size, true);
            size += encoded.length;
            strings.push(encoded);
        }
        const body = padded(concat(...strings));
        const start = header.length + offsets.length;
        data.setUint32(20, start, true);
        const styles: Bytes[] = [];
        if (this.styles.length) {
            data.setUint32(24, start + body.length, true);
            let position = 0;
            for (let i = 0; i < this.styles.length; i++) {
                const spans = this.styles[i];
                indices.setUint32((this.strings.length + i) * 4, spans ? position : noEntry, true);
                if (spans) {
                    styles.push(spans);
                    position += spans.length;
                }
            }
            styles.push(new Uint8Array(8).fill(255));
        }
        return chunk(header, offsets, body, ...styles);
    }
}
