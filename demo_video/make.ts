/**
 * Builds the demo video from video/storyboard.ts:
 *
 *   1. voice    each scene's narration becomes an audio clip (cached; only changed lines are re-made)
 *   2. record   the real app is driven in headless Chrome, scene by scene, timed to those clips
 *   3. assemble ffmpeg joins the frames and the narration into video/out/photoGRAPH-demo.mp4 (+ .srt captions)
 *
 *   npm run video                      the whole thing
 *   npm run video -- --draft           free macOS voice and a fast encode, for checking timing
 *   npm run video -- --scenes how,cypher   only some scenes (earlier ones are fast-forwarded off camera)
 *   npm run video -- --lib album1      another library
 *   npm run video -- --mix-only        re-encode the last recording (e.g. after changing the music)
 *
 * Other flags: --url <running app>, --port <n>, --snapshot (record from a private copy of the store),
 * --no-build (skip rebuilding the web UI), --keep-frames, --out <file>, --music [file] / --no-music,
 * --voice <name>, --model <OpenRouter text-to-speech model>.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { parseArgs } from "../src/args.js";
import { loadEnv } from "../src/env.js";
import { concatList, Recorder, type Frame } from "./lib/recorder.js";
import { startApp } from "./lib/server.js";
import { installOverlay, Stage, type LibraryInfo } from "./lib/stage.js";
import { ffmpeg } from "./lib/tools.js";
import { speak, type Clip } from "./lib/voice.js";
import { config, opening, scenes as allScenes, type Ctx, type Scene } from "./storyboard.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, ".cache");
const OUT = join(HERE, "out");
const { flags } = parseArgs(process.argv.slice(2));
const draft = flags.draft === "true";
// drafts and partial runs get their own files, so they never replace the finished video
const outFile = resolve(flags.out ?? join(OUT, `photoGRAPH-demo${flags.scenes ? "-part" : ""}${draft ? "-draft" : ""}.mp4`));
const libraryId = flags.lib ?? config.library;

interface Timeline {
  duration: number;
  frames: Frame[];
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

/** Chrome at a device scale, so the screencast comes out at the output size with a comfortably large UI. */
async function openBrowser(url: string): Promise<{ browser: Browser; page: Page }> {
  const { width, height } = config.viewport;
  const scale = config.output.width / width;
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: [`--force-device-scale-factor=${scale}`, `--window-size=${width},${height + 90}`, "--hide-scrollbars", "--force-color-profile=srgb"],
  });
  const ctx = await browser.newContext({ viewport: null });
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
  try {
    const only = flags.scenes ? new Set(flags.scenes.split(",")) : null;
    const rec = new Recorder(page, join(CACHE, "frames"), config.output);
    const stage = new Stage(page, ctx.lib, () => rec.now(), url);
    const timeline: Timeline = { duration: 0, frames: [], scenes: [] };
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
      await page.waitForTimeout(Math.max(0, (end - rec.now()) * 1000));
      timeline.scenes.push({ id: scene.id, text: stage.text, start, voiceAt: start + lead, voiceDur: clip.duration, wav: clip.wav, end: rec.now() });
    }
    const done = await rec.stop();
    timeline.frames = done.frames;
    timeline.duration = done.duration;
    return timeline;
  } catch (e) {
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

function assemble(t: Timeline): void {
  const frames = join(CACHE, "frames");
  writeFileSync(join(frames, "frames.txt"), concatList(t.frames, t.duration));
  const { width, height, fps } = config.output;
  const args = ["-f", "concat", "-safe", "0", "-i", join(frames, "frames.txt")];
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
  filters.push(
    `[0:v]fps=${fps},scale=${width}:${height}:flags=lanczos:in_range=full:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p,` +
      `fade=t=in:d=0.4,fade=t=out:st=${Math.max(0, t.duration - 0.6).toFixed(2)}:d=0.6[vout]`,
  );
  mkdirSync(dirname(outFile), { recursive: true });
  ffmpeg([
    ...args,
    "-filter_complex", filters.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-t", t.duration.toFixed(3),
    "-c:v", "libx264", "-preset", draft ? "veryfast" : "slow", "-crf", draft ? "24" : "17",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
    outFile,
  ]);
  writeFileSync(outFile.replace(/\.mp4$/, ".srt"), captions(t));
}

async function main(): Promise<void> {
  loadEnv();
  mkdirSync(CACHE, { recursive: true });
  const timelineFile = join(CACHE, "timeline.json");

  if (flags["mix-only"] === "true") {
    if (!existsSync(timelineFile) || !existsSync(join(CACHE, "frames", "f000000.jpg"))) throw new Error("No recording to re-mix: frames are deleted after each run unless you pass --keep-frames. Run `npm run video -- --keep-frames` first.");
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
    log(`  ${t.frames.length} frames, ${t.duration.toFixed(1)}s`);
    log("Assembling…");
    assemble(t);
    if (flags["keep-frames"] !== "true" && !draft) rmSync(join(CACHE, "frames"), { recursive: true, force: true });
    report(t);
  } finally {
    app.stop();
  }
}

function report(t: Timeline): void {
  const m = Math.floor(t.duration / 60);
  log(`\n${outFile}\n  ${m}:${String(Math.round(t.duration % 60)).padStart(2, "0")} long, captions in ${outFile.replace(/\.mp4$/, ".srt")}`);
  for (const sc of t.scenes) log(`  ${stamp(sc.start).slice(3, 8)}  ${sc.id}`);
  if (!flags.scenes && (t.duration > 120 || t.duration < 60)) log(`\n  Note: the target is 1 to 2 minutes; this is ${t.duration.toFixed(0)}s.`);
}

main().catch((e) => {
  console.error(`\n${(e as Error).message}`);
  process.exit(1);
});
