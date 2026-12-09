import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface DatasetSource {
  id: string;
  name: string;
  url: string;
  license: string;
  licenseUrl?: string;
  attribution: string;
}

interface Catalog {
  sources: Record<string, Omit<DatasetSource, "id">>;
  default?: string;
  libraries: Record<string, { source?: string; blurb?: string }>;
}

/**
 * Where each sample library came from (datasets/sources.json, committed): its license and attribution.
 * Libraries that aren't listed (your own photos) have no source.
 */
export function datasetInfo(library: string): { source: DatasetSource | null; blurb: string | null; isDefault: boolean } {
  const f = join(process.cwd(), "datasets", "sources.json");
  if (!existsSync(f)) return { source: null, blurb: null, isDefault: false };
  const cat = JSON.parse(readFileSync(f, "utf8")) as Catalog;
  const entry = cat.libraries[library];
  const src = entry?.source ? cat.sources[entry.source] : undefined;
  return { source: src ? { id: entry!.source!, ...src } : null, blurb: entry?.blurb ?? null, isDefault: cat.default === library };
}
