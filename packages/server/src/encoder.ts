import { loadLocalFixtureEncoder } from "./g0-embedding.ts";
import { EMBEDDING_DIMENSION } from "../../shared/src/limits.ts";

export function createEncoder() {
  const ready = loadLocalFixtureEncoder();
  let pending: Promise<unknown> = Promise.resolve();
  return {
    ready,
    async tokens(text: string) {
      const { tokenizer } = await ready;
      return tokenizer.encode(text, { add_special_tokens: true }).length;
    },
    embed(texts: string[]) {
      const result = pending.then(async () => {
        const encoder = await ready;
        const output = await encoder(texts, { pooling: "mean", normalize: true });
        const vectors = output.tolist() as number[][];
        if (vectors.length !== texts.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSION || !v.every(Number.isFinite))) {
          throw new Error("INVALID_EMBEDDING");
        }
        return vectors;
      });
      pending = result.catch(() => {});
      return result;
    },
  };
}
