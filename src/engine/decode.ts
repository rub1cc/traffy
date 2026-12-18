import * as zlib from "node:zlib";
import type { HeaderField } from "@shared/types";
import { header } from "./headers";

const LIMIT = 200 * 1024 * 1024;

function inflateAny(data: Buffer): Buffer {
  // "deflate" is meant to be zlib-wrapped, but some servers send raw deflate.
  try {
    return zlib.inflateSync(data, { maxOutputLength: LIMIT });
  } catch {
    return zlib.inflateRawSync(data, { maxOutputLength: LIMIT });
  }
}

/** Undoes Content-Encoding (gzip, deflate, br, zstd). Null when it can't. */
export function decodeBody(data: Buffer, encoding: string | undefined): Buffer | null {
  if (!encoding) return data;
  const codings = encoding
    .toLowerCase()
    .split(",")
    .map((c) => c.trim());
  let current = data;
  try {
    for (const coding of codings.reverse()) {
      if (current.length === 0) return current;
      switch (coding) {
        case "":
        case "identity":
          continue;
        case "gzip":
        case "x-gzip":
          // Tolerate truncated captures: take what decodes.
          current = zlib.gunzipSync(current, { maxOutputLength: LIMIT, finishFlush: zlib.constants.Z_SYNC_FLUSH });
          break;
        case "deflate":
          current = inflateAny(current);
          break;
        case "br":
          current = zlib.brotliDecompressSync(current, { maxOutputLength: LIMIT });
          break;
        case "zstd":
          if (typeof zlib.zstdDecompressSync !== "function") return null;
          current = zlib.zstdDecompressSync(current, { maxOutputLength: LIMIT });
          break;
        default:
          return null;
      }
    }
  } catch {
    return null;
  }
  return current;
}

/** The body as the user would read it: decoded when possible, raw otherwise. */
export function decodedBody(data: Buffer, headers: HeaderField[]): Buffer {
  const enc = header(headers, "content-encoding");
  if (!enc || enc.toLowerCase() === "identity" || data.length === 0) return data;
  return decodeBody(data, enc) ?? data;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** UTF-8 text, or null for binary data. */
export function asText(data: Uint8Array): string | null {
  if (data.length === 0) return "";
  try {
    return utf8.decode(data);
  } catch {
    return null;
  }
}
