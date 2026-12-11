// bge-m3 for the Node scripts: the same model as the Worker's AI binding,
// reached through Cloudflare's REST API, because a script on your machine has
// no binding. Used only by npm run embed.
//
// Its credentials come from ONE git-ignored file, .dev.vars.workers-ai:
//   WORKERS_AI_ACCOUNT_ID=<your Cloudflare account id>
//   WORKERS_AI_API_TOKEN=<a token with only the Workers AI permission>
// Deliberately NOT named CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID, and not
// in .env: cf picks up a CLOUDFLARE_API_TOKEN it finds and would use this
// narrow token for deploys too. The file is read with parseEnv, so its values
// never enter process.env, and they are never printed.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { z } from "zod";
import { BGE_M3, checkVectors, EmbeddingError, inBatches } from "../src/embedding.ts";
import type { Embedder } from "./policy-loader.ts";

export const CREDENTIALS_FILE = ".dev.vars.workers-ai";

// What the REST API returns: { success, result: { data: [[...], ...] } }.
const RunResponse = z.object({
  success: z.literal(true),
  result: z.object({ data: z.array(z.array(z.number())) }),
});

export function workersAiFromFile(file: string = CREDENTIALS_FILE): Embedder {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`Can't read ${file}. Create it with WORKERS_AI_ACCOUNT_ID=... and WORKERS_AI_API_TOKEN=... lines.`);
  }
  const vars = parseEnv(text);
  const accountId = vars.WORKERS_AI_ACCOUNT_ID?.trim();
  const token = vars.WORKERS_AI_API_TOKEN?.trim();
  if (!accountId || !/^[0-9a-f]{32}$/.test(accountId)) {
    throw new Error(`${file}: WORKERS_AI_ACCOUNT_ID is missing or isn't a 32-character account id.`);
  }
  if (!token) throw new Error(`${file}: WORKERS_AI_API_TOKEN is missing.`);
  return workersAi(accountId, token);
}

export function workersAi(accountId: string, token: string, fetcher: typeof fetch = fetch): Embedder {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${BGE_M3}`;
  return {
    model: BGE_M3,
    async embed(texts) {
      const vectors: number[][] = [];
      for (const batch of inBatches(texts)) {
        const res = await fetcher(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ text: batch }),
        });
        // Status only: the body of an error can echo the request.
        if (res.status === 401 || res.status === 403) {
          throw new EmbeddingError(`Workers AI refused the token (HTTP ${res.status}). Check that it has the Workers AI permission for this account.`);
        }
        if (!res.ok) throw new EmbeddingError(`Workers AI returned HTTP ${res.status}.`);
        const parsed = RunResponse.safeParse(await res.json());
        if (!parsed.success) throw new EmbeddingError("Workers AI's answer had no vectors.");
        vectors.push(...checkVectors(parsed.data.result.data, batch.length));
      }
      return checkVectors(vectors, texts.length);
    },
  };
}
