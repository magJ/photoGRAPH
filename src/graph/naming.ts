/**
 * Short human titles for events and trips ("Hotpot dinner in Shenzhen"), generated
 * by a cheap model from captions + place names. Cached like every OpenRouter call;
 * falls back to a heuristic title offline or over budget.
 */
import { chat, parseJsonReply } from "../llm/openrouter.js";

export const NAMING_MODEL = process.env.PHOTOGRAPH_NAMING_MODEL ?? "google/gemini-3.5-flash-lite";

export interface NamingInput {
  key: string;
  date: string; // YYYY-MM-DD
  hours: string; // "18:10-21:40"
  places: string[];
  city: string | null;
  captions: string[];
}

export function heuristicTitle(x: NamingInput): string {
  const where = x.places[0] ?? x.city ?? "";
  return where ? `${where}, ${x.date}` : x.date;
}

/** Name up to ~25 events per call. Returns key -> title. */
export async function nameEvents(items: NamingInput[], allowNetwork = true): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const it of items) out.set(it.key, heuristicTitle(it));
  if (!allowNetwork) return out;
  for (let i = 0; i < items.length; i += 25) {
    const batch = items.slice(i, i + 25);
    const prompt =
      "Give each photo event a short, specific title (3-7 words) like a photo app would, e.g. " +
      "'Hotpot dinner with friends', 'Morning at West Lake', 'Museum visit in Shaoxing'. " +
      "Use the place or city when helpful. Don't invent names of people. " +
      'Reply as JSON {"titles": {"<key>": "<title>"}}.\n\n' +
      batch
        .map(
          (b) =>
            `key=${b.key} | ${b.date} ${b.hours} | place: ${b.places.slice(0, 2).join("; ") || "unknown"} | city: ${b.city ?? "unknown"}\n  photos: ${b.captions
              .slice(0, 6)
              .map((c) => c.slice(0, 120))
              .join(" / ")}`,
        )
        .join("\n");
    try {
      const { text } = await chat(
        { model: NAMING_MODEL, temperature: 0, max_tokens: 2000, messages: [{ role: "user", content: prompt }], response_format: { type: "json_object" } },
        { purpose: "naming" },
      );
      const j = parseJsonReply<{ titles: Record<string, string> }>(text);
      for (const [k, v] of Object.entries(j.titles ?? {})) if (out.has(k) && typeof v === "string" && v.trim()) out.set(k, v.trim());
    } catch (e) {
      console.warn(`event naming batch failed: ${(e as Error).message.slice(0, 120)}`);
    }
  }
  return out;
}
