// Just enough DER to build X.509 certificates and read a few fields back.

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export const tlv = (tag: number, content: Buffer) => Buffer.concat([Buffer.from([tag]), length(content.length), content]);
export const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
export const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
export const octets = (b: Buffer) => tlv(0x04, b);
export const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, "utf8"));
export const ia5 = (s: string) => tlv(0x16, Buffer.from(s, "ascii"));
export const bool = (v: boolean) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
/** Explicitly tagged context-specific [n]. */
export const explicit = (n: number, inner: Buffer) => tlv(0xa0 | n, inner);
/** Implicitly tagged primitive context-specific [n]. */
export const implicit = (n: number, content: Buffer) => tlv(0x80 | n, content);

export function integer(value: Buffer | number): Buffer {
  let b: Buffer;
  if (typeof value === "number") {
    let hex = value.toString(16);
    if (hex.length % 2) hex = "0" + hex;
    b = Buffer.from(hex, "hex");
  } else b = value;
  let i = 0;
  while (i < b.length - 1 && b[i] === 0 && (b[i + 1] & 0x80) === 0) i++;
  b = b.subarray(i);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}

export function bitString(content: Buffer, unusedBits = 0): Buffer {
  return tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), content]));
}

export function oid(dotted: string): Buffer {
  const parts = dotted.split(".").map(Number);
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (const p of parts.slice(2)) {
    const chunk: number[] = [p & 0x7f];
    let v = p >>> 7;
    while (v > 0) {
      chunk.unshift((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

/** UTCTime until 2049, GeneralizedTime after (RFC 5280). */
export function time(d: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  const y = d.getUTCFullYear();
  const rest = `${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  return y < 2050 ? tlv(0x17, Buffer.from(`${String(y).slice(2)}${rest}`, "ascii")) : tlv(0x18, Buffer.from(`${y}${rest}`, "ascii"));
}

/** Elements of a constructed value, as raw TLV slices. */
export function children(der: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let i = headerLength(der, 0);
  const end = elementLength(der, 0);
  while (i < end) {
    const len = elementLength(der, i);
    out.push(der.subarray(i, i + len));
    i += len;
  }
  return out;
}

function headerLength(der: Buffer, at: number): number {
  const first = der[at + 1];
  return first < 0x80 ? 2 : 2 + (first & 0x7f);
}

function elementLength(der: Buffer, at: number): number {
  const first = der[at + 1];
  if (first < 0x80) return 2 + first;
  let n = 0;
  for (let k = 0; k < (first & 0x7f); k++) n = n * 256 + der[at + 2 + k];
  return 2 + (first & 0x7f) + n;
}

/** Content bytes of a TLV. */
export const contentOf = (el: Buffer) => el.subarray(headerLength(el, 0), elementLength(el, 0));
