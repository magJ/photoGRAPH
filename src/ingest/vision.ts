/**
 * Vision-language extraction: one call per photo returns a structured description
 * (caption, scene, objects, activities, visible text, people) used for full-text
 * search, tags and place naming in the graph.
 */
import { readFileSync } from "node:fs";
import { chat, imageDataUrl, parseJsonReply, type ChatUsage } from "../llm/openrouter.js";

export const DEFAULT_VISION_MODEL = process.env.PHOTOGRAPH_VISION_MODEL ?? "google/gemini-3.5-flash-lite";

export interface VisionPerson {
  /** Where in the frame, e.g. "left foreground". */
  position: string;
  age_group: "baby" | "child" | "teen" | "adult" | "senior" | "unknown";
  face_visible: boolean;
  description: string;
}

export interface VisionResult {
  caption: string;
  scene: string; // e.g. "beach", "restaurant", "living room"
  setting: "indoor" | "outdoor" | "unknown";
  place_type: string; // home, restaurant, museum, station, park, street, nature, vehicle, other
  time_of_day: "morning" | "day" | "golden hour" | "evening" | "night" | "unknown";
  weather: string;
  objects: string[];
  activities: string[];
  tags: string[];
  visible_text: string[];
  landmark: string | null;
  food: string[];
  animals: string[];
  people_count: number;
  people: VisionPerson[];
  photo_kind: "photo" | "selfie" | "screenshot" | "document" | "artwork" | "other";
  mood: string;
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "caption", "scene", "setting", "place_type", "time_of_day", "weather", "objects", "activities", "tags",
    "visible_text", "landmark", "food", "animals", "people_count", "people", "photo_kind", "mood",
  ],
  properties: {
    caption: { type: "string", description: "One or two plain sentences describing the photo." },
    scene: { type: "string", description: "Short scene label, e.g. 'beach', 'restaurant', 'museum hall'." },
    setting: { type: "string", enum: ["indoor", "outdoor", "unknown"] },
    place_type: { type: "string", description: "home, restaurant, cafe, museum, station, airport, park, street, beach, mountain, shop, office, school, hotel, vehicle, venue, nature, other" },
    time_of_day: { type: "string", enum: ["morning", "day", "golden hour", "evening", "night", "unknown"] },
    weather: { type: "string", description: "e.g. sunny, overcast, rain, snow, n/a indoors" },
    objects: { type: "array", items: { type: "string" }, description: "Up to 12 salient objects, singular nouns." },
    activities: { type: "array", items: { type: "string" }, description: "What people/animals are doing." },
    tags: { type: "array", items: { type: "string" }, description: "8-15 lowercase search tags." },
    visible_text: { type: "array", items: { type: "string" }, description: "Legible text (signs, menus, screens), in original language. Empty if none." },
    landmark: { type: ["string", "null"], description: "Named landmark or venue if recognisable, else null." },
    food: { type: "array", items: { type: "string" } },
    animals: { type: "array", items: { type: "string" } },
    people_count: { type: "integer" },
    people: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["position", "age_group", "face_visible", "description"],
        properties: {
          position: { type: "string" },
          age_group: { type: "string", enum: ["baby", "child", "teen", "adult", "senior", "unknown"] },
          face_visible: { type: "boolean" },
          description: { type: "string", description: "Clothing, hair, pose. Do not guess identity." },
        },
      },
    },
    photo_kind: { type: "string", enum: ["photo", "selfie", "screenshot", "document", "artwork", "other"] },
    mood: { type: "string" },
  },
} as const;

const SYSTEM =
  "You index a personal photo library. Describe what is visible, factually and concisely. " +
  "Never guess who a person is. Reply with JSON matching the schema.";

export async function describePhoto(
  modelJpegPath: string,
  model = DEFAULT_VISION_MODEL,
  purpose = "vision",
): Promise<{ result: VisionResult; usage: ChatUsage; cached: boolean }> {
  const url = imageDataUrl(readFileSync(modelJpegPath));
  const { text, usage, cached } = await chat(
    {
      model,
      temperature: 0,
      max_tokens: 1500,
      messages: [
        { role: "system", content: SYSTEM },
        {
          role: "user",
          content: [
            { type: "image_url", image_url: { url } },
            { type: "text", text: "Index this photo." },
          ],
        },
      ],
      response_format: { type: "json_schema", json_schema: { name: "photo_index", strict: true, schema: SCHEMA } },
    },
    { purpose },
  );
  return { result: parseJsonReply<VisionResult>(text), usage, cached };
}

/** Text used for full-text indexing and caption embeddings. */
export function searchText(v: VisionResult): string {
  return [
    v.caption,
    v.scene,
    v.place_type,
    v.landmark ?? "",
    v.tags.join(" "),
    v.objects.join(" "),
    v.activities.join(" "),
    v.food.join(" "),
    v.animals.join(" "),
    v.visible_text.join(" "),
  ]
    .filter(Boolean)
    .join(". ");
}
