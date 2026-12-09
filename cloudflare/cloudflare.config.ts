import { bindings, defineConfig, defineContainer, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The read-only API (Node + the Relate store). One instance per region, started by the first request there.
const api = defineContainer({
  name: "photograph-api",
  schedulingPolicy: "durable-object",
  images: { base: { dockerfile: "./Dockerfile", buildContext: ".." } },
});

export default defineConfig({
  worker: {
    name: "photograph",
    entrypoint,
    compatibilityDate: "2026-12-09",
    // the site's own address (the zone is in this account); adding a domain turns the workers.dev address off
    domains: ["photograph.magj.io"],
    // the UI is served as static files; only these paths reach the Worker (see wrangler.config.ts for the directory)
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/media/*", "/health"],
    },
    env: {
      // thumbnails, previews and face crops (npm run upload-media)
      MEDIA: bindings.r2({ name: "photograph-media" }),
    },
    exports: {
      Api: exports.durableObject({ storage: "sqlite", container: api }),
    },
    observability: { enabled: true },
  },
  containers: [api],
});
