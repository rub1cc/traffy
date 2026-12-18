// Builds the demo's sample apps. Each runs demo/sample/client.mjs on a copy of the Node binary, so
// Traffy sees a separate app. On macOS the copy sits in a small .app bundle with its own name and
// icon (Traffy reads both from the bundle); elsewhere the executable's file name is the app's name.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";

export const SAMPLE_APPS = [
  { id: "acme-store", name: "Acme Store", bundleId: "com.example.acme-store", top: [255, 167, 88], bottom: [240, 98, 62], glyph: "bag" },
  { id: "acme-worker", name: "Acme Worker", bundleId: "com.example.acme-worker", top: [110, 196, 255], bottom: [58, 112, 240], glyph: "sync" },
];

/** Returns [{ id, name, exe }] ready to spawn, building whatever is missing under `dir`. */
export function buildSampleApps(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return SAMPLE_APPS.map((app) => {
    if (process.platform !== "darwin") {
      const exe = path.join(dir, app.id + (process.platform === "win32" ? ".exe" : ""));
      copyIfChanged(process.execPath, exe);
      return { ...app, exe };
    }
    const bundle = path.join(dir, `${app.name}.app`);
    const exe = path.join(bundle, "Contents", "MacOS", app.id);
    const icns = path.join(bundle, "Contents", "Resources", "app.icns");
    copyIfChanged(process.execPath, exe);
    fs.writeFileSync(path.join(bundle, "Contents", "Info.plist"), plist(app));
    if (!fs.existsSync(icns)) makeIcns(app, icns);
    return { ...app, exe };
  });
}

function copyIfChanged(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (!fs.existsSync(dest) || fs.statSync(dest).size !== fs.statSync(src).size) fs.copyFileSync(src, dest);
  fs.chmodSync(dest, 0o755);
}

const plist = (app) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>${app.name}</string>
  <key>CFBundleDisplayName</key><string>${app.name}</string>
  <key>CFBundleIdentifier</key><string>${app.bundleId}</string>
  <key>CFBundleExecutable</key><string>${app.id}</string>
  <key>CFBundleIconFile</key><string>app</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>2.3.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
`;

// ---------- icon: macOS-style rounded tile with a white glyph ----------

function makeIcns(app, file) {
  const set = file.replace(/\.icns$/, ".iconset");
  fs.mkdirSync(set, { recursive: true });
  for (const [size, names] of [
    [16, ["icon_16x16.png"]],
    [32, ["icon_16x16@2x.png", "icon_32x32.png"]],
    [64, ["icon_32x32@2x.png"]],
    [128, ["icon_128x128.png"]],
    [256, ["icon_128x128@2x.png", "icon_256x256.png"]],
    [512, ["icon_256x256@2x.png", "icon_512x512.png"]],
  ]) {
    const png = render(app, size);
    for (const n of names) fs.writeFileSync(path.join(set, n), png);
  }
  execFileSync("iconutil", ["-c", "icns", set, "-o", file]);
  fs.rmSync(set, { recursive: true, force: true });
}

// Signed distance helpers, in units of the icon's size (0..1).
const roundRect = (x, y, cx, cy, hw, hh, r) => {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const ring = (x, y, cx, cy, r, w) => Math.abs(Math.hypot(x - cx, y - cy) - r) - w / 2;

function glyph(kind, x, y) {
  if (kind === "bag") {
    const body = roundRect(x, y, 0.5, 0.58, 0.2, 0.16, 0.035);
    const handle = Math.max(ring(x, y, 0.5, 0.42, 0.085, 0.04), y - 0.42);
    return Math.min(body, handle);
  }
  // Two arcs with arrowheads: a sync mark.
  const a = Math.atan2(y - 0.5, x - 0.5);
  const arcs = Math.max(ring(x, y, 0.5, 0.5, 0.17, 0.05), -Math.min(Math.abs(a - 0.35), Math.abs(a + Math.PI - 0.35)) + 0.38);
  const head = (hx, hy, dir) => {
    const u = (x - hx) * dir, v = (y - hy) * dir;
    return Math.max(-v - 0.0, v - 0.075 + Math.abs(u) * 1.1, Math.abs(u) - 0.075);
  };
  return Math.min(arcs, head(0.67, 0.44, 1), head(0.33, 0.56, -1));
}

function render(app, size) {
  const px = Buffer.alloc(size * size * 4);
  const aa = 1.2 / size;
  for (let j = 0; j < size; j++)
    for (let i = 0; i < size; i++) {
      const x = (i + 0.5) / size, y = (j + 0.5) / size;
      // macOS icon grid: 824/1024 tile, 185/1024 corner radius.
      const tile = Math.min(1, Math.max(0, 0.5 - roundRect(x, y, 0.5, 0.5, 0.4023, 0.4023, 0.1807) / aa));
      const mark = Math.min(1, Math.max(0, 0.5 - glyph(app.glyph, x, y) / aa));
      const t = Math.min(1, Math.max(0, (y - 0.1) / 0.8));
      const o = (j * size + i) * 4;
      for (let c = 0; c < 3; c++) {
        const bg = app.top[c] + (app.bottom[c] - app.top[c]) * t;
        px[o + c] = Math.round(bg + (255 - bg) * mark);
      }
      px[o + 3] = Math.round(255 * tile);
    }
  return png(size, size, px);
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(type, data) {
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let c = 0xffffffff;
  for (const b of td) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  td.copy(out, 4);
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, 8 + data.length);
  return out;
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
