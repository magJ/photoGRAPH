/**
 * Screenshot routes of the running app with the system Chrome (playwright-core, no browser download).
 *   tsx scripts/screenshot.ts [--intro] [--clean] [--lib album1] [--url http://localhost:8787] [--wait 3000] [--scale 2] [--click "Show how"] <route> [<route> ...]
 * --clean hides the demo panel / pill (for README images).
 * --click presses the first button containing that text before the shot (after the page loads).
 * e.g. tsx scripts/screenshot.ts --lib album3 /library "/search?question=present-not-pictured"
 * Files go to data/shots/.
 */
import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";
import { parseArgs } from "../src/args.js";

const { positional, flags } = parseArgs(process.argv.slice(2));
const lib = flags.lib ?? "album1";
const base = flags.url ?? "http://localhost:8787";
const routes = positional.length ? positional : ["/library", "/collections", "/search"];
mkdirSync("data/shots", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(flags.scale ?? 2) });
// --intro leaves the first-visit introduction in place; otherwise it is marked as seen
await ctx.addInitScript(([l, intro]) => {
  localStorage.setItem("photograph.library", l);
  localStorage.setItem("photograph.dock", "min");
  if (!intro) localStorage.setItem("photograph.intro", "seen");
}, [lib, flags.intro ? "1" : ""] as const);
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message.slice(0, 300)}`));
page.on("console", (m) => m.type() === "error" && console.log(`[console] ${m.text().slice(0, 200)}`));
for (const r of routes) {
  await page.goto(`${base}/#${r}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(Number(flags.wait ?? 3000));
  if (flags.click) {
    await page.locator("button", { hasText: flags.click }).first().click();
    await page.waitForTimeout(Number(flags["click-wait"] ?? 4500));
  }
  if (flags.clean) await page.addStyleTag({ content: ".dock, .dock-pill { display: none !important; }" });
  const file = `data/shots/${lib}_${r.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home"}.png`;
  await page.screenshot({ path: file });
  console.log("shot", file);
}
await browser.close();
