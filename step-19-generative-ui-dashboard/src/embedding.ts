// Turning text into vectors: everything that is the same in the Worker and
// in the Node scripts (npm run embed). No Workers-only imports here, so both
// use this very code. The Worker's entry point is embed() in src/embed.ts.
//
// An embedding is a list of numbers that stands for a text's MEANING: texts
// that mean similar things get vectors that point in similar directions, so
// "can I knock 10% off?" lands near "the most a sales rep may discount is
// 10%" even though they share almost no words (book lessons 19.13 to 19.16).
//
// The one rule that matters most: a question and a passage can only be
// compared if the SAME model embedded both. Each model has its own "map" of
// meaning; number 17 of a bge-m3 vector means nothing to any other model,
// even one that also returns 1,024 numbers. So every stored vector carries
// the name of the model that made it (embedding_model, migration 008), and a
// search only compares vectors made by the model it is using.

// The real model: BAAI's bge-m3 on Workers AI. 1,024 numbers per text, which
// is why the database columns are vector(1024).
export const BGE_M3 = "@cf/baai/bge-m3";
export const DIMENSIONS = 1024;

// The test embedder's name, stored beside its vectors exactly like a real
// model's, so a test vector can never be compared with a bge-m3 one.
export const TEST_EMBEDDER = "test-lexicon-v1";

// Which embedder to use: "bge-m3" everywhere real, "test" in the unit tests
// and CI (no network, no Cloudflare login, same answer every run).
export type EmbedderName = "bge-m3" | "test";

export function modelFor(embedder: EmbedderName): string {
  return embedder === "test" ? TEST_EMBEDDER : BGE_M3;
}

export function embedderFromSetting(value: string | undefined): EmbedderName {
  if (value === "bge-m3" || value === "test") return value;
  // Fail loudly: a typo here must not quietly fall back to another model.
  throw new EmbeddingError(`EMBEDDER must be "bge-m3" or "test", not "${value ?? ""}".`);
}

// The threshold: the lowest similarity (1 = same meaning) a passage needs to
// be used. Below it the search ABSTAINS instead of offering the closest
// passage, because the closest is not the same as "covered".
//
// It belongs to a MODEL: each model spreads its scores differently, so one
// number can't serve two models. bge-m3's starting values come from real
// scores on step-08-dev (NOTES.md): covered policy questions scored 0.66 to
// 0.84, off-topic ones 0.34 to 0.49, and "free delivery?" (not in the
// policies) 0.554. Product searches that should match scored 0.50 to 0.62,
// and "a laptop charger" 0.448, so 0.45 was too close; 0.48 abstains on it.
// Instruction 7's question set tunes them; change them only with its
// numbers in front of you.
const THRESHOLDS: Record<string, { policy: number; product: number }> = {
  [BGE_M3]: { policy: 0.6, product: 0.48 },
  // The test embedder counts shared words, so its scores sit on another
  // scale: on the sample policies, covered test questions score 0.375 or
  // more, off-topic ones 0.218 or less. 0.3 sits between them.
  [TEST_EMBEDDER]: { policy: 0.3, product: 0.3 },
};

export function thresholdsFor(model: string): { policy: number; product: number } {
  const t = THRESHOLDS[model];
  // A model with no threshold must not search with some other model's.
  if (!t) throw new EmbeddingError(`No search threshold is set for the model ${model}.`);
  return t;
}

// Thrown when embedding fails or returns something unusable. Its message is
// ours (never the model's input text), so it is safe to log.
export class EmbeddingError extends Error {}

// bge-m3 takes a batch of texts per call. Batches of 50 keep each request
// well inside Workers AI's limits while needing only one call for the
// dozen-or-so rules a company has.
export const BATCH_SIZE = 50;

export function inBatches<T>(items: readonly T[], size: number = BATCH_SIZE): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}

