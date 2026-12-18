// "Copy as …" snippets that repeat a captured request: PowerShell and fetch (browser and Node.js).
// cURL lives with the MCP JSON helpers (mcp/json.ts), which agents use too.

import type { HeaderField } from "@shared/types";
import { asText } from "./decode";
import type { CurlRequest } from "./mcp/json";

/** Set by the HTTP stack itself; repeating them breaks or confuses the request. */
const TRANSPORT = new Set(["host", "content-length", "connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "proxy-connection"]);
/** Headers a web page's fetch() may not set (the browser does). */
const FORBIDDEN_IN_BROWSER = new Set(["accept-charset", "accept-encoding", "cookie", "date", "dnt", "expect", "origin", "referer", "set-cookie", "via", "user-agent"]);

const usable = (h: HeaderField) => !h.name.startsWith(":") && !TRANSPORT.has(h.name.toLowerCase());
const psQuote = (s: string) => "'" + s.replace(/'/g, "''") + "'";
const js = (s: string) => JSON.stringify(s);

export function powershellFor(r: CurlRequest): string {
  const lines = [`Invoke-WebRequest -UseBasicParsing -Uri ${psQuote(r.url)}`];
  if (r.method !== "GET") lines.push(`-Method ${psQuote(r.method)}`);
  let contentType: string | undefined;
  const headers: HeaderField[] = [];
  for (const h of r.headers.filter(usable)) {
    const n = h.name.toLowerCase();
    // Windows PowerShell refuses these two in -Headers; they have their own parameters.
    if (n === "content-type") contentType = h.value;
    else if (n === "user-agent") lines.push(`-UserAgent ${psQuote(h.value)}`);
    else headers.push(h);
  }
  if (headers.length) lines.push(`-Headers @{\n${headers.map((h) => `  ${psQuote(h.name)} = ${psQuote(h.value)}`).join("\n")}\n}`);
  if (contentType) lines.push(`-ContentType ${psQuote(contentType)}`);
  if (r.body.length) {
    const text = asText(r.body);
    lines.push(text !== null ? `-Body ${psQuote(text)}` : "-InFile 'request.bin'");
  }
  return lines.join(" `\n");
}

export function fetchFor(r: CurlRequest, target: "browser" | "node"): string {
  const headers: Record<string, string> = {};
  let referrer: string | undefined;
  let cookies = false;
  for (const h of r.headers.filter(usable)) {
    const n = h.name.toLowerCase();
    if (target === "browser") {
      if (n === "referer") referrer = h.value;
      if (n === "cookie") cookies = true;
      if (FORBIDDEN_IN_BROWSER.has(n) || n.startsWith("sec-") || n.startsWith("proxy-")) continue;
    } else if (n === "accept-encoding") continue; // Node's fetch negotiates compression itself
    headers[n] = n in headers ? `${headers[n]}, ${h.value}` : h.value; // repeated headers fold into one
  }
  const opts: string[] = [];
  if (Object.keys(headers).length) {
    opts.push(`  "headers": {\n${Object.entries(headers).map(([k, v]) => `    ${js(k)}: ${js(v)}`).join(",\n")}\n  }`);
  }
  let note = "";
  if (r.body.length) {
    const text = asText(r.body);
    if (text !== null) opts.push(`  "body": ${js(text)}`);
    else note = `// The request body is binary (${r.body.length} bytes) and isn't included.\n`;
  }
  if (referrer && target === "browser") opts.push(`  "referrer": ${js(referrer)}`);
  if (cookies) opts.push(`  "credentials": "include"`);
  opts.push(`  "method": ${js(r.method)}`);
  return `${note}fetch(${js(r.url)}, {\n${opts.join(",\n")}\n});`;
}

/** A header block, as the start line followed by one "Name: value" per line. */
export function headerBlock(startLine: string, headers: HeaderField[]): string {
  return [startLine, ...headers.map((h) => `${h.name}: ${h.value}`)].join("\n");
}
