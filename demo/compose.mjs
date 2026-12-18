// Turns a recording (demo/out/frames + timeline.json from record.mjs) into demo/out/traffy-demo.mp4:
// 30 fps video from the timestamped frames, the voiceover lines at their scenes, a music bed ducked
// under the voice, and quiet click / whoosh / chime effects at the logged times. Then it measures the
// mix with ebur128 and checks that every scene lasts as long as its line.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ffmpeg, loudness, volume } from "./lib/audio.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "out");
const assets = path.join(here, "assets");
const timeline = JSON.parse(fs.readFileSync(path.join(out, "timeline.json"), "utf8"));
const FPS = 30;
const total = timeline.duration;

// ---------- checks before spending time on encoding ----------

const problems = [];
for (const [i, line] of timeline.vo.entries()) {
  const v = volume(line.file);
  if (!(v.max > -30)) problems.push(`voice line ${i + 1} looks silent (max ${v.max} dB)`);
  const scene = timeline.scenes.find((s) => s.line === i);
  if (scene && line.at + line.duration > scene.end + 0.05)
    problems.push(`scene "${scene.id}" ends ${(line.at + line.duration - scene.end).toFixed(2)} s before its line does`);
}
if (problems.length) {
  console.error("Not composing:\n  " + problems.join("\n  "));
  process.exit(1);
}

// ---------- video: hold each frame until the next one's timestamp ----------

const list = [];
const frames = timeline.frames;
for (let i = 0; i < frames.length; i++) {
  const next = i + 1 < frames.length ? frames[i + 1].t : total;
  list.push(`file '${path.join(out, "frames", frames[i].file)}'`, `duration ${Math.max(0.001, next - frames[i].t).toFixed(4)}`);
}
list.push(`file '${path.join(out, "frames", frames.at(-1).file)}'`);
const listFile = path.join(out, "frames.txt");
fs.writeFileSync(listFile, list.join("\n") + "\n");
const video = path.join(out, "video.mp4");
ffmpeg([
  "-f", "concat", "-safe", "0", "-i", listFile,
  "-vf", `fps=${FPS},scale=1920:1080:flags=lanczos,format=yuv420p`,
  "-t", total.toFixed(3),
  "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-tune", "animation", "-movflags", "+faststart",
  video,
]);

// ---------- audio ----------

const ms = (t) => Math.max(0, Math.round(t * 1000));
const inputs = [];
const filters = [];
const add = (file) => inputs.push("-i", file) && inputs.length / 2 - 1;

// Voice: each line normalised by record.mjs, placed at its scene.
const voiceLabels = timeline.vo.map((line, i) => {
  const n = add(line.file);
  filters.push(`[${n}:a]aformat=sample_rates=48000:channel_layouts=stereo,adelay=${ms(line.at)}|${ms(line.at)},apad=whole_dur=${total.toFixed(3)}[v${i}]`);
  return `[v${i}]`;
});
filters.push(`${voiceLabels.join("")}amix=inputs=${voiceLabels.length}:normalize=0,atrim=0:${total.toFixed(3)},asplit=2[voice][key]`);

// Music: about 10 dB under the voice, ducked further while it speaks, faded in and out.
const music = add(path.join(assets, "music.mp3"));
filters.push(
  `[${music}:a]aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${total.toFixed(3)},asetpts=N/SR/TB,` +
    `loudnorm=I=-27:TP=-3:LRA=11,afade=t=in:d=1.5,afade=t=out:st=${(total - 3).toFixed(3)}:d=3[bed]`,
  `[bed][key]sidechaincompress=threshold=0.03:ratio=4:attack=60:release=600:makeup=1[music]`
);

// Effects: quiet, one input per kind, split to each logged time.
const fx = (kind, times, gainDb) => {
  if (!times.length) return null;
  const n = add(path.join(assets, `${kind}.mp3`));
  const parts = times.map((_, i) => `[${kind}${i}]`);
  filters.push(`[${n}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume=${gainDb}dB,asplit=${times.length}${parts.join("")}`);
  times.forEach((t, i) => filters.push(`[${kind}${i}]adelay=${ms(t)}|${ms(t)}[${kind}d${i}]`));
  filters.push(`${times.map((_, i) => `[${kind}d${i}]`).join("")}amix=inputs=${times.length}:normalize=0[${kind}]`);
  return `[${kind}]`;
};
const effects = [fx("click", timeline.clicks, -22), fx("whoosh", timeline.whooshes, -20), fx("chime", timeline.chimes, -18)].filter(Boolean);

filters.push(
  `[voice][music]${effects.join("")}amix=inputs=${2 + effects.length}:normalize=0:duration=first,` +
    `atrim=0:${total.toFixed(3)},alimiter=limit=0.89:level=false[mix]`
);
const mix = path.join(out, "mix.wav");
ffmpeg([...inputs, "-filter_complex", filters.join(";\n"), "-map", "[mix]", "-ar", "48000", "-c:a", "pcm_s16le", mix]);

// ---------- mux and measure ----------

const final = path.join(out, "traffy-demo.mp4");
ffmpeg(["-i", video, "-i", mix, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", final]);

const report = {
  file: path.relative(process.cwd(), final),
  duration: Number(total.toFixed(2)),
  mix: loudness(mix),
  voice: loudness(path.join(out, "vo", "voice-norm.wav")),
  music: (() => {
    const bed = path.join(out, "music-bed.wav");
    ffmpeg([
      "-i", path.join(assets, "music.mp3"), "-t", total.toFixed(3),
      "-af", "aformat=sample_rates=48000:channel_layouts=stereo,loudnorm=I=-27:TP=-3:LRA=11", bed,
    ]);
    return loudness(bed);
  })(),
  scenes: timeline.scenes.map((s) => ({
    id: s.id,
    start: Number(s.start.toFixed(2)),
    length: Number((s.end - s.start).toFixed(2)),
    voice: s.line === undefined ? null : Number(timeline.vo[s.line].duration.toFixed(2)),
  })),
};
fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
