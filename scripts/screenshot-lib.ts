/** Screenshot routes for a given library: tsx scripts/screenshot-lib.ts album3 /people /questions/traditions ... */
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
const [lib, ...routes] = process.argv.slice(2);
mkdirSync("data/shots", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
await ctx.addInitScript((l) => localStorage.setItem("photograph.library", l), lib);
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message.slice(0, 300)}`));
page.on("console", (m) => { if (m.type() === "error") console.log(`[console] ${m.text().slice(0, 200)}`); });
for (const r of routes) {
  await page.goto(`http://localhost:8787/#${r}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(Number(process.env.WAIT ?? 6000));
  const file = `data/shots/${lib}_${r.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "")}.png`;
  await page.screenshot({ path: file });
  console.log("shot", file);
}
await browser.close();
