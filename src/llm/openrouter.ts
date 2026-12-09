/**
 * Minimal OpenRouter client: chat completions (vision + JSON schema) and embeddings.
 *
 * Every call is cached on disk by a hash of its request body, so re-running ingest
 * never pays twice, and every paid call is appended to a cost ledger. A budget guard
 * refuses new calls once the ledger total passes PHOTOGRAPH_BUDGET_USD (default 10).
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadEnv } from "../env.js";

const API = process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1";

export interface CallOptions {
  /** Label written to the cost ledger, e.g. "vision:album1". */
  purpose?: string;
  /** Skip the cache read (still writes). */
  refresh?: boolean;
  /** Give up on a single HTTP request after this long (default 180 s; interactive calls use less). A timed-out request is not resent: the provider may still bill it. */
  timeoutMs?: number;
  /** Total attempts including the first (default 4, with exponential backoff). */
  attempts?: number;
}

export interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
}

export class BudgetExceededError extends Error {}

/** No API key and no cached answer: callers fall back to offline behaviour. */
export class OfflineError extends Error {
  constructor() {
    super("No OPENROUTER_API_KEY set and this request is not in the local cache (data/cache/openrouter). Set the key in .env to enable it.");
  }
}

export function hasApiKey(): boolean {
  loadEnv();
  return !!process.env.OPENROUTER_API_KEY;
}

function cacheDir(): string {
  return process.env.PHOTOGRAPH_CACHE_DIR ?? join(process.env.PHOTOGRAPH_DATA ?? join(process.cwd(), "data"), "cache", "openrouter");
}

function ledgerPath(): string {
  return join(cacheDir(), "..", "cost-ledger.jsonl");
}

export function spentSoFar(): number {
  const p = ledgerPath();
  if (!existsSync(p)) return 0;
  let total = 0;
  for (const line of readFileSync(p, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      total += Number(JSON.parse(line).cost ?? 0);
    } catch {
      /* ignore a torn line */
    }
  }
  return total;
}

function budget(): number {
  return Number(process.env.PHOTOGRAPH_BUDGET_USD ?? 10);
}

function hashKey(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

async function cachedPost<T>(path: string, body: unknown, opts: CallOptions = {}): Promise<{ data: T; cached: boolean }> {
  const key = hashKey({ path, body });
  let file = join(cacheDir(), key.slice(0, 2), `${key}.json`);
  // answers to the example questions ship with the repo (datasets/ask-cache), so they work with no cache and no key
  const shipped = join(process.cwd(), "datasets", "ask-cache", key.slice(0, 2), `${key}.json`);
  if (!existsSync(file) && existsSync(shipped)) file = shipped;
  // PHOTOGRAPH_CACHE_TRACE=<file>: log each lookup, so packaging can ship exactly the cache files the app reads
  const trace = process.env.PHOTOGRAPH_CACHE_TRACE;
  if (!opts.refresh && existsSync(file)) {
    if (trace) appendFileSync(trace, `hit ${file}\n`);
    return { data: JSON.parse(readFileSync(file, "utf8")) as T, cached: true };
  }
  if (trace) appendFileSync(trace, `miss ${file}\n`);
  if (!hasApiKey()) throw new OfflineError();
  const spent = spentSoFar();
  if (spent >= budget()) {
    throw new BudgetExceededError(`OpenRouter budget reached: $${spent.toFixed(4)} >= $${budget()}`);
  }
  const apiKey = process.env.OPENROUTER_API_KEY!;

  let lastErr: unknown;
  const attempts = opts.attempts ?? 4;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${API}${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "X-Title": "photoGRAPH",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 180_000),
      });
    } catch (e) {
      // offline, DNS failure, timeout: retry, then surface a plain message
      const timedOut = (e as Error).name === "TimeoutError";
      lastErr = new Error(`OpenRouter unreachable: ${timedOut ? "timed out" : (e as Error).message}`);
      // a timed-out request may still be generated and billed upstream: don't send it again
      if (timedOut) break;
      if (attempt < attempts - 1) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      continue;
    }
    const text = await res.text();
    if (res.ok) {
      const data = JSON.parse(text) as T & { usage?: ChatUsage; error?: unknown };
      if ((data as { error?: unknown }).error) {
        lastErr = new Error(`OpenRouter error: ${JSON.stringify((data as { error?: unknown }).error).slice(0, 500)}`);
      } else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(data));
        const usage = data.usage ?? {};
        mkdirSync(dirname(ledgerPath()), { recursive: true });
        appendFileSync(
          ledgerPath(),
          JSON.stringify({
            t: new Date().toISOString(),
            purpose: opts.purpose ?? path,
            model: (body as { model?: string }).model,
            prompt_tokens: usage.prompt_tokens,
            completion_tokens: usage.completion_tokens,
            cost: usage.cost ?? 0,
          }) + "\n",
        );
        return { data, cached: false };
      }
    } else {
      lastErr = new Error(`OpenRouter HTTP ${res.status}: ${text.slice(0, 500)}`);
      if (res.status !== 429 && res.status < 500) break;
    }
    if (attempt < attempts - 1) await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
  throw lastErr;
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  response_format?: unknown;
  provider?: unknown;
  reasoning?: unknown;
}

export interface ChatResult {
  text: string;
  usage: ChatUsage;
  cached: boolean;
}

export async function chat(req: ChatRequest, opts: CallOptions = {}): Promise<ChatResult> {
  const { data, cached } = await cachedPost<{
    choices: { message: { content: string | null } }[];
    usage?: ChatUsage;
  }>("/chat/completions", req, opts);
  return { text: data.choices?.[0]?.message?.content ?? "", usage: data.usage ?? {}, cached };
}

/** Parse a JSON object out of a model reply, tolerating ```json fences. */
export function parseJsonReply<T>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = (fenced ? fenced[1] : text).trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  return JSON.parse(start >= 0 && end > start ? raw.slice(start, end + 1) : raw) as T;
}

export type EmbedInput = string | { content: ContentPart[] };

export interface EmbedResult {
  vectors: number[][];
  usage: ChatUsage;
  cached: boolean;
}

export async function embed(
  model: string,
  input: EmbedInput[],
  opts: CallOptions & { dimensions?: number } = {},
): Promise<EmbedResult> {
  const body: Record<string, unknown> = { model, input, encoding_format: "float" };
  if (opts.dimensions) body.dimensions = opts.dimensions;
  const { data, cached } = await cachedPost<{ data: { index: number; embedding: number[] }[]; usage?: ChatUsage }>(
    "/embeddings",
    body,
    opts,
  );
  const vectors = [...data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  return { vectors, usage: data.usage ?? {}, cached };
}

export function imageDataUrl(jpeg: Buffer): string {
  return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
}
