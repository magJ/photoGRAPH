/**
 * Builds the demo video from demo_video/storyboard.ts:
 *
 *   1. voice    each scene's narration becomes an audio clip (cached; only changed lines are re-made)
 *   2. record   the real app is driven in headless Chrome, scene by scene, timed to those clips, and captured
 *               frame by frame as lossless PNGs (4K, 30 fps by default; see lib/recorder.ts)
 *   3. assemble ffmpeg encodes the frames (HEVC or AV1) and mixes the narration into
 *               demo_video/out/photoGRAPH-demo.mp4 (+ .srt captions)
 *
 *   npm run video                      the whole thing
 *   npm run video -- --draft           free macOS voice, 1080p 30 fps, fast H.264 encode: for checking timing
 *   npm run video -- --scenes how,cypher   only some scenes (earlier ones are fast-forwarded off camera)
 *   npm run video -- --lib album1      another library
 *   npm run video -- --codec av1       AV1 instead of HEVC
 *   npm run video -- --phone           also a 1080p copy under 28 MB, small enough to send to a phone
 *   npm run video -- --mix-only        re-encode the last recording (needs --keep-capture on that run)
 *
 * Other flags: --url <running app>, --port <n>, --snapshot (record from a private copy of the store),
 * --no-build (skip rebuilding the web UI), --keep-capture, --out <file>, --music [file] / --no-music,
 * --voice <name>, --model <OpenRouter text-to-speech model>.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { parseArgs } from "../src/args.js";
import { loadEnv } from "../src/env.js";
import { animationStepper, Recorder } from "./lib/recorder.js";
import { startApp } from "./lib/server.js";
import { installOverlay, Stage, type LibraryInfo } from "./lib/stage.js";
import { FFPROBE, ffmpeg } from "./lib/tools.js";
import { speak, type Clip } from "./lib/voice.js";
import { config, opening, scenes as allScenes, type Ctx, type Scene } from "./storyboard.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, ".cache");
const OUT = join(HERE, "out");
const { flags } = parseArgs(process.argv.slice(2));
const draft = flags.draft === "true";
const size = draft ? config.draft : config.output;
const codec = draft ? "h264" : ((flags.codec ?? config.output.codec) as "hevc" | "av1");
if (!["h264", "hevc", "av1"].includes(codec)) throw new Error(`--codec: "hevc" or "av1", not "${codec}"`);
const CAPTURE = join(CACHE, "capture.mkv");
// drafts and partial runs get their own files, so they never replace the finished video
const outFile = resolve(flags.out ?? join(OUT, `photoGRAPH-demo${flags.scenes ? "-part" : ""}${draft ? "-draft" : ""}.mp4`));
const libraryId = flags.lib ?? config.library;

interface Timeline {
  duration: number;
  frames: number;
  fps: number;
  scenes: { id: string; text: string; start: number; voiceAt: number; voiceDur: number; wav: string; end: number }[];
}

const log = (s: string) => console.log(s);
const spoken = (text: string) => Object.entries(config.pronounce).reduce((t, [from, to]) => t.split(from).join(to), text);

async function context(url: string): Promise<Ctx> {
  const j = async <T>(path: string): Promise<T> => (await fetch(`${url}${path}`)).json() as Promise<T>;
  const libs = await j<LibraryInfo[]>("/api/libraries");
  const lib = libs.find((l) => l.id === libraryId);
  if (!lib) throw new Error(`No library "${libraryId}". Available: ${libs.map((l) => l.id).join(", ")}`);
  const queries = await j<{ name: string; defaults: Record<string, unknown> }[]>(`/api/queries?library=${libraryId}`);
  const def = (name: string) => queries.find((q) => q.name === name)?.defaults ?? {};
  const demo = await j<{ id: string | null }>(`/api/demo-photo?library=${libraryId}`).catch(() => ({ id: null }));
  const examples = JSON.parse(readFileSync(join(HERE, "..", "web", "src", "ask-examples.json"), "utf8")) as Record<string, string[]>;
  return {
    lib,
    person: String(def("present-not-pictured").person ?? "someone"),
    first: String(def("present-not-pictured").person ?? "someone").split(" ")[0],
    pair: [String(def("how-connected").personA ?? ""), String(def("how-connected").personB ?? "")],
    demoPhoto: demo.id,
    askExamples: examples[libraryId] ?? [],
  };
}

/** Chrome at a device scale, so screenshots come out at the output size with a comfortably large UI. */
async function openBrowser(url: string): Promise<{ browser: Browser; page: Page }> {
  const { width, height } = config.viewport;
  const scale = size.width / width;
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    // no smooth scrolling: it animates on Chrome's own clock, which the recorder can't step
    args: [`--force-device-scale-factor=${scale}`, `--window-size=${width},${height + 90}`, "--hide-scrollbars", "--force-color-profile=srgb", "--disable-smooth-scrolling"],
  });
  const ctx = await browser.newContext({ viewport: null });
  // a controllable clock (Date, timers, animation frames); it runs normally until the recorder pauses it
  await ctx.clock.install();
  await ctx.addInitScript(
    ([lib]) => {
      localStorage.setItem("photograph.library", lib);
      localStorage.setItem("photograph.dock", "min");
      localStorage.setItem("photograph.intro", "seen");
    },
    [libraryId] as const,
  );
  // tsx (esbuild) wraps named inner functions in a __name() helper that doesn't exist in the page
  await ctx.addInitScript({ content: "globalThis.__name = (f) => f;" });
  await ctx.addInitScript(installOverlay);
  await ctx.addInitScript(animationStepper);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => log(`  [page error] ${e.message.slice(0, 200)}`));
  // the window includes browser chrome even when headless: size it so the page itself is exactly the viewport
  const cdp = await ctx.newCDPSession(page);
  const { windowId } = await cdp.send("Browser.getWindowForTarget");
  for (let i = 0; i < 3; i++) {
    const inner = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    if (inner.w === width && inner.h === height) break;
    const { bounds } = await cdp.send("Browser.getWindowForTarget");
    await cdp.send("Browser.setWindowBounds", { windowId, bounds: { width: (bounds.width ?? width) + width - inner.w, height: (bounds.height ?? height) + height - inner.h } });
    await page.waitForTimeout(150);
  }
  await cdp.detach();
  await page.goto(`${url}/#/library`, { waitUntil: "networkidle" });
  return { browser, page };
}

