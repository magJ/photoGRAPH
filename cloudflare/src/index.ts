/**
 * photoGRAPH on Cloudflare.
 *
 *   /               the UI, served from static assets (never wakes the container)
 *   /media/*        thumbnails, previews and face crops, served from R2 with CORS (never wakes the container)
 *   /api/*          the read-only Node server in a container (also /media/person/*, which looks up a face in the store)
 *
 * The container is started by the first request, stopped after ten idle minutes, and billed only while it runs.
 * There is one instance per region, so people in Europe and Asia get a nearby copy instead of one far-away one.
 */
import { DurableObject } from "cloudflare:workers";

interface Env {
  MEDIA: R2Bucket;
}

const PORT = 8080;
// long enough that a visitor clicking around doesn't keep hitting a cold start, short enough to stop paying soon after
const IDLE_MS = 10 * 60 * 1000;

export class Api extends DurableObject<Env> {
  private starting: Promise<void> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // a running container keeps its old timeout across a Durable Object restart
    if (ctx.container?.running) void ctx.blockConcurrencyWhile(() => ctx.container!.setInactivityTimeout(IDLE_MS));
  }

  async fetch(request: Request): Promise<Response> {
    const began = Date.now();
    this.starting ??= this.startAndWait().finally(() => (this.starting = undefined));
    await this.starting;
    const waited = Date.now() - began;
    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    const res = await this.ctx.container!.getTcpPort(PORT).fetch(forwarded);
    // how long this request waited for the container to be ready (visible in the response headers)
    if (waited > 50) {
      const out = new Response(res.body, res);
      out.headers.set("X-Container-Wait-Ms", String(waited));
      return out;
    }
    return res;
  }

  private async startAndWait(): Promise<void> {
    const container = this.ctx.container!;
    const began = Date.now();
    if (!container.running) container.start({ image: container.images.base, instance: "standard-1", enableInternet: false });
    await container.setInactivityTimeout(IDLE_MS);
    const port = container.getTcpPort(PORT);
    let lastError: unknown;
    for (let attempt = 0; attempt < 150; attempt++) {
      try {
        const res = await port.fetch("http://container/health", { signal: AbortSignal.timeout(1000) });
        await res.body?.cancel();
        if (res.ok) {
          console.log(`container ready after ${Date.now() - began} ms (${attempt + 1} health checks)`);
          return;
        }
        throw new Error(`health check returned ${res.status}`);
      } catch (e) {
        lastError = e;
        await scheduler.wait(200);
      }
    }
    throw new Error("the server did not become ready", { cause: lastError });
  }
}

/**
 * One container instance per region, named after it. A region's first visitor creates the Durable Object (and so the
 * container) near them; later visitors from that region reuse it.
 */
function region(cf: IncomingRequestCfProperties | undefined): string {
  const lon = Number(cf?.longitude ?? 0);
  switch (cf?.continent) {
    case "NA":
      return lon < -100 ? "wnam" : "enam";
    case "EU":
      return lon > 22 ? "eeur" : "weur";
    case "AS":
      return "apac";
    case "OC":
      return "oc";
    case "SA":
      return "sam";
    case "AF":
      return "afr";
    default:
      return "enam";
  }
}

const faceFileName = (id: string) => `${id.replace(/[^a-zA-Z0-9:_-]/g, "").replace(/:/g, "_")}.webp`;

async function media(request: Request, env: Env, ctx: ExecutionContext, path: string): Promise<Response> {
  const cors = { "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "Access-Control-Allow-Methods": "GET, HEAD", "Access-Control-Max-Age": "86400" } });
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("method not allowed", { status: 405 });

  const cache = (caches as unknown as { default: Cache }).default;
  const cached = await cache.match(request);
  if (cached) return cached;

  const key = path.startsWith("face/") ? `derived/faces/${faceFileName(decodeURIComponent(path.slice(5)))}` : decodeURIComponent(path);
  const object = await env.MEDIA.get(key);
  if (!object) return new Response("not found", { status: 404, headers: cors });
  const response = new Response(request.method === "HEAD" ? null : object.body, {
    headers: {
      ...cors,
      "Content-Type": object.httpMetadata?.contentType ?? "image/webp",
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: object.httpEtag,
    },
  });
  if (request.method === "GET") ctx.waitUntil(cache.put(request, response.clone()));
  return response;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/media/") && !pathname.startsWith("/media/person/")) return media(request, env, ctx, pathname.slice("/media/".length));
    // /api/*, /media/person/* and /health go to this region's container
    const instance = region(request.cf as IncomingRequestCfProperties | undefined);
    return (ctx as unknown as { exports: { Api: DurableObjectNamespace } }).exports.Api.getByName(instance).fetch(request);
  },
} satisfies ExportedHandler<Env>;
