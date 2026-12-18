// A sample app for the demo. The recorder runs it as `acme-store` or `acme-worker` (a copy of the
// Node binary under that name, so Traffy lists it as that app). All traffic goes through Traffy's
// proxy on keep-alive connections; control messages go straight to the sample server.
import http from "node:http";

const name = process.argv[2] || "acme-store";
const proxyPort = Number(process.env.DEMO_PROXY_PORT || 9290);
const samplePort = Number(process.env.SAMPLE_PORT || 8787);
const agent = new http.Agent({ keepAlive: true, maxSockets: 3 });
const base = (sub) => `http://${sub}.acme.localhost:${samplePort}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let quiet = new Set();

function request(method, url, body) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const data = body === undefined ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const req = http.request(
      {
        host: "127.0.0.1",
        port: proxyPort,
        method,
        path: url,
        agent,
        headers: {
          host: u.host,
          "user-agent": `${name}/2.3.0`,
          accept: "application/json",
          "accept-encoding": "gzip",
          ...(data ? { "content-type": "application/json", "content-length": data.length } : {}),
        },
      },
      (res) => {
        res.resume();
        res.on("end", resolve);
      }
    );
    req.on("error", resolve);
    req.setTimeout(60_000, () => req.destroy());
    req.end(data ?? undefined);
  });
}

const schedules = {
  "acme-store": [
    () => ["GET", `${base("api")}/api/products`],
    () => ["GET", `${base("cdn")}/assets/app.css`],
    () => ["GET", `${base("api")}/api/products/42`],
    () => ["GET", `${base("api")}/api/cart`],
    () => ["GET", `${base("cdn")}/img/mug.png`],
    () => ["GET", `${base("api")}/api/user`],
    () => ["GET", `${base("cdn")}/assets/app.js`],
    () => ["GET", `${base("api")}/api/recommendations?for=42`],
  ],
  "acme-worker": [
    () => ["POST", `${base("telemetry")}/v1/events`, { events: [{ type: "page_view", path: "/products/42" }] }],
    () => ["GET", `${base("api")}/api/sync/orders?since=${Date.now() - 60_000}`],
    () => ["POST", `${base("auth")}/oauth/token`, { grant_type: "client_credentials" }],
    () => ["GET", `${base("api")}/api/sync/orders?since=${Date.now() - 30_000}`],
  ],
};
const gap = name === "acme-worker" ? [700, 1300] : [260, 620];

// Background traffic, skipping paths the recorder has asked to hold back. It starts after the
// first control poll, so a hold set before launch applies from the first request.
let ready;
const firstPoll = new Promise((r) => (ready = r));
(async () => {
  await firstPoll;
  const list = schedules[name] ?? schedules["acme-store"];
  for (let i = 0; ; i++) {
    const [method, url, body] = list[i % list.length]();
    if (![...quiet].some((p) => url.includes(p))) void request(method, url, body);
    await wait(gap[0] + Math.random() * (gap[1] - gap[0]));
  }
})();

// Requests the recorder asks for, sent at once.
(async () => {
  for (;;) {
    await new Promise((resolve) => {
      http
        .get({ host: "127.0.0.1", port: samplePort, path: `/__next?client=${name}` }, (res) => {
          let s = "";
          res.on("data", (c) => (s += c));
          res.on("end", () => {
            try {
              const msg = JSON.parse(s);
              quiet = new Set(msg.quiet);
              for (const r of msg.requests) void request(r.method, r.url.startsWith("http") ? r.url : base("api") + r.url, r.body);
            } catch {
              /* server restarting */
            }
            ready();
            resolve();
          });
        })
        .on("error", resolve);
    });
    await wait(120);
  }
})();