async function record(url: string, ctx: Ctx, scenes: Scene[], texts: Map<string, string>, clips: Map<string, Clip>): Promise<Timeline> {
  const { browser, page } = await openBrowser(url);
  const rec = new Recorder(page, CAPTURE, size.fps);
  try {
    const only = flags.scenes ? new Set(flags.scenes.split(",")) : null;
    const stage = new Stage(page, ctx.lib, rec, url);
    const timeline: Timeline = { duration: 0, frames: 0, fps: size.fps, scenes: [] };
    const first = only ? scenes.findIndex((s) => only.has(s.id)) : 0;
    if (first < 0) throw new Error(`--scenes: none of ${[...only!].join(", ")} exist. Scenes: ${scenes.map((s) => s.id).join(", ")}`);
    if (first === 0) await opening(stage);
    let recording = false;
    for (const [i, scene] of scenes.entries()) {
      const wanted = !only || only.has(scene.id);
      if (!wanted && i > first && recording) break; // nothing after the last wanted scene is needed
      if (wanted && !recording) {
        await page.waitForTimeout(400);
        await rec.start();
        recording = true;
      }
      const clip = clips.get(scene.id)!;
      const lead = scene.lead ?? 0.3;
      const start = rec.now();
      stage.sceneStart = start;
      stage.voiceLead = lead;
      // scenes before the first wanted one still run, so the app is in the right state, but without waiting for narration
      stage.voiceDur = wanted ? clip.duration : 0;
      stage.text = texts.get(scene.id)!;
      log(`  ${wanted ? "●" : "○"} ${scene.id.padEnd(10)} ${wanted ? `${clip.duration.toFixed(1)}s` : "(off camera)"}`);
      await scene.run(stage, ctx);
      if (!wanted) continue;
      const voiceEnd = start + lead + clip.duration;
      const end = Math.max(rec.now(), voiceEnd) + (scene.tail ?? 0.5);
      await stage.wait(Math.max(0, (end - rec.now()) * 1000));
      timeline.scenes.push({ id: scene.id, text: stage.text, start, voiceAt: start + lead, voiceDur: clip.duration, wav: clip.wav, end: rec.now() });
      log(`      ${rec.frames} frames, ${rec.msPerFrame.toFixed(0)} ms per screenshot`);
    }
    const done = await rec.stop();
    timeline.frames = done.frames;
    timeline.duration = done.duration;
    return timeline;
  } catch (e) {
    rec.abort();
    // what the page looked like when a scene failed
    await page.screenshot({ path: join(CACHE, "failed.png") }).catch(() => {});
    (e as Error).message += `\n(screenshot of the page at that moment: ${join(CACHE, "failed.png")})`;
    throw e;
  } finally {
    await browser.close();
  }
}

