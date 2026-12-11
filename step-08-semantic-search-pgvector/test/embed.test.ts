// embed() inside the Workers runtime. vitest.config.ts sets EMBEDDER to
// "test", so this proves the tests (and CI) never call Workers AI: the AI
// binding is declared but never used here.
import { describe, expect, it } from "vitest";
import { embed } from "../src/embed";
import { DIMENSIONS, EmbeddingError, TEST_EMBEDDER } from "../src/embedding";

describe("embed() in the Worker", () => {
  it("uses the test embedder in tests, with 1,024 numbers per text", async () => {
    const { model, vectors } = await embed(["Can I give 12% off?", "Returns within 14 days."]);
    expect(model).toBe(TEST_EMBEDDER);
    expect(vectors).toHaveLength(2);
    for (const v of vectors) expect(v).toHaveLength(DIMENSIONS);
  });

  it("refuses nothing-to-embed and empty texts", async () => {
    await expect(embed([])).rejects.toThrow(EmbeddingError);
    await expect(embed(["fine", "   "])).rejects.toThrow(EmbeddingError);
  });
});
