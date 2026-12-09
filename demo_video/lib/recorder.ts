/**
 * Records a page through Chrome's screencast (the same source Playwright's own video uses), but keeps every
 * frame as a high-quality JPEG with its timestamp, so the final encode is done once, by ffmpeg, at full quality.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CDPSession, Page } from "playwright-core";

export interface Frame {
  file: string;
  /** seconds since the recording started */
  t: number;
}

export class Recorder {
  frames: Frame[] = [];
  private cdp!: CDPSession;
  private t0 = 0;

  constructor(
    private page: Page,
    private dir: string,
    private size: { width: number; height: number },
  ) {}

  /** Seconds since the recording started (same clock as the frames). */
  now(): number {
    return Date.now() / 1000 - this.t0;
  }

  async start(): Promise<void> {
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
    this.cdp = await this.page.context().newCDPSession(this.page);
    this.cdp.on("Page.screencastFrame", (f) => {
      void this.cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
      const t = (f.metadata.timestamp ?? Date.now() / 1000) - this.t0;
      if (t < 0) return;
      const file = `f${String(this.frames.length).padStart(6, "0")}.jpg`;
      this.frames.push({ file, t });
      writeFileSync(join(this.dir, file), Buffer.from(f.data, "base64"));
    });
    this.t0 = Date.now() / 1000;
    await this.cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: this.size.width, maxHeight: this.size.height, everyNthFrame: 1 });
  }

  async stop(): Promise<{ frames: Frame[]; duration: number }> {
    const duration = this.now();
    await this.cdp.send("Page.stopScreencast").catch(() => {});
    return { frames: this.frames, duration };
  }
}

/** An ffmpeg concat list that holds each frame until the next one arrives. */
export function concatList(frames: Frame[], duration: number): string {
  const lines = ["ffconcat version 1.0"];
  for (let i = 0; i < frames.length; i++) {
    const next = i + 1 < frames.length ? frames[i + 1].t : duration;
    lines.push(`file '${frames[i].file}'`, `duration ${Math.max(0.001, next - frames[i].t).toFixed(4)}`);
  }
  // the concat demuxer ignores the last duration unless the last file is repeated
  if (frames.length) lines.push(`file '${frames[frames.length - 1].file}'`);
  return lines.join("\n") + "\n";
}
