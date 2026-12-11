import { setTimeout as delay } from "node:timers/promises";
import { createEncoder } from "../../../packages/server/src/encoder.ts";
import { database, INDEX_QUEUE, queue } from "../../../packages/server/src/runtime-db.ts";
import { indexJob, reconcileIndex, type IndexInput } from "./indexing.ts";

const url = process.env.WORKER_DATABASE_URL!;
const pool = database(url);
const boss = queue(url, "worker");
const encoder = createEncoder();
let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });
try {
  await encoder.ready;
  await boss.start();
  let nextReconcile = 0;
  while (!stopping) {
    try {
      const [job] = await boss.fetch<IndexInput>(INDEX_QUEUE, { batchSize: 1, includeMetadata: true });
      if (job) await indexJob({ pool, boss, encoder }, job);
      if (Date.now() >= nextReconcile) {
        await reconcileIndex(pool, boss);
        nextReconcile = Date.now() + 10_000;
      }
    } catch { console.error("INDEX_LOOP_ERROR"); }
    if (!stopping) await delay(2000);
  }
} catch {
  console.error("WORKER_START_FAILED");
  process.exitCode = 1;
} finally {
  await boss.stop();
  await pool.end();
}
