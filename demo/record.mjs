// Records the product demo: runs the real app (built in out/) against sample apps, drives it with a
// visible fake cursor through the Chrome DevTools Protocol, and captures 1920×1080 frames with
// timestamps plus a timeline of scenes and clicks for the audio. Run with `npm run demo`.
//
// Isolation: the app gets its own data folder (demo/.cache/data, wiped each run), non-default ports,
// and TRAFFY_NO_SYSTEM_PROXY=dry-run, so your system proxy, certificate and settings are untouched.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electronPath from "electron";
import { connect } from "./lib/cdp.mjs";
import { ffmpeg, splitVoice } from "./lib/audio.mjs";
import { buildSampleApps } from "./lib/sample-apps.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const out = path.join(here, "out");
const cache = path.join(here, ".cache");
const dataDir = path.join(cache, "data");
const framesDir = path.join(out, "frames");
const PORT = 9290; // proxy (default 9090)
const MCP_PORT = 9291;
const CDP_PORT = 9334;
const SAMPLE_PORT = 8787;
const VIEW = { width: 1440, height: 810, scale: 4 / 3 }; // CSS size × scale = 1920×1080
const LEAD = 0.35; // voice starts this long after its scene

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const children = [];

// ---------- ports must be free: never attach to another copy of the app ----------

import net from "node:net";
for (const port of [PORT, MCP_PORT, CDP_PORT, SAMPLE_PORT]) {
  const free = await new Promise((resolve) => {
    const srv = net.createServer().once("error", () => resolve(false));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
  });
  if (!free) {
    console.error(`Port ${port} is in use. Is another demo recording still running? Stop it and try again.`);
    process.exit(1);
  }
}

// ---------- voiceover: one line per scene ----------

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(framesDir, { recursive: true });
const voNorm = path.join(out, "vo", "voice-norm.wav");
fs.mkdirSync(path.dirname(voNorm), { recursive: true });
ffmpeg(["-i", path.join(here, "assets", "voice.mp3"), "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "2", voNorm]);
const vo = splitVoice(voNorm, path.join(out, "vo"), 7);
fs.writeFileSync(path.join(out, "vo", "lines.json"), JSON.stringify(vo, null, 2));
console.log("voiceover lines:", vo.map((l) => l.duration.toFixed(2)).join(" s, "), "s");

// ---------- sample apps and isolated app data ----------

fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(
  path.join(dataDir, "settings.json"),
  JSON.stringify({ port: PORT, mcpPort: MCP_PORT, mcpEnabled: false, decryptEnabled: false, onboarded: true, captureOnLaunch: false })
);

const apps = buildSampleApps(path.join(cache, "apps"));

const run = (cmd, args, env = {}) => {
  const p = spawn(cmd, args, { cwd: repo, env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "inherit"] });
  children.push(p);
  return p;
};
const cleanup = () => {
  for (const p of children) p.kill();
};
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130));

run(process.execPath, [path.join(here, "sample", "server.mjs")], { SAMPLE_PORT: String(SAMPLE_PORT) });
const control = (route, body) =>
  fetch(`http://127.0.0.1:${SAMPLE_PORT}/${route}`, { method: "POST", body: JSON.stringify(body) }).catch(() => {});
const startApps = () => {
  for (const app of apps)
    run(app.exe, [path.join(here, "sample", "client.mjs"), app.id], { DEMO_PROXY_PORT: String(PORT), SAMPLE_PORT: String(SAMPLE_PORT) });
};

// ---------- the app ----------

