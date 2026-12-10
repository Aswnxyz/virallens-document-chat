import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const MODEL_ID = "Xenova/all-MiniLM-L6-v2";
export const MODEL_REVISION = "751bff37182d3f1213fa05d7196b954e230abad9";
export const MODEL_WEIGHTS = "onnx/model_quantized.onnx";
export const MODEL_SHA256 = "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1";
export const MODEL_FILES = [
  "config.json",
  "tokenizer.json",
  "tokenizer_config.json",
  "special_tokens_map.json",
  "vocab.txt",
  MODEL_WEIGHTS,
] as const;

export function localModelRoot(): string {
  return resolve(process.env.EMBEDDING_MODEL_DIR
    ?? fileURLToPath(new URL("../../../.models/", import.meta.url)));
}

export async function verifyModelWeights(path: string): Promise<void> {
  const hasher = createHash("sha256");
  for await (const chunk of createReadStream(path)) hasher.update(chunk);
  if (hasher.digest("hex") !== MODEL_SHA256) throw new Error("MiniLM weights failed SHA-256 verification");
}
