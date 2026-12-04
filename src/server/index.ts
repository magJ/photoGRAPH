import { serve } from "@hono/node-server";
import { loadEnv } from "../env.js";
import { DEFAULT_STORE } from "../graph/build.js";
import { createApp } from "./app.js";

loadEnv();
const store = process.env.PHOTOGRAPH_STORE ?? DEFAULT_STORE;
const readOnly = process.env.PHOTOGRAPH_READ_ONLY === "1" || process.argv.includes("--read-only");
const port = Number(process.env.PORT ?? 8787);
const { app } = createApp({ store, readOnly });
serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? "127.0.0.1" }, (info) => {
  console.log(`photoGRAPH on http://${info.address}:${info.port}  (store: ${store}${readOnly ? ", read-only" : ""})`);
});
