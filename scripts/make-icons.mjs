// Renders Traffy's app icon and logo from assets/logo-source.png (black mark on white). No dependencies.
// The tile matches Lokal's (scripts/make-icons.mjs there): near-black rounded square, lighter at the top,
// faint edge, white glyph. The arrows are cut-outs, so they show the tile through the mark.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";

const root = join(import.meta.dirname, "..");

// ---------- PNG in ----------

function readPng(file) {
  const b = readFileSync(file);
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  const depth = b[24];
  const color = b[25];
  if (depth !== 8 || (color !== 2 && color !== 6) || b[28] !== 0) throw new Error("expected an 8-bit RGB(A), non-interlaced PNG");
  const bpp = color === 6 ? 4 : 3;
  const idat = [];
  for (let o = 8; o < b.length; ) {
    const len = b.readUInt32BE(o);
    if (b.toString("ascii", o + 4, o + 8) === "IDAT") idat.push(b.subarray(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0;
      const up = y > 0 ? px[(y - 1) * stride + x] : 0;
      const ul = y > 0 && x >= bpp ? px[(y - 1) * stride + x - bpp] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += up;
      else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) {
        const p = a + up - ul;
        const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - ul);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? up : ul;
      }
      px[y * stride + x] = v & 255;
    }
  }
  // Coverage = darkness. Clip the paper's faint noise and the ink's grain.
  const cov = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const o = i * bpp;
    const lum = (0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2]) / 255;
    cov[i] = Math.max(0, Math.min(1, (1 - lum - 0.06) / 0.88));
  }
  return { width, height, cov };
}

// ---------- PNG out (same writer as Lokal's) ----------

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function write(rel, data) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}

// ---------- the mark ----------

const src = readPng(join(root, "assets/logo-source.png"));
let minX = src.width, minY = src.height, maxX = 0, maxY = 0;
for (let y = 0; y < src.height; y++)
  for (let x = 0; x < src.width; x++)
    if (src.cov[y * src.width + x] > 0.5) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x + 1);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y + 1);
    }
const markW = maxX - minX;
const markH = maxY - minY;
const aspect = markW / markH;

function sampleSrc(sx, sy) {
  const x = Math.floor(sx), y = Math.floor(sy);
  if (x < 0 || y < 0 || x >= src.width || y >= src.height) return 0;
  return src.cov[y * src.width + x];
}

/** Coverage of the mark at unit coords (u, v) ∈ [0,1]² of its bounding box, box-filtered over a footprint. */
function mark(u, v, footprintU, footprintV) {
  const n = 4;
  let sum = 0;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const uu = u + ((i + 0.5) / n - 0.5) * footprintU;
      const vv = v + ((j + 0.5) / n - 0.5) * footprintV;
      sum += sampleSrc(minX + uu * markW, minY + vv * markH);
    }
  return sum / (n * n);
}

const mix = (a, b, t) => a + (b - a) * t;
const cover = (d, size) => Math.max(0, Math.min(1, 0.5 - d * size));
const sdBox = (x, y, cx, cy, h, r) => {
  const qx = Math.abs(x - cx) - h + r, qy = Math.abs(y - cy) - h + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};

/** App icon: Lokal's tile with the white mark. `markWidth` is the mark's width as a share of the canvas. */
function icon(size, { inset = 0.1, markWidth = 0.56 } = {}) {
  const buf = Buffer.alloc(size * size * 4);
  const w = markWidth;
  const h = w / aspect;
  const left = 0.5 - w / 2;
  const top = 0.5 - h / 2;
  for (let py = 0; py < size; py++)
    for (let px = 0; px < size; px++) {
      const x = (px + 0.5) / size, y = (py + 0.5) / size;
      const half = 0.5 - inset;
      const d = sdBox(x, y, 0.5, 0.5, half, half * 0.45);
      const t = Math.max(0, Math.min(1, (y - inset) / (1 - 2 * inset)));
      const base = mix(26, 10, t);
      const edge = Math.max(0, Math.min(1, cover(d, size) - cover(d + 0.006, size))) * 0.12;
      const bg = base + (255 - base) * edge;
      const a = cover(d, size);
      const u = (x - left) / w, v = (y - top) / h;
      const g = u >= -0.01 && u <= 1.01 && v >= -0.01 && v <= 1.01 ? mark(u, v, 1 / size / w, 1 / size / h) : 0;
      const outA = g + a * (1 - g);
      const c = outA > 0 ? (255 * g + bg * a * (1 - g)) / outA : 0;
      const i = (py * size + px) * 4;
      buf[i] = buf[i + 1] = buf[i + 2] = Math.round(c);
      buf[i + 3] = Math.round(outA * 255);
    }
  return png(size, size, buf);
}

/** The bare mark, tightly cropped, in one colour on transparent (for the sidebar brand). */
function logo(height, rgb) {
  const width = Math.round(height * aspect);
  const buf = Buffer.alloc(width * height * 4);
  for (let py = 0; py < height; py++)
    for (let px = 0; px < width; px++) {
      const g = mark((px + 0.5) / width, (py + 0.5) / height, 1 / width, 1 / height);
      const i = (py * width + px) * 4;
      buf[i] = rgb[0];
      buf[i + 1] = rgb[1];
      buf[i + 2] = rgb[2];
      buf[i + 3] = Math.round(g * 255);
    }
  return png(width, height, buf);
}

write("resources/icon.png", icon(1024));
write("src/renderer/src/icon.png", icon(128));
write("src/renderer/src/logo.png", logo(64, [237, 237, 237]));
console.log(`mark ${markW}×${markH}px (aspect ${aspect.toFixed(3)}); icons written`);
