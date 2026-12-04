/**
 * Screenshot views of the running app with the system Chrome (playwright-core, no browser download).
 * Usage: tsx scripts/screenshot.ts [baseUrl] [route ...]   e.g. tsx scripts/screenshot.ts http://localhost:8787 /photos /people
 */
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
const base = process.argv[2] ?? "http://localhost:8787";
const routes = process.argv.slice(3).length ? process.argv.slice(3) : ["/photos", "/people", "/places", "/trips", "/questions", "/ask", "/explore", "/store"];
mkdirSync("data/shots", { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log(`[console.${m.type()}] ${m.text().slice(0, 300)}`); });
page.on("pageerror", (e) => console.log(`[pageerror] ${e.message.slice(0, 400)}`));
for (const r of routes) {
  await page.goto(`${base}/#${r}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(Number(process.env.WAIT ?? 2500));
  const file = `data/shots/${r.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "home"}.png`;
  await page.screenshot({ path: file });
  console.log("shot", file);
}
await browser.close();
