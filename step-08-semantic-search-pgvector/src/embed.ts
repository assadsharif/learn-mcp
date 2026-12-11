// The Worker's one way to turn text into vectors:
//
//   const { model, vectors } = await embed(["can I give 12% off?"]);
//
// Deployed (EMBEDDER = "bge-m3"), it calls @cf/baai/bge-m3 through the AI
// binding: no API key, the binding is the permission. In tests and CI
// (EMBEDDER = "test", set in vitest.config.ts) it uses the deterministic test
// embedder and never touches env.AI, so no test needs the network.
//
// Every result goes through checkVectors: exactly one vector per text and
// 1,024 numbers in each, or it throws. It never returns a partial answer.
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  BGE_M3,
  checkVectors,
  EmbeddingError,
  embedderFromSetting,
  inBatches,
  modelFor,
  testEmbed,
} from "./embedding";

export interface Embedded {
  model: string; // stored beside each vector, and matched by every search
  vectors: number[][];
}

// What bge-m3 returns for { text: [...] }: the vectors in `data`. Anything
// else (an error shape, a different model's output) fails the parse.
const BgeM3Output = z.object({ data: z.array(z.array(z.number())) });

// The model embed() will use right now, known without calling it: lets a
// caller check what is already stored before paying for a model call.
export function currentModel(): string {
  return modelFor(embedderFromSetting(env.EMBEDDER));
}

export async function embed(texts: readonly string[]): Promise<Embedded> {
  if (texts.length === 0) throw new EmbeddingError("Nothing to embed.");
  if (texts.some((t) => t.trim() === "")) throw new EmbeddingError("Can't embed an empty text.");

  const embedder = embedderFromSetting(env.EMBEDDER);
  if (embedder === "test") return { model: modelFor("test"), vectors: checkVectors(testEmbed(texts), texts.length) };

  const vectors: number[][] = [];
  for (const batch of inBatches(texts)) {
    let raw: unknown;
    try {
      raw = await env.AI.run(BGE_M3, { text: batch });
    } catch {
      // The binding's error can quote our input; keep it out of the message.
      throw new EmbeddingError("Workers AI could not embed the text. Try again in a moment.");
    }
    const parsed = BgeM3Output.safeParse(raw);
    if (!parsed.success) throw new EmbeddingError("Workers AI returned no vectors.");
    vectors.push(...checkVectors(parsed.data.data, batch.length));
  }
  return { model: BGE_M3, vectors: checkVectors(vectors, texts.length) };
}