run(
  electronPath,
  [repo, `--remote-debugging-port=${CDP_PORT}`, "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"],
  { TRAFFY_DATA_DIR: dataDir, TRAFFY_NO_SYSTEM_PROXY: "dry-run", TRAFFY_VERSION: "demo" }
);
const cdp = await connect(CDP_PORT);
const waitFor = async (expr, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await cdp.eval(expr).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for: ${expr}`);
    await sleep(80);
  }
};
await waitFor(`!!document.querySelector('.traffic-page')`, 20_000);
// Layout preferences a user would set for a 1440-wide window: room for host names next to the inspector.
const prefs = {
  columns: { order: ["id", "status", "method", "host", "path", "app", "type", "size", "time", "started"], widths: {}, hidden: ["started", "type", "size"] },
  inspectorSize: { right: 450, bottom: 340 },
  inspectorTab: "body",
  inspectorSide: "response",
};
await cdp.eval(`(() => { ${Object.entries(prefs).map(([k, v]) => `localStorage.setItem("traffy.${k}", ${JSON.stringify(JSON.stringify(v))});`).join(" ")} location.reload(); })()`);
await sleep(500);
await waitFor(`!!document.querySelector('.traffic-page') && !!document.querySelector('.proxy-status.paused')`, 20_000);
await cdp.send("Emulation.setDeviceMetricsOverride", { width: VIEW.width, height: VIEW.height, deviceScaleFactor: VIEW.scale, mobile: false });
await cdp.eval(fs.readFileSync(path.join(here, "lib", "overlay.js"), "utf8"));
const dataUrl = (f) => `data:image/png;base64,${fs.readFileSync(f).toString("base64")}`;
const problemRows = [];
const paths = ["/api/products", "/assets/app.css", "/api/user", "/api/cart", "/v1/events", "/img/hero.png", "/api/recommendations", "/oauth/token", "/api/sync/orders"];
for (let i = 0; i < 40; i++) {
  const bad = i === 17;
  problemRows.push([bad ? 500 : 200, i % 5 === 3 ? "POST" : "GET", bad ? "/api/checkout" : paths[i % paths.length], `${Math.round(rand(12, 240))} ms`, bad]);
}
await cdp.eval(
  `__demo.init(${JSON.stringify({ icon: dataUrl(path.join(repo, "resources", "icon.png")), problemRows })})`
);
await cdp.eval(`__demo.show("problem")`);
// Launch the sample apps now, holding their traffic until capture starts, so Traffy has seen the
// new processes by the time they make their first requests.
for (const app of apps) await control("__quiet", { client: app.id, path: "/", on: true });
startApps();
await sleep(1100); // let the card fade in fully before the first frame

// ---------- capture ----------

const frames = [];
let t0 = null;
cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
  void cdp.send("Page.screencastFrameAck", { sessionId });
  if (t0 === null) t0 = metadata.timestamp;
  const file = path.join(framesDir, `${String(frames.length).padStart(6, "0")}.jpg`);
  fs.writeFileSync(file, Buffer.from(data, "base64"));
  frames.push({ file: path.basename(file), t: metadata.timestamp - t0 });
});
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
await waitFor("true");
while (t0 === null) await sleep(20);
const now = () => Date.now() / 1000 - t0;

const timeline = { scenes: [], clicks: [], whooshes: [], chimes: [] };
let scene = null;
const begin = (id, line) => {
  scene = { id, line, start: now() };
  timeline.scenes.push(scene);
  console.log(`${scene.start.toFixed(2)}s  ${id}`);
};
/** Ends the scene no sooner than its voiceover line (plus a breath) allows. */
const end = async (min = 0) => {
  const need = Math.max(min, scene.line === undefined ? 0 : LEAD + vo[scene.line].duration + 0.6);
  const left = scene.start + need - now();
  if (left > 0) await sleep(left * 1000);
  scene.end = now();
};
const whoosh = () => timeline.whooshes.push(now());
const chime = () => timeline.chimes.push(now());

// ---------- input ----------

const find = (selector, text, nth = 0) => cdp.eval(`__demo.find(${JSON.stringify(selector)}, ${JSON.stringify(text ?? "")}, ${nth})`);
const mouse = (type, x, y, extra = {}) => cdp.send("Input.dispatchMouseEvent", { type, x, y, ...extra });
async function moveTo(p, ms) {
  const cur = await cdp.eval(`(() => { const m = document.getElementById('demo-cursor').style.transform.match(/([\\d.-]+)px, ([\\d.-]+)px/); return m ? [Number(m[1]) + 4, Number(m[2]) + 2.5] : [0, 0]; })()`);
  const dist = Math.hypot(p.x - cur[0], p.y - cur[1]);
  await cdp.eval(`__demo.moveTo(${p.x}, ${p.y}, ${Math.round(ms ?? Math.min(900, 320 + dist * 0.55))})`);
  await mouse("mouseMoved", p.x, p.y);
}
async function click(p, { right = false, settle = 160 } = {}) {
  await moveTo(p);
  await sleep(settle);
  const button = right ? "right" : "left";
  await cdp.eval(`__demo.ripple(${right})`);
  timeline.clicks.push(now());
  await mouse("mousePressed", p.x, p.y, { button, buttons: right ? 2 : 1, clickCount: 1 });
  await sleep(60);
  await mouse("mouseReleased", p.x, p.y, { button, buttons: 0, clickCount: 1 });
}
async function key(keyName, { code = keyName, vk = 0, modifiers = 0, commands } = {}) {
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: keyName, code, windowsVirtualKeyCode: vk, modifiers, commands });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code, windowsVirtualKeyCode: vk, modifiers });
}
async function type(text) {
  for (const ch of text) {
    await cdp.send("Input.insertText", { text: ch });
    await sleep(rand(70, 140));
  }
}
const selectAll = () => key("a", { code: "KeyA", vk: 65, modifiers: process.platform === "darwin" ? 4 : 2, commands: ["selectAll"] });
const backspace = () => key("Backspace", { vk: 8, commands: ["deleteBackward"] });
const need = async (selector, text, ms) => {
  await waitFor(`!!__demo.find(${JSON.stringify(selector)}, ${JSON.stringify(text ?? "")})`, ms);
  return find(selector, text);
};
const row = (text) => need(".trow", text);
const navTo = async (label) => click(await need(".nav-item", label));

// ---------- scenes ----------

let failed = null;
try {
  // 1. The problem.
  begin("problem", 0);
  await end(6.2);

  // 2. Logo.
  whoosh();
  await cdp.eval(`__demo.show("logo")`);
  begin("logo", 1);
  await end(3.2);

  // 3. See every request.
  whoosh();
  await cdp.eval(`__demo.hideCards()`);
  begin("see", 2);
  await sleep(650);
  await cdp.eval(`__demo.cursor(true)`);
  await click(await need(".capture-btn", "Start capture"));
  for (const app of apps) await control("__quiet", { client: app.id, path: "/", on: false });
  await sleep(300);
  await moveTo({ x: 640, y: 420 }); // off the button, so it doesn't sit in its hover state
  await waitFor(`!!document.querySelector('.proxy-status.on')`);
  await sleep(2600);
  await click(await need(".side-row", apps[0].name));
  await sleep(1400);
  await control("__quiet", { client: "acme-store", path: "/", on: true }); // hold the list still while we point at rows
  await sleep(500);
  await click(await row("/api/products/42"));
  await need(".j-str", "Ceramic mug");
  await sleep(900);
  await moveTo(await need(".j-key", "in_stock"));
  await end(2.5);

  // 4. Map Local: answer with your own response.
  begin("mapLocal", 3);
  await click(await row("/api/products/42"), { right: true });
  await sleep(450);
  await click(await need(".menu-item", "Map Local"));
  const line = `[...document.querySelectorAll('.code-input-layer .cl')].find((l) => l.textContent.includes('"in_stock"'))`;
  await waitFor(`!!${line}`);
  await sleep(700);
  // Scroll the rule down with the wheel until the line sits in the middle of the window.
  await moveTo(await find(".rule-editor-pane"));
  for (let i = 0; i < 40; i++) {
    const top = await cdp.eval(`${line}.getBoundingClientRect().top`);
    if (top < VIEW.height * 0.55) break;
    const p = await cdp.eval(`(() => { const r = document.querySelector('.rule-editor-pane').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await mouse("mouseWheel", p.x, p.y, { deltaX: 0, deltaY: 60 });
    await sleep(28);
  }
  await sleep(500);
  const lit = await cdp.eval(`(() => { const r = ${line}.querySelector('.j-lit').getBoundingClientRect(); return { x: r.right + 1, y: r.top + r.height / 2 }; })()`);
  await click(lit);
  await sleep(250);
  for (let i = 0; i < 4; i++) {
    await backspace();
    await sleep(rand(60, 110));
  }
  await sleep(200);
  await type("false");
  await sleep(700);
  await click(await need(".side-row", apps[0].name));
  await sleep(500);
  await control("__queue", { client: "acme-store", method: "GET", url: "/api/products/42" });
  await waitFor(`(() => { const r = document.querySelector('.trow'); return r && r.textContent.includes('/api/products/42') && !!r.querySelector('.row-tag'); })()`);
  await sleep(500);
  await click(await row("/api/products/42"));
  await need(".j-lit", "false");
  chime();
  await sleep(600);
  await moveTo(await need(".j-lit", "false"));
  await end(1.8);

  // 5. Breakpoint: pause a live response and change it.
  begin("breakpoint", 4);
  await click(await row("/api/cart"), { right: true });
  await sleep(450);
  await click(await need(".menu-item", "Add breakpoint"));
  await sleep(500);
  const sw = await cdp.eval(`(() => { const row = [...document.querySelectorAll('.toggle-row')].find((r) => r.textContent.includes('Pause on request')); const r = row.querySelector('input').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(sw);
  await sleep(600);
  await click(await need(".side-row", apps[0].name));
  await sleep(400);
  await control("__queue", { client: "acme-store", method: "GET", url: "/api/cart" });
  await need(".bp-editor", "Paused at response", 10_000);
  await sleep(900);
  await click(await need(".bp-status input"));
  await selectAll();
  await sleep(250);
  await type("503");
  await sleep(500);
  await click(await need(".modal-foot button", "Execute"));
  await need(".trow", "503", 6000);
  chime();
  await sleep(500);
  await moveTo(await row("503"));
  await end(1.5);

  // 6. Overview.
  begin("overview", 5);
  await navTo("Overview");
  await sleep(1300);
  const bar = await cdp.eval(`(() => { const rs = [...document.querySelectorAll('svg rect[fill="transparent"]')]; const r = rs[Math.floor(rs.length * 0.8)]?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height * 0.55 } : null; })()`);
  if (bar) await moveTo(bar, 800);
  await end(2.5);

  // 7. Outro.
  whoosh();
  await cdp.eval(`__demo.cursor(false); __demo.show("outro")`);
  begin("outro", 6);
  await end(4.6);
  await sleep(400);
} catch (e) {
  failed = e;
} finally {
  await cdp.send("Page.stopScreencast").catch(() => {});
  const last = frames.at(-1);
  timeline.duration = now();
  timeline.frames = frames;
  timeline.vo = vo.map((l, i) => ({ ...l, at: (timeline.scenes.find((s) => s.line === i)?.start ?? 0) + LEAD }));
  fs.writeFileSync(path.join(out, "timeline.json"), JSON.stringify(timeline, null, 2));
  console.log(`${frames.length} frames over ${timeline.duration.toFixed(1)} s (last frame at ${last?.t.toFixed(2)} s)`);
  cdp.close();
}
if (failed) {
  console.error(failed);
  if (process.env.DEMO_KEEP) {
    console.error(`Left running for inspection (CDP port ${CDP_PORT}). Press Ctrl-C to stop.`);
    await new Promise(() => {});
  }
  process.exit(1);
}
process.exit(0);
