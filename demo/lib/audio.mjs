// Audio helpers shared by the recorder and the composer (ffmpeg on PATH).
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const ffmpeg = (args) => execFileSync("ffmpeg", ["-hide_banner", "-y", ...args], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });
/** Runs ffmpeg for analysis and returns what it printed to stderr. */
const analyse = (args) => spawnSync("ffmpeg", ["-hide_banner", "-nostats", ...args], { encoding: "utf8", maxBuffer: 64 << 20 }).stderr;

export const duration = (file) =>
  Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" }).trim());

/** Integrated loudness (LUFS), true peak (dBTP) and loudness range of a file. */
export function loudness(file) {
  const out = analyse(["-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const tail = out.slice(out.lastIndexOf("Summary:"));
  const num = (re) => Number(re.exec(tail)?.[1]);
  return { lufs: num(/I:\s+(-?[\d.]+) LUFS/), truePeak: num(/Peak:\s+(-?[\d.]+) dBFS/), lra: num(/LRA:\s+(-?[\d.]+) LU/) };
}

/** Mean and max volume (dB) of a file. */
export function volume(file) {
  const out = analyse(["-i", file, "-af", "volumedetect", "-f", "null", "-"]);
  return { mean: Number(/mean_volume: (-?[\d.]+) dB/.exec(out)?.[1]), max: Number(/max_volume: (-?[\d.]+) dB/.exec(out)?.[1]) };
}

/**
 * Splits the one-take voiceover into its lines at the long pauses between them and returns
 * [{file, duration}] in order. Throws if the number of lines doesn't match.
 */
export function splitVoice(src, outDir, expected) {
  fs.mkdirSync(outDir, { recursive: true });
  const total = duration(src);
  const out = analyse(["-i", src, "-af", "silencedetect=noise=-40dB:d=0.9", "-f", "null", "-"]);
  const starts = [...out.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...out.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  const gaps = starts.map((s, i) => [s, ends[i] ?? total]).filter(([s, e]) => s > 0.05 && e < total - 0.05);
  const bounds = [];
  let from = 0;
  for (const [s, e] of gaps) {
    bounds.push([from, s]);
    from = e;
  }
  bounds.push([from, total]);
  if (bounds.length !== expected) throw new Error(`Voiceover split into ${bounds.length} lines, expected ${expected}.`);
  return bounds.map(([s, e], i) => {
    const file = path.join(outDir, `line-${i + 1}.wav`);
    const a = Math.max(0, s - 0.06);
    const b = Math.min(total, e + 0.12);
    ffmpeg(["-i", src, "-ss", a.toFixed(3), "-to", b.toFixed(3), "-ar", "48000", "-ac", "2", file]);
    return { file, duration: b - a };
  });
}
