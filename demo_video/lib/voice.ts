/**
 * Narration audio. Each scene's text is synthesised once and cached by a hash of (model, voice, speed, text),
 * so re-running only pays for lines that changed.
 *
 *   provider "openrouter": POST /api/v1/audio/speech (any text-to-speech model OpenRouter lists)
 *   provider "say":        macOS `say`, free and instant, for drafts
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FFMPEG, FFPROBE } from "./tools.js";

export interface VoiceConfig {
  provider: "openrouter" | "say";
  /** OpenRouter model id, e.g. google/gemini-3.8-flash-tts or elevenlabs/eleven-v4 */
  model: string;
  voice: string;
  /** delivery direction, sent as `instructions` (Gemini, Seed-TTS, Fish Audio); not spoken */
  instructions?: string;
  /** what to ask the model for: Gemini only returns wav/pcm, most others mp3 */
  format?: "wav" | "mp3";
  speed?: number;
  /** USD per character, for the spend log (see the model's pricing on OpenRouter) */
  usdPerChar: number;
  /** macOS voice for drafts */
  sayVoice: string;
}

export interface Clip {
  wav: string;
  duration: number;
  cached: boolean;
}

export function duration(file: string): number {
  return Number(execFileSync(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString().trim());
}

export async function speak(text: string, cfg: VoiceConfig, cacheDir: string, take = 1): Promise<Clip> {
  mkdirSync(cacheDir, { recursive: true });
  const id =
    cfg.provider === "say"
      ? { p: "say", v: cfg.sayVoice, text }
      : { p: "openrouter", m: cfg.model, v: cfg.voice, s: cfg.speed, i: cfg.instructions, f: cfg.format, text, ...(take > 1 ? { take } : {}) };
  const key = createHash("sha256").update(JSON.stringify(id)).digest("hex").slice(0, 20);
  const wav = join(cacheDir, `${key}.wav`);
  if (existsSync(wav)) return { wav, duration: duration(wav), cached: true };

  const raw = join(cacheDir, `${key}.${cfg.provider === "say" ? "aiff" : (cfg.format ?? "mp3")}.raw`);
  if (cfg.provider === "say") {
    execFileSync("say", ["-v", cfg.sayVoice, "-r", "185", "-o", raw, text]);
  } else {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error("OPENROUTER_API_KEY isn't set (put it in .env), or pass --draft to use the macOS voice");
    const res = await fetch("https://openrouter.ai/api/v1/audio/speech", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: cfg.model,
        voice: cfg.voice,
        input: text,
        response_format: cfg.format ?? "mp3",
        ...(cfg.instructions ? { instructions: cfg.instructions } : {}),
        ...(cfg.speed !== undefined ? { speed: cfg.speed } : {}),
      }),
    });
    if (!res.ok) throw new Error(`Text-to-speech failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    writeFileSync(raw, Buffer.from(await res.arrayBuffer()));
    appendFileSync(
      join(cacheDir, "spend.jsonl"),
      JSON.stringify({ t: new Date().toISOString(), model: cfg.model, voice: cfg.voice, chars: text.length, estUsd: +(text.length * cfg.usdPerChar).toFixed(4) }) + "\n",
    );
  }
  // one format for everything downstream, with long silences trimmed from both ends so timing is predictable
  const trim = "silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.12,areverse,silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.15,areverse";
  execFileSync(FFMPEG, ["-v", "error", "-y", "-i", raw, "-af", trim, "-ar", "48000", "-ac", "1", wav]);
  return { wav, duration: duration(wav), cached: false };
}
