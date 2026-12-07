import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let server: Server;
let hits = 0;
let mode: "hang" | "flaky" = "hang";
const root = mkdtempSync(join(tmpdir(), "pg-or-"));

beforeAll(async () => {
  server = createServer((req, res) => {
    hits++;
    if (mode === "hang") return; // never answer: the client must time out
    if (hits === 1) {
      res.writeHead(503).end("busy");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data: [{ index: 0, embedding: [1, 2, 3] }], usage: { cost: 0 } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${port}`;
  process.env.OPENROUTER_API_KEY = "test";
  process.env.PHOTOGRAPH_CACHE_DIR = join(root, "cache");
});
afterAll(() => {
  server.closeAllConnections?.();
  server.close();
});

describe("OpenRouter client", () => {
  it("does not resend a request that timed out (it may already be billed)", async () => {
    const { embed } = await import("../src/llm/openrouter.js");
    hits = 0;
    mode = "hang";
    await expect(embed("m", ["slow"], { attempts: 4, timeoutMs: 200 })).rejects.toThrow(/timed out/);
    expect(hits).toBe(1);
  });

  it("retries a 503 and succeeds", async () => {
    const { embed } = await import("../src/llm/openrouter.js");
    hits = 0;
    mode = "flaky";
    const r = await embed("m", ["retry me"], { attempts: 2 });
    expect(r.vectors[0]).toEqual([1, 2, 3]);
    expect(hits).toBe(2);
  });

  it("an interactive caller gives up after one attempt", async () => {
    const { embed } = await import("../src/llm/openrouter.js");
    hits = 0;
    mode = "flaky";
    await expect(embed("m", ["no retry"], { attempts: 1 })).rejects.toThrow(/503/);
    expect(hits).toBe(1);
  });
});
