/**
 * Records a page frame by frame instead of in real time, so the video can be 4K at a steady frame rate with lossless frames,
 * however long each frame takes to capture.
 *
 * While recording, the page's clock is paused (Playwright's clock: Date, timers, requestAnimationFrame,
 * performance.now) and so are its CSS transitions and animations. Each step moves both forward by exactly one
 * frame, then takes a PNG screenshot and pipes it into ffmpeg, which stores it losslessly in .cache/capture.mkv.
 * Video time is therefore "frames / fps", and nothing depends on how fast the machine is.
 *
 * Before start() (e.g. scenes fast-forwarded off camera) the page runs in real time as normal.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { statfsSync } from "node:fs";
import { dirname } from "node:path";
import type { CDPSession, Page } from "playwright-core";
import { FFMPEG } from "./tools.js";

export interface Clock {
  /** seconds: of video while recording, of real time before */
  now(): number;
  /** let this much time pass (recording: by capturing frames) */
  sleep(ms: number): Promise<void>;
}

const realSleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** stop before the disk fills up: a lossless 4K capture of a lot of motion can be large */
const MIN_FREE_BYTES = 3e9;

export class Recorder implements Clock {
  frames = 0;
  private recording = false;
  private cdp!: CDPSession;
  private ffmpeg?: ChildProcess;
  private ffmpegDone?: Promise<void>;
  private ffmpegErr = "";
  private clockMs = 0;
  private t0 = Date.now();
  private shotMs = 0;

  constructor(
    private page: Page,
    /** where the lossless capture goes (.mkv) */
    readonly file: string,
    private fps: number,
  ) {}

  now(): number {
    return this.recording ? this.frames / this.fps : (Date.now() - this.t0) / 1000;
  }

  async sleep(ms: number): Promise<void> {
    if (!this.recording) return void (await realSleep(ms));
    const until = this.now() + ms / 1000;
    while (this.now() + 1e-6 < until) await this.step();
  }

  async start(): Promise<void> {
    this.cdp = await this.page.context().newCDPSession(this.page);
    // freeze the page's clock where it is; from here on it only moves when step() moves it
    const pageNow = await this.page.evaluate(() => Date.now());
    await this.page.clock.pauseAt(pageNow + 1);
    await this.page.evaluate(() => (window as unknown as { __vxAnim?: (a: number, b: number) => void }).__vxAnim?.(0, 0));
    this.clockMs = 0;
    this.frames = 0;
    this.ffmpeg = spawn(
      FFMPEG,
      // lossless RGB H.264: tiny while the screen is still, and fast to decode for the final encode
      ["-hide_banner", "-v", "error", "-y", "-f", "image2pipe", "-framerate", String(this.fps), "-c:v", "png", "-i", "-",
        "-c:v", "libx264rgb", "-qp", "0", "-preset", "faster", "-pix_fmt", "rgb24", this.file],
      { stdio: ["pipe", "ignore", "pipe"] },
    );
    this.ffmpeg.stderr!.on("data", (d) => (this.ffmpegErr += d));
    this.ffmpegDone = new Promise((resolve, reject) =>
      this.ffmpeg!.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg (capture) failed:\n${this.ffmpegErr.slice(-2000)}`)))),
    );
    this.recording = true;
    await this.capture(); // frame 0
  }

  /** Advance the page by one frame and capture it. */
  async step(): Promise<void> {
    const prev = this.clockMs;
    this.frames++;
    this.clockMs = Math.round((this.frames * 1000) / this.fps);
    await this.page.clock.runFor(this.clockMs - prev);
    await this.page.evaluate(([a, b]) => (window as unknown as { __vxAnim?: (a: number, b: number) => void }).__vxAnim?.(a, b), [prev, this.clockMs] as const);
    await this.capture();
  }

  private async capture(): Promise<void> {
    const t = Date.now();
    const { data } = await this.cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true });
    this.shotMs += Date.now() - t;
    const stdin = this.ffmpeg!.stdin!;
    if (!stdin.write(Buffer.from(data, "base64"))) await new Promise((r) => stdin.once("drain", r));
    if (this.frames % 300 === 0) {
      const { bavail, bsize } = statfsSync(dirname(this.file));
      if (bavail * bsize < MIN_FREE_BYTES) throw new Error(`Stopped recording: less than ${MIN_FREE_BYTES / 1e9} GB of disk left (${this.file})`);
    }
  }

  /** Average milliseconds per screenshot, for the log. */
  get msPerFrame(): number {
    return this.shotMs / Math.max(1, this.frames + 1);
  }

  async stop(): Promise<{ duration: number; frames: number }> {
    const duration = this.now();
    const frames = this.frames + 1;
    this.recording = false;
    this.ffmpeg?.stdin?.end();
    await this.ffmpegDone;
    await this.cdp?.detach().catch(() => {});
    return { duration, frames };
  }

  /** On failure: stop ffmpeg without waiting for a clean file. */
  abort(): void {
    this.recording = false;
    this.ffmpeg?.kill("SIGKILL");
  }
}

/**
 * Runs in the page (installed with the overlay): moves every CSS transition / animation / Web Animation to where
 * it should be at virtual time `now`. Ones that appeared since the previous frame are treated as starting then.
 */
export function animationStepper(): void {
  const starts = new WeakMap<Animation, number>();
  (window as unknown as { __vxAnim: (prev: number, now: number) => void }).__vxAnim = (prev, now) => {
    for (const a of document.getAnimations()) {
      if (a.playState === "finished") continue;
      let s = starts.get(a);
      if (s === undefined) {
        if (a.playState === "paused") continue; // paused by the app itself
        s = prev;
        starts.set(a, s);
      }
      a.pause();
      const end = a.effect?.getComputedTiming().endTime;
      const t = now - s;
      if (typeof end === "number" && Number.isFinite(end) && t >= end) {
        a.currentTime = end;
        a.finish();
      } else a.currentTime = t;
    }
  };
}
