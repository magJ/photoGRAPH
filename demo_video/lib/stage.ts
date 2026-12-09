/**
 * The "stage": what a scene in storyboard.ts uses to drive the app like a person would.
 * It moves a visible pointer, clicks, types and scrolls at human speed, shows title cards and
 * on-screen notes, and can wait for a phrase of the narration so actions land on the right words.
 */
import type { Locator, Page } from "playwright-core";
import type { Clock } from "./recorder.js";

export interface LibraryInfo {
  id: string;
  name: string;
  photos: number;
  people: number;
  source: { name: string; license: string; attribution: string } | null;
}

export type Target = string | Locator;

const ease = (x: number) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);

/** Runs in the page: a pointer, click ripples, and the overlay layers for cards and notes. */
export function installOverlay(): void {
  const css = `
  #vx-pointer { position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; width: 26px; height: 26px; margin: -3px 0 0 -6px;
    filter: drop-shadow(0 2px 3px rgba(0,0,0,.35)); will-change: transform; opacity: 0; transition: opacity .3s; }
  #vx-pointer.on { opacity: 1; }
  .vx-ripple { position: fixed; z-index: 2147483646; pointer-events: none; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%;
    background: rgba(10,124,255,.28); border: 2px solid rgba(10,124,255,.75); animation: vx-ripple .5s ease-out forwards; }
  @keyframes vx-ripple { from { transform: scale(.2); opacity: 1; } to { transform: scale(1.25); opacity: 0; } }
  #vx-card { position: fixed; inset: 0; z-index: 2147483640; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 22px;
    background: radial-gradient(1200px 700px at 50% 38%, #ffffff 0%, #f2f4f8 60%, #e6eaf2 100%); color: #1d1d1f; text-align: center;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Helvetica Neue", sans-serif; opacity: 0; transition: opacity var(--vx-fade, .6s) ease; pointer-events: none; }
  #vx-card.on { opacity: 1; }
  #vx-card img.logo { width: 132px; height: 132px; }
  #vx-card .word { font-size: 92px; font-weight: 500; letter-spacing: -2.5px; line-height: 1; }
  #vx-card .word b { font-weight: 800; color: #0a7cff; }
  #vx-card .tag { font-size: 31px; color: #3a3a3c; max-width: 1000px; line-height: 1.3; font-weight: 400; }
  #vx-card .small { font-size: 20px; color: #6e6e73; max-width: 1000px; line-height: 1.45; }
  #vx-card .pill { font-size: 20px; font-weight: 600; color: #0a7cff; background: rgba(10,124,255,.1); padding: 8px 18px; border-radius: 999px; }
  #vx-card .url { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 24px; color: #1d1d1f; }
  #vx-note { position: fixed; left: 50%; bottom: 34px; z-index: 2147483639; transform: translate(-50%, 16px); opacity: 0; transition: opacity .35s ease, transform .35s ease;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif; font-size: 17px; font-weight: 500; color: #fff; background: rgba(22,22,24,.88);
    padding: 10px 18px; border-radius: 12px; box-shadow: 0 8px 30px rgba(0,0,0,.28); pointer-events: none; white-space: nowrap; backdrop-filter: blur(8px); }
  #vx-note.on { opacity: 1; transform: translate(-50%, 0); }
  #vx-note b { color: #7cc0ff; font-weight: 600; margin-right: 8px; }
  #vx-note code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 15px; color: #ffd479; }
  #root { transition: transform var(--vx-zoom, .9s) cubic-bezier(.45,0,.2,1); will-change: transform; }
  /* the floating "Hackathon Demo Tour" panel and its pill aren't part of the app being shown */
  .dock, .dock-pill { display: none !important; }
  `;
  const add = () => {
    if (document.getElementById("vx-pointer")) return;
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    const p = document.createElement("div");
    p.id = "vx-pointer";
    p.innerHTML = `<svg viewBox="0 0 24 24" width="26" height="26"><path d="M5 2.5v17l4.6-4.2 3 6.7 2.8-1.2-3-6.6h6.3z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
    const card = document.createElement("div");
    card.id = "vx-card";
    const note = document.createElement("div");
    note.id = "vx-note";
    document.documentElement.append(card, note, p);
    const move = (e: MouseEvent) => {
      p.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
    };
    document.addEventListener("mousemove", move, true);
    document.addEventListener(
      "mousedown",
      (e) => {
        const r = document.createElement("div");
        r.className = "vx-ripple";
        r.style.left = `${e.clientX}px`;
        r.style.top = `${e.clientY}px`;
        document.documentElement.appendChild(r);
        setTimeout(() => r.remove(), 600);
      },
      true,
    );
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", add);
  else add();
}

export class Stage {
  private x = 640;
  private y = 420;
  /** set by the runner for each scene */
  sceneStart = 0;
  voiceLead = 0;
  voiceDur = 0;
  text = "";

  constructor(
    readonly page: Page,
    readonly lib: LibraryInfo,
    /** all waiting goes through this, so that while recording it advances the video frame by frame */
    private clock: Clock,
    readonly base: string,
  ) {}

  private now(): number {
    return this.clock.now();
  }

  private sleep(ms: number): Promise<void> {
    return this.clock.sleep(ms);
  }

  /** a repeatable "random" for typing rhythm, so re-runs look the same */
  private seed = 7;
  private random(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  async wait(ms: number): Promise<void> {
    await this.sleep(ms);
  }

  /** Wait until this fraction (0 to 1) of the scene's narration has been spoken. */
  async at(fraction: number): Promise<void> {
    const until = this.sceneStart + this.voiceLead + fraction * this.voiceDur;
    const ms = (until - this.now()) * 1000;
    if (ms > 0) await this.sleep(ms);
  }

  /**
   * Wait until the narration reaches a phrase (matched case-insensitively against the scene's text).
   * The time is estimated from the phrase's position in the text, which is close enough for screen actions.
   */
  async when(phrase: string, offsetMs = 0): Promise<void> {
    const i = this.text.toLowerCase().indexOf(phrase.toLowerCase());
    if (i < 0) throw new Error(`when("${phrase}"): that phrase isn't in this scene's narration`);
    const until = this.sceneStart + this.voiceLead + (i / Math.max(1, this.text.length)) * this.voiceDur + offsetMs / 1000;
    const ms = (until - this.now()) * 1000;
    if (ms > 0) await this.sleep(ms);
  }

  /** Change route inside the app (no page reload). */
  async goto(route: string, settleMs = 500): Promise<void> {
    await this.page.evaluate((r) => {
      window.location.hash = r;
    }, route);
    await this.sleep(settleMs);
  }

  locator(t: Target): Locator {
    return typeof t === "string" ? this.page.locator(t).first() : t;
  }

  /**
   * Wait for something to be visible. Use this rather than Playwright's own waitFor(): while recording, the page's
   * clock only moves when frames are captured, so anything the app shows after a timer would never appear.
   */
  async waitFor(t: Target, timeoutMs = 15000): Promise<void> {
    const loc = this.locator(t);
    const until = this.now() + timeoutMs / 1000;
    const realUntil = Date.now() + timeoutMs * 4;
    while (!(await loc.isVisible())) {
      if (this.now() > until || Date.now() > realUntil) throw new Error(`waitFor: ${String(t)} didn't appear within ${timeoutMs} ms`);
      await this.sleep(16);
    }
  }

  /** Is this on the page right now? */
  exists(t: Target): Promise<boolean> {
    return this.locator(t).isVisible();
  }

  showPointer(on = true): Promise<void> {
    return this.page.evaluate((v) => document.getElementById("vx-pointer")?.classList.toggle("on", v), on).then(() => {});
  }

  /** Glide the pointer to a point. */
  async moveTo(x: number, y: number, ms?: number): Promise<void> {
    const dist = Math.hypot(x - this.x, y - this.y);
    const dur = ms ?? Math.min(900, Math.max(280, dist * 0.9));
    const x0 = this.x;
    const y0 = this.y;
    const t0 = this.now();
    // a slight arc reads as a hand rather than a script
    const bow = Math.min(40, dist * 0.08);
    for (;;) {
      const k = Math.min(1, ((this.now() - t0) * 1000) / dur);
      const e = ease(k);
      const lift = Math.sin(Math.PI * e) * bow;
      await this.page.mouse.move(x0 + (x - x0) * e, y0 + (y - y0) * e - lift);
      if (k >= 1) break;
      await this.sleep(14);
    }
    this.x = x;
    this.y = y;
  }

  /** Glide the pointer onto an element. */
  async hover(t: Target, ms?: number): Promise<void> {
    const loc = this.locator(t);
    await this.waitFor(loc);
    await loc.scrollIntoViewIfNeeded().catch(() => {});
    const b = await loc.boundingBox();
    if (!b) throw new Error(`hover: ${String(t)} has no box`);
    await this.moveTo(b.x + b.width * 0.5, b.y + b.height * 0.5, ms);
  }

  /** Move the pointer to an element and click it. */
  async click(t: Target, opts: { settleMs?: number } = {}): Promise<void> {
    await this.hover(t);
    await this.sleep(140);
    await this.page.mouse.down();
    await this.sleep(70);
    await this.page.mouse.up();
    await this.sleep(opts.settleMs ?? 350);
  }

  /** Type into the focused field at a readable speed (characters per second). */
  async type(text: string, cps = 16): Promise<void> {
    for (const ch of text) {
      await this.page.keyboard.type(ch);
      await this.sleep(1000 / cps + (ch === " " ? 40 : 0) + this.random() * 30);
    }
  }

  press(key: string): Promise<void> {
    return this.page.keyboard.press(key);
  }

  /** Scroll whatever is under the pointer by dy pixels over ms. */
  async scroll(dy: number, ms = 1200): Promise<void> {
    const t0 = this.now();
    let done = 0;
    for (;;) {
      const k = Math.min(1, ((this.now() - t0) * 1000) / ms);
      const want = dy * ease(k);
      await this.page.mouse.wheel(0, want - done);
      done = want;
      if (k >= 1) break;
      await this.sleep(14);
    }
  }

  /** Scroll the page (the app's main pane) by dy pixels over ms. Unlike scroll(), this ignores what is under the pointer. */
  async scrollPage(dy: number, ms = 1200, selector = ".main"): Promise<void> {
    // started in the page and not awaited there: while recording, its animation frames only come as frames are captured
    const started = await this.page.evaluate(
      ([sel, d, m]) => {
        const el = document.querySelector(sel as string);
        if (!el) return false;
        const w = window as unknown as { __vxScrolling?: boolean };
        w.__vxScrolling = true;
        const y0 = el.scrollTop;
        const t0 = performance.now();
        const step = (t: number) => {
          const k = Math.min(1, Math.max(0, (t - t0) / (m as number)));
          const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
          el.scrollTop = y0 + (d as number) * e;
          if (k < 1) requestAnimationFrame(step);
          else w.__vxScrolling = false;
        };
        requestAnimationFrame(step);
        return true;
      },
      [selector, dy, ms] as const,
    );
    if (!started) return;
    await this.sleep(ms);
    for (let i = 0; i < 30 && (await this.page.evaluate(() => (window as unknown as { __vxScrolling?: boolean }).__vxScrolling)); i++) await this.sleep(16);
  }


  /** Scroll the page back to the top. */
  async top(ms = 500, selector = ".main"): Promise<void> {
    const y = await this.page.evaluate((sel) => document.querySelector(sel)?.scrollTop ?? 0, selector);
    if (y > 0) await this.scrollPage(-y, ms, selector);
  }

  /** Glide the pointer to a piece of text inside an element (e.g. a keyword in a block of code). */
  async pointAtText(container: Target, needle: string, ms?: number): Promise<boolean> {
    const at = await this.locator(container).evaluate((el, n) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let seen = "";
      const nodes: { node: Text; start: number }[] = [];
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        nodes.push({ node, start: seen.length });
        seen += node.data;
      }
      const i = seen.indexOf(n);
      if (i < 0) return null;
      const hit = nodes.filter((x) => x.start <= i).pop()!;
      const range = document.createRange();
      range.setStart(hit.node, i - hit.start);
      range.setEnd(hit.node, Math.min(hit.node.data.length, i - hit.start + n.length));
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, needle);
    if (!at) return false;
    await this.moveTo(at.x, at.y + 4, ms);
    return true;
  }

  /** A full-screen card (title, credits). Pass null to fade it out. */
  async card(html: string | null, fadeMs = 600): Promise<void> {
    await this.page.evaluate(
      ([h, f]) => {
        const c = document.getElementById("vx-card")!;
        c.style.setProperty("--vx-fade", `${f}ms`);
        if (h !== null) c.innerHTML = h as string;
        // let the content lay out at opacity 0 before fading in
        requestAnimationFrame(() => c.classList.toggle("on", h !== null));
      },
      [html, fadeMs] as const,
    );
    await this.sleep(fadeMs);
  }

  /** A caption strip at the bottom of the screen: a label and what it refers to. Pass null to hide it. */
  async note(label: string | null, detail = ""): Promise<void> {
    await this.page.evaluate(
      ([l, d]) => {
        const n = document.getElementById("vx-note")!;
        if (l === null) return n.classList.remove("on");
        n.innerHTML = `<b></b><span></span>`;
        n.querySelector("b")!.textContent = l as string;
        n.querySelector("span")!.innerHTML = d as string;
        n.classList.add("on");
      },
      [label, detail] as const,
    );
  }

  /** Zoom the whole app towards an element (or back out with null). The pointer and clicks keep working. */
  async zoom(t: Target | null, scale = 1.5, ms = 900): Promise<void> {
    let origin = "50% 50%";
    if (t) {
      // measure with the zoom off so the origin is in unscaled coordinates
      const b = await this.locator(t).boundingBox();
      const vp = await this.page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      const cur = await this.page.evaluate(() => {
        const m = new DOMMatrixReadOnly(getComputedStyle(document.getElementById("root")!).transform);
        return { s: m.a, tx: m.e, ty: m.f };
      });
      if (b) {
        // the element's box in layout (unzoomed) coordinates
        const left = (b.x - cur.tx) / cur.s;
        const topY = (b.y - cur.ty) / cur.s;
        const w = b.width / cur.s;
        const h = b.height / cur.s;
        // A layout point P lands on screen at P*scale - origin*(scale-1). Centre the element if it fits when
        // zoomed; otherwise keep its top-left corner in view. An origin inside the viewport leaves no gaps.
        const margin = 28;
        const origin1 = (p: number, target: number, max: number) => Math.min(max, Math.max(0, (p * scale - target) / (scale - 1)));
        const ox = w * scale > vp.w - 2 * margin ? origin1(left, margin, vp.w) : origin1(left + w / 2, vp.w / 2, vp.w);
        const oy = h * scale > vp.h - 2 * margin ? origin1(topY, margin, vp.h) : origin1(topY + h / 2, vp.h / 2, vp.h);
        origin = `${ox}px ${oy}px`;
      }
    }
    await this.page.evaluate(
      ([o, s, m]) => {
        const r = document.getElementById("root")!;
        r.style.setProperty("--vx-zoom", `${m}ms`);
        r.style.transformOrigin = o as string;
        r.style.transform = s === 1 ? "none" : `scale(${s})`;
      },
      [origin, t ? scale : 1, ms] as const,
    );
    await this.sleep(ms);
  }
}
