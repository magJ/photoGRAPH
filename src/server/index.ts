import { serve } from "@hono/node-server";
import { loadEnv } from "../env.js";
import { DEFAULT_STORE } from "../graph/build.js";
import { createApp } from "./app.js";
import { startup } from "./startup.js";

startup.importsDoneMs = Math.round(process.uptime() * 1000); // every import has been loaded and evaluated
loadEnv();
if (process.argv.includes("--allow-delete")) process.env.PHOTOGRAPH_ALLOW_DELETE = "1";
const store = process.env.PHOTOGRAPH_STORE ?? DEFAULT_STORE;
let readOnly = process.env.PHOTOGRAPH_READ_ONLY === "1" || process.argv.includes("--read-only");
const port = Number(process.env.PORT ?? 8787);

let built: ReturnType<typeof createApp>;
try {
  built = createApp({ store, readOnly });
} catch (e) {
  if (readOnly) throw e;
  // Relate allows one writer per store. If another process (a second `npm start`, a build) holds it,
  // serve read-only instead of failing: everything works except renaming people.
  console.warn(
    `Couldn't open ${store} for writing (${(e as Error).message}). Another process probably has it open ` +
      `(another \`npm start\`, or a build). Serving it read-only; renames are disabled.`,
  );
  readOnly = true;
  built = createApp({ store, readOnly });
}

startup.appReadyMs = Math.round(process.uptime() * 1000); // the store is open and the routes are built
const server = serve({ fetch: built.app.fetch, port, hostname: process.env.HOST ?? "127.0.0.1" }, (info) => {
  console.log(`photoGRAPH on http://${info.address}:${info.port}  (store: ${store}${readOnly ? ", read-only" : ""})`);
});
server.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EADDRINUSE") {
    console.error(`Port ${port} is already in use (is photoGRAPH already running?). Stop it, or start on another port: PORT=8788 npm start`);
    process.exit(1);
  }
  throw e;
});
