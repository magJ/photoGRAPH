/**
 * The Lambda entry point serves the same app as `npm start`, read-only, from a store another process may still hold.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFixture } from "./fixture.js";

const root = mkdtempSync(join(tmpdir(), "photograph-lambda-"));
process.env.PHOTOGRAPH_DATA = root;
process.env.PHOTOGRAPH_OSM = "0";
process.env.PHOTOGRAPH_CACHE_DIR = join(root, "cache", "openrouter");
delete process.env.OPENROUTER_API_KEY;

const { buildStore } = await import("../src/graph/build.js");
const store = join(root, "store"); // a directory store: a read-only follower can open it while the builder holds it

const event = (path: string, qs = "") => ({
  version: "2.0",
  routeKey: "$default",
  rawPath: path,
  rawQueryString: qs,
  headers: { host: "example.lambda-url.us-east-1.on.aws" },
  requestContext: { http: { method: "GET", path, sourceIp: "1.1.1.1", protocol: "HTTP/1.1", userAgent: "test" } },
  isBase64Encoded: false,
});

beforeAll(async () => {
  writeFixture(root);
  await buildStore({ store, nameWithLlm: false, log: () => {} });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("lambda handler", () => {
  it("answers API requests from a read-only store", async () => {
    process.env.PHOTOGRAPH_STORE = store;
    const { handler } = await import("../src/server/lambda.js");
    const call = (path: string, qs?: string) => (handler as any)(event(path, qs), {}) as Promise<{ statusCode: number; body: string }>;
    const libs = await call("/api/libraries");
    expect(libs.statusCode).toBe(200);
    expect(JSON.parse(libs.body).map((l: any) => l.id)).toContain("fx");
    const photos = await call("/api/photos", "library=fx&limit=3");
    expect(JSON.parse(photos.body)).toHaveLength(3);
    expect(process.env.PHOTOGRAPH_FACE_CACHE).toBe("/tmp/faces");
  });
});
