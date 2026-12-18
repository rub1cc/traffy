// Sample backend for the demo: a fake shop's APIs on *.acme.localhost (which resolves to this machine).
// It also takes control requests on /__* from the recorder, so scenes can ask for a request at the
// right moment (and hold back background requests that would get in the way).
import http from "node:http";
import zlib from "node:zlib";

const port = Number(process.env.SAMPLE_PORT || 8787);
const queues = new Map(); // client -> queued requests
const quiet = new Map(); // client -> Set of paths not to poll in the background
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (a, b) => a + Math.random() * (b - a);

const product = {
  id: 42,
  name: "Ceramic mug",
  price: 24.99,
  currency: "EUR",
  in_stock: true,
  rating: 4.7,
};
const products = [
  product,
  { id: 7, name: "Linen tote bag", price: 18.5, currency: "EUR", in_stock: true },
  { id: 19, name: "Pour-over kettle", price: 64, currency: "EUR", in_stock: false },
  { id: 23, name: "Walnut coaster set", price: 12, currency: "EUR", in_stock: true },
];
let orders = 1180;

// A 64×64 PNG in the shop's accent colour, built once.
const png = (() => {
  const w = 64, h = 64;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) raw.set([82, 168, 255], y * (w * 3 + 1) + 1 + x * 3);
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
})();

function send(req, res, status, body, type = "application/json; charset=utf-8", extra = {}) {
  let data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  const headers = { "content-type": type, "cache-control": "no-store", "x-request-id": Math.random().toString(16).slice(2, 10), ...extra };
  if (data.length > 200 && /gzip/.test(req.headers["accept-encoding"] || "") && !type.startsWith("image/")) {
    data = zlib.gzipSync(data);
    headers["content-encoding"] = "gzip";
  }
  headers["content-length"] = data.length;
  res.writeHead(status, headers);
  res.end(data);
}

async function shop(req, res, host, url) {
  const p = url.pathname;
  if (host.startsWith("api.")) {
    await wait(jitter(25, 140));
    if (p === "/api/products") return send(req, res, 200, { items: products, total: products.length });
    if (p === "/api/products/42") return send(req, res, 200, product);
    if (p === "/api/cart")
      return send(req, res, 200, { items: [{ product_id: 42, name: product.name, qty: 2, price: product.price }], subtotal: 49.98, currency: "EUR" });
    if (p === "/api/user") return send(req, res, 200, { id: "u_1029", name: "Demo shopper", plan: "member", locale: "en-GB" });
    if (p === "/api/recommendations") return send(req, res, 200, { for: Number(url.searchParams.get("for")), items: products.slice(1, 3) });
    if (p === "/api/sync/orders") {
      await wait(jitter(80, 260));
      if (Math.random() < 0.18) return send(req, res, 500, { error: "upstream_timeout", retry_after: 2 });
      orders += Math.floor(jitter(0, 3));
      return send(req, res, 200, { since: url.searchParams.get("since"), new_orders: Math.floor(jitter(0, 4)), last_order: orders });
    }
  }
  if (host.startsWith("cdn.")) {
    await wait(jitter(10, 60));
    if (p === "/assets/app.css") return send(req, res, 200, ":root{--accent:#52a8ff}\nbody{margin:0;font:16px/1.5 system-ui}\n".repeat(40), "text/css");
    if (p === "/assets/app.js") return send(req, res, 200, "export function boot(){console.log('shop ready')}\n".repeat(60), "text/javascript");
    if (p === "/img/mug.png") return send(req, res, 200, png, "image/png");
  }
  if (host.startsWith("telemetry.") && p === "/v1/events") {
    req.resume();
    await wait(jitter(15, 50));
    res.writeHead(204).end();
    return;
  }
  if (host.startsWith("auth.") && p === "/oauth/token") {
    req.resume();
    await wait(jitter(60, 180));
    return send(req, res, 200, { access_token: "demo.eyJzdWIiOiJ1XzEwMjkifQ.signature", token_type: "Bearer", expires_in: 3600 });
  }
  return send(req, res, 404, { error: "not_found", path: p });
}

function control(req, res, url) {
  const client = url.searchParams.get("client") || "";
  if (url.pathname === "/__next") {
    const q = queues.get(client) || [];
    queues.set(client, []);
    return send(req, res, 200, { requests: q, quiet: [...(quiet.get(client) || [])] });
  }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const msg = body ? JSON.parse(body) : {};
    if (url.pathname === "/__queue") (queues.get(msg.client) ?? queues.set(msg.client, []).get(msg.client)).push(msg);
    if (url.pathname === "/__quiet") {
      const set = quiet.get(msg.client) ?? quiet.set(msg.client, new Set()).get(msg.client);
      if (msg.on) set.add(msg.path);
      else set.delete(msg.path);
    }
    send(req, res, 200, { ok: true });
  });
}

http
  .createServer((req, res) => {
    const host = (req.headers.host || "").split(":")[0];
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/__")) return control(req, res, url);
    shop(req, res, host, url).catch(() => res.destroy());
  })
  .listen(port, "::", () => console.log(`sample server on :${port}`));
