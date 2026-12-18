import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { fetchFor, headerBlock, powershellFor } from "../src/engine/snippets";

const enc = (s: string) => new TextEncoder().encode(s);
const post = {
  method: "POST",
  url: "https://api.acme.localhost/v1/items?q=it's",
  headers: [
    { name: "Host", value: "api.acme.localhost" },
    { name: "Content-Type", value: "application/json" },
    { name: "Content-Length", value: "16" },
    { name: "User-Agent", value: "Acme/1.0" },
    { name: "Accept-Encoding", value: "gzip" },
    { name: "Cookie", value: "sid=abc" },
    { name: "Referer", value: "https://acme.localhost/cart" },
    { name: "X-Note", value: "it's \"quoted\"" },
    { name: "Accept", value: "application/json" },
    { name: "accept", value: "text/plain" },
  ],
  body: enc('{"name":"mug\'s"}'),
};

describe("Copy as PowerShell", () => {
  it("uses the dedicated parameters and quotes safely", () => {
    const ps = powershellFor(post);
    expect(ps).toBe(
      [
        "Invoke-WebRequest -UseBasicParsing -Uri 'https://api.acme.localhost/v1/items?q=it''s'",
        "-Method 'POST'",
        "-UserAgent 'Acme/1.0'",
        "-Headers @{\n  'Accept-Encoding' = 'gzip'\n  'Cookie' = 'sid=abc'\n  'Referer' = 'https://acme.localhost/cart'\n  'X-Note' = 'it''s \"quoted\"'\n  'Accept' = 'application/json'\n  'accept' = 'text/plain'\n}",
        "-ContentType 'application/json'",
        "-Body '{\"name\":\"mug''s\"}'",
      ].join(" `\n")
    );
  });

  it("leaves out the method for GET and points binary bodies at a file", () => {
    expect(powershellFor({ method: "GET", url: "http://x.localhost/", headers: [], body: new Uint8Array() })).toBe(
      "Invoke-WebRequest -UseBasicParsing -Uri 'http://x.localhost/'"
    );
    expect(powershellFor({ method: "PUT", url: "http://x.localhost/", headers: [], body: new Uint8Array([0xff, 0xfe, 0x00]) })).toContain("-InFile 'request.bin'");
  });
});

describe("Copy as fetch", () => {
  it("drops headers a page can't set, and maps cookies and referer to options", () => {
    const js = fetchFor(post, "browser");
    expect(js).toBe(
      [
        'fetch("https://api.acme.localhost/v1/items?q=it\'s", {',
        '  "headers": {',
        '    "content-type": "application/json",',
        '    "x-note": "it\'s \\"quoted\\"",',
        '    "accept": "application/json, text/plain"',
        "  },",
        '  "body": "{\\"name\\":\\"mug\'s\\"}",',
        '  "referrer": "https://acme.localhost/cart",',
        '  "credentials": "include",',
        '  "method": "POST"',
        "});",
      ].join("\n")
    );
  });

  it("keeps cookies and user agent for Node.js, and produces valid JavaScript", () => {
    const js = fetchFor(post, "node");
    expect(js).toContain('"cookie": "sid=abc"');
    expect(js).toContain('"user-agent": "Acme/1.0"');
    expect(js).not.toContain("accept-encoding");
    expect(js).not.toContain('"host"');
    expect(js).not.toContain("credentials");
    // Parse it without running it.
    execFileSync(process.execPath, ["--check", "--input-type=module"], { input: js });
    execFileSync(process.execPath, ["--check", "--input-type=module"], { input: fetchFor(post, "browser") });
  });

  it("notes a binary body instead of mangling it", () => {
    const js = fetchFor({ method: "POST", url: "http://x.localhost/", headers: [], body: new Uint8Array([0xff, 0x00]) }, "node");
    expect(js.startsWith("// The request body is binary (2 bytes)")).toBe(true);
    expect(js).not.toContain('"body"');
  });
});

describe("Copy headers", () => {
  it("writes the start line and one header per line", () => {
    expect(headerBlock("GET /a HTTP/1.1", [{ name: "Accept", value: "*/*" }])).toBe("GET /a HTTP/1.1\nAccept: */*");
  });
});
