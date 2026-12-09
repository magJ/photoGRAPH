/**
 * Build a query vector without the embedding API, from the pre-embedded tag vocabulary:
 * find the longest known words/phrases in the query and sum their (unit) vectors.
 * Returns null unless the vocabulary covers enough of the query's content words.
 */
const STOP = new Set(["a", "an", "the", "of", "in", "on", "at", "with", "and", "to", "for", "from", "my", "me", "i", "is", "are", "was", "photo", "photos", "picture", "pictures", "image", "images"]);

export interface Composed {
  vector: number[];
  used: string[];
  coverage: number;
}

function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t));
}

/** Every word or phrase (up to three words, and its singular) that composeQueryVector might look up for this text. */
export function candidateKeys(text: string): string[] {
  const toks = contentWords(text);
  if (!toks.length || toks.length > 5) return [];
  const keys = new Set<string>();
  for (let i = 0; i < toks.length; i++)
    for (let n = 1; n <= Math.min(3, toks.length - i); n++) {
      const phrase = toks.slice(i, i + n).join(" ");
      keys.add(phrase);
      if (phrase.endsWith("s")) keys.add(phrase.slice(0, -1));
    }
  return [...keys];
}

export function composeQueryVector(text: string, vocab: Record<string, number[]>, minCoverage = 0.99): Composed | null {
  const toks = contentWords(text);
  if (!toks.length || toks.length > 5) return null;
  const used: string[] = [];
  let covered = 0;
  for (let i = 0; i < toks.length; ) {
    let hit = 0;
    for (let n = Math.min(3, toks.length - i); n >= 1; n--) {
      const phrase = toks.slice(i, i + n).join(" ");
      const singular = phrase.endsWith("s") ? phrase.slice(0, -1) : null;
      const key = vocab[phrase] ? phrase : singular && vocab[singular] ? singular : null;
      if (key) {
        used.push(key);
        hit = n;
        break;
      }
    }
    if (hit) {
      covered += hit;
      i += hit;
    } else i++;
  }
  const coverage = covered / toks.length;
  if (!used.length || coverage < minCoverage) return null;
  const dim = vocab[used[0]].length;
  const sum = new Array<number>(dim).fill(0);
  for (const k of used) for (let d = 0; d < dim; d++) sum[d] += vocab[k][d];
  const norm = Math.sqrt(sum.reduce((s, x) => s + x * x, 0)) || 1;
  return { vector: sum.map((x) => x / norm), used, coverage };
}
