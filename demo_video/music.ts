/**
 * Optional: generate a music bed for the video with a music model on OpenRouter (Lyria by default).
 *
 *   npm run video:music            writes demo_video/music.opus from the prompt in storyboard.ts
 *   npm run video -- --music       uses it (or set music.use in storyboard.ts); --mix-only re-mixes the last
 *                                  recording if it was made with --keep-capture
 *
 * Any audio file works with --music <file>, so you can drop in a track of your own instead.
 * The model's original output is kept in .cache/music.raw.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "../src/env.js";
import { ffmpeg } from "./lib/tools.js";
import { duration } from "./lib/voice.js";
import { config } from "./storyboard.js";

const HERE = dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  loadEnv();
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY isn't set (put it in .env)");
  console.log(`Asking ${config.music.model} for a track…`);
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: config.music.model, modalities: ["text", "audio"], stream: true, messages: [{ role: "user", content: config.music.prompt }] }),
  });
  if (!res.ok || !res.body) throw new Error(`Music generation failed (${res.status}): ${(await res.text()).slice(0, 300)}`);

  // audio arrives as base64 pieces in a server-sent event stream
  const chunks: string[] = [];
  let text = "";
  let buf = "";
  const dec = new TextDecoder();
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(part, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:") || line === "data: [DONE]") continue;
      try {
        const j = JSON.parse(line.slice(5));
        if (j.error) throw new Error(j.error.message ?? JSON.stringify(j.error));
        const d = j.choices?.[0]?.delta ?? {};
        if (d.audio?.data) chunks.push(d.audio.data);
        if (typeof d.content === "string") text += d.content;
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
      }
    }
  }
  if (!chunks.length) throw new Error(`The model returned no audio. It said: ${text.slice(0, 300) || "(nothing)"}`);
  const cache = join(HERE, ".cache");
  mkdirSync(cache, { recursive: true });
  const raw = join(cache, "music.raw");
  writeFileSync(raw, Buffer.concat(chunks.map((c) => Buffer.from(c, "base64"))));
  const out = join(HERE, config.music.file);
  // Opus at 192 kb/s is transparent for music; it only feeds the final mix, which is encoded once more as AAC
  ffmpeg(["-i", raw, "-ac", "2", "-ar", "48000", "-c:a", "libopus", "-b:a", "192k", out]);
  console.log(`${out}  (${duration(out).toFixed(0)}s)`);
  if (text.trim()) console.log(`Model notes: ${text.trim().slice(0, 400)}`);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