const stamp = (t: number) => {
  const ms = Math.round(t * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

/** Captions: each scene's text split at sentence and clause ends, timed by share of characters. */
function captions(t: Timeline): string {
  const out: string[] = [];
  let n = 1;
  for (const sc of t.scenes) {
    const parts = sc.text.match(/[^.?!:]+[.?!:]+|[^.?!:]+$/g)?.map((x) => x.trim()).filter(Boolean) ?? [sc.text];
    const total = parts.reduce((s, p) => s + p.length, 0);
    let at = sc.voiceAt;
    for (const p of parts) {
      const d = (p.length / total) * sc.voiceDur;
      out.push(`${n++}\n${stamp(at)} --> ${stamp(at + d - 0.05)}\n${p}\n`);
      at += d;
    }
  }
  return out.join("\n");
}

/** The colour labels written into the video: the frames are sRGB, converted to limited-range BT.709 YUV. */
function colourFilter(pixFmt: string): string {
  const trc = config.colorTransfer === "srgb" ? "iec61966-2-1" : "bt709";
  return (
    `scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=${pixFmt},` +
    `setparams=range=tv:color_primaries=bt709:color_trc=${trc}:colorspace=bt709`
  );
}

function encoderArgs(c: typeof codec): { pix: string; args: string[] } {
  if (c === "h264") return { pix: "yuv420p", args: ["-c:v", "libx264", "-preset", "veryfast", "-crf", "22"] };
  if (c === "av1")
    // scm=1: screen-content tools (palette, intra block copy), which suit a UI recording
    return { pix: "yuv420p10le", args: ["-c:v", "libsvtav1", "-preset", "5", "-crf", String(config.output.crf.av1), "-svtav1-params", "tune=0:scm=1"] };
  // hvc1 so Apple players accept it
  return {
    pix: "yuv420p10le",
    args: ["-c:v", "libx265", "-preset", "slow", "-crf", String(config.output.crf.hevc), "-profile:v", "main10", "-tag:v", "hvc1", "-x265-params", "log-level=error:aq-mode=3"],
  };
}

function assemble(t: Timeline): void {
  const args = ["-i", CAPTURE];
  const filters: string[] = [];
  const mixIn: string[] = [];
  t.scenes.forEach((sc, i) => {
    args.push("-i", sc.wav);
    filters.push(`[${i + 1}:a]adelay=${Math.round(sc.voiceAt * 1000)}:all=1[v${i}]`);
    mixIn.push(`[v${i}]`);
  });
  filters.push(`${mixIn.join("")}amix=inputs=${mixIn.length}:normalize=0:dropout_transition=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[voice]`);
  // --music [file] turns the bed on, --no-music turns it off; otherwise storyboard.ts decides
  const wantMusic = flags["no-music"] === "true" ? false : flags.music ? true : config.music.use;
  const music = flags.music && flags.music !== "true" ? resolve(flags.music) : join(HERE, config.music.file);
  if (wantMusic && !existsSync(music)) throw new Error(`No music file at ${music}. Generate one with \`npm run video:music\`, or pass --music <file>.`);
  if (wantMusic) {
    args.push("-stream_loop", "-1", "-i", music);
    const m = t.scenes.length + 1;
    const fadeOut = 2.5;
    filters.push(
      `[${m}:a]aresample=48000,loudnorm=I=${config.music.lufs}:TP=-8:LRA=7,afade=t=in:d=1.2,afade=t=out:st=${Math.max(0, t.duration - fadeOut).toFixed(2)}:d=${fadeOut}[bed]`,
    );
    filters.push(`[voice]apad[vp];[vp][bed]amix=inputs=2:normalize=0:duration=first[aout]`);
    log(`  music: ${music}`);
  } else {
    filters.push(`[voice]apad[aout]`);
  }
  const enc = encoderArgs(codec);
  filters.push(`[0:v]${colourFilter(enc.pix)},fade=t=in:d=0.4,fade=t=out:st=${Math.max(0, t.duration - 0.6).toFixed(2)}:d=0.6[vout]`);
  mkdirSync(dirname(outFile), { recursive: true });
  log(`  ${codec.toUpperCase()}, ${t.frames} frames…`);
  const t0 = Date.now();
  ffmpeg([
    ...args,
    "-filter_complex", filters.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-t", t.duration.toFixed(3),
    ...enc.args,
    "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
    outFile,
  ]);
  log(`  encoded in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  writeFileSync(outFile.replace(/\.mp4$/, ".srt"), captions(t));
  if (flags.phone === "true") phoneCopy(t);
}

/** A 1080p copy under 28 MB (HEVC), from the finished video, for sending to a phone. */
function phoneCopy(t: Timeline): void {
  const file = outFile.replace(/\.mp4$/, "-phone.mp4");
  const audioK = 128;
  const videoK = Math.floor((28e6 * 8) / t.duration / 1000 - audioK - 40);
  ffmpeg([
    "-i", outFile,
    "-vf", `scale=1920:1080:flags=lanczos,${colourFilter("yuv420p10le")}`,
    "-c:v", "libx265", "-preset", "medium", "-b:v", `${videoK}k`, "-maxrate", `${Math.round(videoK * 2)}k`, "-bufsize", `${videoK * 4}k`,
    "-profile:v", "main10", "-tag:v", "hvc1", "-x265-params", "log-level=error",
    "-c:a", "aac", "-b:a", `${audioK}k`, "-movflags", "+faststart",
    file,
  ]);
  log(`  phone copy: ${file} (${(statSync(file).size / 1e6).toFixed(1)} MB)`);
}

/** The colour labels and format of a finished file, to confirm they came out as intended. */
function describe(file: string): string {
  try {
    return execFileSync(FFPROBE, ["-v", "error", "-select_streams", "v", "-show_entries", "stream=codec_name,width,height,avg_frame_rate,pix_fmt,color_range,color_space,color_transfer,color_primaries", "-of", "compact=p=0:nk=0", file]).toString().trim();
  } catch {
    return "";
  }
}

async function main(): Promise<void> {
  loadEnv();
  mkdirSync(CACHE, { recursive: true });
  const timelineFile = join(CACHE, "timeline.json");

  if (flags["mix-only"] === "true") {
    if (!existsSync(timelineFile) || !existsSync(CAPTURE)) throw new Error("No recording to re-mix: the capture is deleted after each run unless you pass --keep-capture. Run `npm run video -- --keep-capture` first.");
    const t = JSON.parse(readFileSync(timelineFile, "utf8")) as Timeline;
    log("Assembling the last recording…");
    assemble(t);
    return report(t);
  }

  if (!flags.url && flags["no-build"] !== "true") {
    log("Building the web UI…");
    execFileSync("npm", ["run", "build-web", "--silent"], { stdio: ["ignore", "ignore", "inherit"] });
  }
  log("Starting the app…");
  const app = await startApp({ url: flags.url, port: Number(flags.port ?? 8791), store: process.env.PHOTOGRAPH_STORE ?? join("data", "photograph"), snapshot: flags.snapshot === "true", cacheDir: CACHE });
  try {
    const ctx = await context(app.url);
    log(`Library: ${ctx.lib.name} (${ctx.lib.photos} photos)`);

    const voice = { ...config.voice, provider: draft ? ("say" as const) : config.voice.provider, ...(flags.voice ? { voice: flags.voice } : {}), ...(flags.model ? { model: flags.model } : {}) };
    log(`Voice: ${voice.provider === "say" ? `macOS "${voice.sayVoice}" (draft)` : `${voice.model}, ${voice.voice}`}`);
    if (voice.provider !== "say" && voice.model.startsWith("google/") && voice.format !== "wav") throw new Error("Gemini voices only return wav: set voice.format to \"wav\" in storyboard.ts");
    const texts = new Map<string, string>();
    const clips = new Map<string, Clip>();
    let fresh = 0;
    for (const sc of allScenes) {
      const text = typeof sc.say === "function" ? sc.say(ctx) : sc.say;
      texts.set(sc.id, text);
      const v = sc.direction && voice.instructions ? { ...voice, instructions: `${voice.instructions} ${sc.direction}` } : voice;
      const clip = await speak(spoken(text), v, join(CACHE, "voice"), sc.take);
      clips.set(sc.id, clip);
      if (!clip.cached) fresh += text.length;
    }
    const total = [...clips.values()].reduce((s, c) => s + c.duration, 0);
    log(`  ${clips.size} lines, ${total.toFixed(1)}s of narration${fresh && voice.provider !== "say" ? `, ${fresh} new characters (about $${(fresh * voice.usdPerChar).toFixed(2)})` : " (all cached)"}`);

    log("Recording…");
    const t = await record(app.url, ctx, allScenes, texts, clips);
    writeFileSync(timelineFile, JSON.stringify(t));
    log(`  ${t.frames} frames (${size.width}x${size.height}, ${size.fps} fps), ${t.duration.toFixed(1)}s, capture ${(statSync(CAPTURE).size / 1e9).toFixed(2)} GB`);
    log("Assembling…");
    assemble(t);
    if (flags["keep-capture"] !== "true" && flags["keep-frames"] !== "true") rmSync(CAPTURE, { force: true });
    report(t);
  } finally {
    app.stop();
  }
}

function report(t: Timeline): void {
  const m = Math.floor(t.duration / 60);
  log(`\n${outFile}\n  ${m}:${String(Math.round(t.duration % 60)).padStart(2, "0")} long, ${(statSync(outFile).size / 1e6).toFixed(1)} MB, captions in ${outFile.replace(/\.mp4$/, ".srt")}`);
  log(`  ${describe(outFile)}`);
  for (const sc of t.scenes) log(`  ${stamp(sc.start).slice(3, 8)}  ${sc.id}`);
  if (!flags.scenes && (t.duration > 120 || t.duration < 60)) log(`\n  Note: the target is 1 to 2 minutes; this is ${t.duration.toFixed(0)}s.`);
}

main().catch((e) => {
  console.error(`\n${(e as Error).message}`);
  process.exit(1);
});
