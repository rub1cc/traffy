import type { HeaderField } from "@shared/types";

export function header(headers: HeaderField[], name: string): string | undefined {
  const n = name.toLowerCase();
  for (const h of headers) if (h.name.toLowerCase() === n) return h.value;
  return undefined;
}

export function removeHeader(headers: HeaderField[], name: string): HeaderField[] {
  const n = name.toLowerCase();
  return headers.filter((h) => h.name.toLowerCase() !== n);
}

/** Replaces the first header with this name (dropping any others), or appends it. */
export function setHeader(headers: HeaderField[], name: string, value: string): HeaderField[] {
  const n = name.toLowerCase();
  const i = headers.findIndex((h) => h.name.toLowerCase() === n);
  if (i < 0) return [...headers, { name, value }];
  const out: HeaderField[] = [];
  headers.forEach((h, j) => {
    if (j === i) out.push({ name: h.name, value });
    else if (h.name.toLowerCase() !== n) out.push(h);
  });
  return out;
}

/** Node's rawHeaders ([name, value, name, value…]) keep the original case and order. */
export function fromRaw(raw: string[]): HeaderField[] {
  const out: HeaderField[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) out.push({ name: raw[i], value: raw[i + 1] });
  return out;
}

export function toRaw(headers: HeaderField[]): string[] {
  const out: string[] = [];
  for (const h of headers) out.push(h.name, h.value);
  return out;
}

/** "Name: value" lines, used by the editors. */
export const headersToText = (headers: HeaderField[]) => headers.map((h) => `${h.name}: ${h.value}`).join("\n");

export function headersFromText(text: string): HeaderField[] {
  const out: HeaderField[] = [];
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim();
    if (name) out.push({ name, value: line.slice(colon + 1).trim() });
  }
  return out;
}
