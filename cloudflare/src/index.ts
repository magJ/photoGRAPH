/**
 * photoGRAPH on Cloudflare.
 *
 *   /               the UI, served from static assets (never wakes the container)
 *   /media/*        thumbnails, previews and face crops, served from R2 with CORS (never wakes the container)
 *   /api/*          the read-only Node server in a container (also /media/person/*, which looks up a face in the store)
 *
 * The container is started by the first request, stopped after ten idle minutes, and billed only while it runs.
 * There are three instances (see INSTANCES): the eastern US, Frankfurt and Australia, and each visitor gets the nearest.
 */
import { DurableObject } from "cloudflare:workers";

interface Env {
  MEDIA: R2Bucket;
}

const PORT = 8080;
// long enough that a visitor clicking around doesn't keep hitting a cold start, short enough to stop paying soon after
const IDLE_MS = 10 * 60 * 1000;

/**
 * The container's shape. Memory and disk are billed for what is provisioned, CPU only for what is used. The server uses
 * about 200 MB after start and 260 MB under load (13 queries twice plus 12 concurrent searches), so 1 GiB leaves 4x
 * headroom (512 MiB also ran clean); cold starts were about 2 s from 0.25 to 2 vCPU. The disk minimum is 2 GB.
 */
const SHAPE = { vcpu: 0.5, memoryMib: 1024, diskMb: 2000 };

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
    if (!container.running) container.start({ image: container.images.base, instance: SHAPE, enableInternet: false });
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
 * The container instances. Each Durable Object name is at most one running container (billed only while it runs), so
 * this list is the limit on how many can exist: to allow more or fewer, or to move them, edit it. `hint` asks for the
 * Durable Object, and so the container, to be created near that Cloudflare region. It is best effort, and only the first
 * request for a name honours it. Cloudflare can't pin a container to a country or a city; check where each instance
 * landed with `cf containers applications instances list --application-id <id>` (it shows each one's location).
 */
const INSTANCES = {
  "us-east": { hint: "enam" }, // landed in Newark
  // Cloudflare counts Frankfurt in "eastern Europe", but that hint alone picks a city at random (Frankfurt, Milan, Stockholm,
  // Warsaw, Bucharest...), and a name keeps wherever it first landed, restarts included. This is the 7th name we tried;
  // it landed in Frankfurt. To move an instance, give it a new name.
  "frankfurt-7": { hint: "eeur" },
  australia: { hint: "oc" },
} as const;
type Instance = keyof typeof INSTANCES;

/** Which instance a visitor is closest to. */
function nearest(cf: IncomingRequestCfProperties | undefined): Instance {
  switch (cf?.continent) {
    case "EU":
    case "AF":
      return "frankfurt-7";
    case "AS":
      return Number(cf.longitude) < 90 ? "frankfurt-7" : "australia"; // the Middle East and India vs. South-East and East Asia
    case "OC":
      return "australia";
    default:
      return "us-east"; // the Americas, and anything we can't place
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

/** This site shouldn't be indexed: robots.txt and the static files' headers say so, and so does everything the Worker answers. */
function noindex(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, noimageindex");
  return out;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return noindex(await route(request, env, ctx));
  },
} satisfies ExportedHandler<Env>;

async function route(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/media/") && !pathname.startsWith("/media/person/")) return media(request, env, ctx, pathname.slice("/media/".length));
  // /api/*, /media/person/* and /health go to this region's container
  const api = (ctx as unknown as { exports: { Api: DurableObjectNamespace } }).exports.Api;
  const name = nearest(request.cf as IncomingRequestCfProperties | undefined);
  return api.getByName(name, { locationHint: INSTANCES[name].hint }).fetch(request);
}