// The check every embedder's output goes through before anything is stored
// or searched. Exactly one vector per text, each exactly 1,024 finite
// numbers. A short or broken vector would not crash anything later: it would
// just make search quietly wrong, so we stop here instead.
export function checkVectors(vectors: unknown, expectedCount: number): number[][] {
  if (!Array.isArray(vectors)) throw new EmbeddingError("The embedder returned no list of vectors.");
  if (vectors.length !== expectedCount) {
    throw new EmbeddingError(`Asked for ${expectedCount} vectors, got ${vectors.length}.`);
  }
  return vectors.map((v, i) => {
    if (!Array.isArray(v)) throw new EmbeddingError(`Vector ${i + 1} is not a list of numbers.`);
    if (v.length !== DIMENSIONS) {
      throw new EmbeddingError(`Vector ${i + 1} has ${v.length} numbers; the database needs exactly ${DIMENSIONS}.`);
    }
    if (!v.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new EmbeddingError(`Vector ${i + 1} contains something that isn't a finite number.`);
    }
    return v as number[];
  });
}

// pgvector reads a vector as text in the form "[0.1,0.2,...]". Sent as a
// query parameter ($1::vector), never pasted into the SQL.
export function toPgVector(vector: readonly number[]): string {
  return `[${vector.join(",")}]`;
}

// --- The test embedder -------------------------------------------------------
//
// A stand-in for bge-m3 in tests and CI. It does NOT understand meaning; it
// counts words. Each word goes through a small synonym list (so "price cut"
// and "discount" count as the same word), then is hashed into one of the
// 1,024 slots. Texts that share words share slots, so they point in similar
// directions. Deterministic: the same text gives the same vector every time,
// on every machine, so a ranking test can't flake.
//
// It is good enough to test the PLUMBING (splitting, storing, the company
// filter, the threshold, abstaining). How well real search works is measured
// with the real model, by the question set (instruction 7).

// Words that carry no meaning for search.
const STOPWORDS = new Set(
  "a an and are as at be by can do does for from has have how i if in is it its may me my of on or our so than that the their them then there they this to up was we what when which who will with you your".split(
    " ",
  ),
);

// Different words for the same idea, mapped to one word. Kept small and
// about sales policies only: this is a test fixture, not a thesaurus.
const SYNONYMS: Record<string, string> = {
  // discounts
  discounts: "discount", discounted: "discount", markdown: "discount", reduction: "discount",
  rebate: "discount", cut: "discount", knock: "discount", off: "discount", percent: "discount", "%": "discount",
  // returns and refunds
  returns: "return", returned: "return", returning: "return", refund: "return", refunds: "return",
  exchange: "return", back: "return", damaged: "return", faulty: "return", broken: "return",
  // credit and payment terms
  credit: "credit", terms: "credit", invoice: "credit", invoices: "credit", pay: "payment", paying: "payment",
  payments: "payment", owe: "payment", overdue: "late", late: "late",
  // who approves
  manager: "approve", approval: "approve", approves: "approve", approved: "approve", sign: "approve",
  // customers
  customers: "customer", client: "customer", clients: "customer", buyer: "customer", buyers: "customer",
  // time
  days: "day", weeks: "week", months: "month",
  // orders
  orders: "order", ordered: "order", purchase: "order", bulk: "large", wholesale: "large", big: "large",
};

function wordsOf(text: string): string[] {
  const words = text.toLowerCase().replace(/%/g, " % ").match(/[a-z]+|%/g) ?? [];
  return words.filter((w) => !STOPWORDS.has(w)).map((w) => SYNONYMS[w] ?? w);
}

// FNV-1a: a tiny, well-known string hash. Any stable hash would do.
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function testEmbed(texts: readonly string[]): number[][] {
  return texts.map((text) => {
    const v = new Array<number>(DIMENSIONS).fill(0);
    const words = wordsOf(text);
    // A text with no meaningful words still gets a valid (non-zero) vector;
    // cosine distance is undefined for an all-zero one.
    for (const w of words.length > 0 ? words : ["(empty)"]) v[fnv1a(w) % DIMENSIONS]! += 1;
    // Scale to length 1, as real embedding models do, so cosine distance and
    // the threshold behave the same way for both.
    const length = Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
    return v.map((x) => x / length);
  });
}

// Cosine similarity of two vectors: 1 means the same direction (same
// meaning), 0 means unrelated. pgvector's <=> operator returns the cosine
// DISTANCE, which is 1 minus this. Used by the tests, never by search (the
// database does that).
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
