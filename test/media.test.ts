/**
 * Images can come from a shared bucket: with a media URL set, every /media route redirects to the same path there.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeFixture } from "./fixture.js";

const root = mkdtempSync(join(tmpdir(), "photograph-media-"));
process.env.PHOTOGRAPH_DATA = root;
process.env.PHOTOGRAPH_OSM = "0";
process.env.PHOTOGRAPH_CACHE_DIR = join(root, "cache", "openrouter");
process.env.PHOTOGRAPH_MEDIA_URL = "https://media.example.test/";
delete process.env.OPENROUTER_API_KEY;

const { buildStore } = await import("../src/graph/build.js");
const { faceFileName } = await import("../src/server/faces.js");
const store = join(root, "store"); // a directory store: a read-only follower can open it while the builder holds it

beforeAll(async () => {
  writeFixture(root);
  await buildStore({ store, nameWithLlm: false, log: () => {} });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("remote media", () => {
  it("redirects thumbnails, previews, face crops and avatars to the media URL", async () => {
    const { createApp } = await import("../src/server/app.js");
    const { app } = createApp({ store, readOnly: true });
    const get = async (path: string) => app.request(path);

    const thumb = await get("/media/derived/thumbs/ab/abc.webp");
    expect(thumb.status).toBe(302);
    expect(thumb.headers.get("location")).toBe("https://media.example.test/derived/thumbs/ab/abc.webp");

    const face = await get("/media/face/fx%3Af1");
    expect(face.headers.get("location")).toBe("https://media.example.test/derived/faces/fx_f1.webp");

    // an avatar goes straight to the face crop in the bucket
    const people = (await (await get("/api/people?library=fx")).json()) as { id: string }[];
    const avatar = await get(`/media/person/${encodeURIComponent(people[0].id)}`);
    expect(avatar.status).toBe(302);
    expect(avatar.headers.get("location")).toMatch(/^https:\/\/media\.example\.test\/derived\/faces\/.+\.webp$/);

    expect((await get("/health")).status).toBe(200);
  });

  it("same-origin mode keeps avatars on this site, for a host that serves /media itself", async () => {
    process.env.PHOTOGRAPH_MEDIA_URL = "same-origin";
    try {
      const { createApp } = await import("../src/server/app.js");
      const { app } = createApp({ store, readOnly: true });
      const people = (await (await app.request("/api/people?library=fx")).json()) as { id: string }[];
      const avatar = await app.request(`/media/person/${encodeURIComponent(people[0].id)}`);
      expect(avatar.headers.get("location")).toMatch(/^\/media\/face\//);
    } finally {
      process.env.PHOTOGRAPH_MEDIA_URL = "https://media.example.test/";
    }
  });

  it("names face crops the same way the uploader and the Worker do", () => {
    expect(faceFileName("abc123:f2")).toBe("abc123_f2.webp");
    expect(faceFileName("a/b:c")).toBe("ab_c.webp");
  });
});
