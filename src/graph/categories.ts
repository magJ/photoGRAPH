/**
 * Apple-Photos-style groupings: media types (from camera/EXIF/vision) and content
 * categories (from vision tags, objects, scene). Pure functions over ingest records.
 */
import type { PhotoRecord } from "../ingest/pipeline.js";

export interface CategoryDef {
  name: string;
  icon: string;
  /** matched against the photo's tags, objects, food, animals, activities, scene and place type */
  pattern: RegExp;
  /** extra test on the vision record */
  test?: (r: PhotoRecord) => boolean;
}

const w = (words: string) => new RegExp(`\\b(${words})s?\\b`, "i");

export const CATEGORIES: CategoryDef[] = [
  { name: "Food & Drink", icon: "🍜", pattern: w("food|meal|dinner|lunch|breakfast|dessert|cake|noodle|hotpot|restaurant|snack|drink|coffee|tea|bubble tea|fruit|bread|dish|cuisine|barbecue|bbq|sushi|dumpling|rice") , test: (r) => (r.vision?.food?.length ?? 0) > 0 },
  { name: "Animals", icon: "🐾", pattern: w("animal|cat|kitten|dog|puppy|bird|fish|rabbit|panda|monkey|horse|duck|zoo|aquarium|pet"), test: (r) => (r.vision?.animals?.length ?? 0) > 0 },
  { name: "Nature", icon: "🌿", pattern: w("nature|mountain|forest|tree|hiking|park|garden|lake|river|waterfall|countryside|field|grass|landscape|valley|hill") },
  { name: "Beach & Water", icon: "🌊", pattern: w("beach|sea|ocean|coast|island|wave|harbou?r|bay|pier|seaside|sand") },
  { name: "Sunsets & Sky", icon: "🌅", pattern: w("sunset|sunrise|sky|clouds?|dusk|golden hour"), test: (r) => r.vision?.time_of_day === "golden hour" },
  { name: "City & Streets", icon: "🏙️", pattern: w("street|city|cityscape|skyline|downtown|road|alley|traffic|urban|skyscraper|night market") },
  { name: "Buildings", icon: "🏛️", pattern: w("architecture|building|temple|pagoda|palace|church|tower|bridge|monument|historic|ancient") },
  { name: "Art & Museums", icon: "🖼️", pattern: w("museum|exhibition|gallery|art|painting|sculpture|statue|artwork|mural") },
  { name: "Flowers & Plants", icon: "🌸", pattern: w("flower|blossom|bloom|plant|bouquet|rose|tulip|sakura|lotus") },
  { name: "Night", icon: "🌙", pattern: w("night|nighttime|neon|fireworks|lantern"), test: (r) => r.vision?.time_of_day === "night" },
  { name: "Celebrations", icon: "🎉", pattern: w("birthday|party|wedding|celebration|festival|christmas|new year|graduation|ceremony|fireworks|balloon") },
  { name: "Sports & Play", icon: "⚽", pattern: w("sport|football|soccer|basketball|badminton|tennis|swimming|running|gym|skating|skiing|playground|game") },
  { name: "Travel", icon: "✈️", pattern: w("airport|airplane|plane|train|station|railway|luggage|suitcase|hotel|boarding|flight|travel") },
  { name: "Vehicles", icon: "🚗", pattern: w("car|vehicle|bus|bicycle|bike|motorcycle|scooter|truck|taxi|boat|ship") },
];

function haystack(r: PhotoRecord): string {
  const v = r.vision;
  if (!v) return "";
  return [v.scene, v.place_type, ...v.tags, ...v.objects, ...v.food, ...v.animals, ...v.activities].join(" | ").toLowerCase();
}

export function categoriesFor(r: PhotoRecord): string[] {
  if (!r.vision) return [];
  if (["screenshot", "document"].includes(r.vision.photo_kind)) return [];
  const h = haystack(r);
  return CATEGORIES.filter((c) => c.pattern.test(h) || c.test?.(r)).map((c) => c.name);
}

/** Media types, as in Apple Photos' "Media Types" (minus video). */
export function mediaTypesFor(r: PhotoRecord, frontCamera: boolean): string[] {
  const out: string[] = [];
  const kind = r.vision?.photo_kind;
  if (frontCamera || kind === "selfie") out.push("Selfies");
  const W = r.exif?.width ?? r.width ?? 0;
  const H = r.exif?.height ?? r.height ?? 0;
  if (W && H && Math.max(W, H) / Math.min(W, H) >= 2.1 && !/screenshot/i.test(kind ?? "")) out.push("Panoramas");
  if (kind === "screenshot" || (!r.exif?.make && /\.png$/i.test(r.file))) out.push("Screenshots");
  if (kind === "document") out.push("Documents");
  return out;
}
