import { env, pipeline } from "@huggingface/transformers";
import { join } from "node:path";
import { localModelRoot, MODEL_ID, MODEL_WEIGHTS, verifyModelWeights } from "./model-assets.ts";

export async function loadLocalFixtureEncoder() {
  const root = localModelRoot();
  await verifyModelWeights(join(root, MODEL_ID, MODEL_WEIGHTS));
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = root;
  return pipeline("feature-extraction", MODEL_ID, {
    device: "cpu",
    dtype: "q8",
    local_files_only: true,
  });
}
