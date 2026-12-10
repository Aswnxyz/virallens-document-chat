import { createHash } from "node:crypto";
import { access, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  localModelRoot,
  MODEL_FILES,
  MODEL_ID,
  MODEL_REVISION,
  MODEL_SHA256,
  MODEL_WEIGHTS,
  verifyModelWeights,
} from "../packages/server/src/model-assets.ts";

for (const filename of MODEL_FILES) {
  const path = join(localModelRoot(), MODEL_ID, filename);
  const exists = await access(path).then(() => true, () => false);
  if (exists) {
    if (filename === MODEL_WEIGHTS) await verifyModelWeights(path);
    continue;
  }

  const url = `https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}/${filename}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`Model asset ${filename} returned HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (filename === MODEL_WEIGHTS && createHash("sha256").update(bytes).digest("hex") !== MODEL_SHA256) {
    throw new Error("Downloaded MiniLM weights failed SHA-256 verification");
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes, { flag: "wx" });
}

console.log(`Local model assets ready for ${MODEL_ID}@${MODEL_REVISION}. Weight SHA-256 verified.`);
