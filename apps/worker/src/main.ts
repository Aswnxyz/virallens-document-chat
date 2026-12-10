import { setTimeout as delay } from "node:timers/promises";
import type { JobWithMetadata } from "pg-boss";
import { createEncoder } from "../../../packages/server/src/encoder.ts";
import { database, INDEX_QUEUE, lockOwner, queue, transaction } from "../../../packages/server/src/runtime-db.ts";
import { chunkPages } from "./chunk.ts";
import { parsePdf } from "./parse-pdf.ts";

type Input = { owner: string; document: string; version: string };
class LostAttempt extends Error {}
const url = process.env.WORKER_DATABASE_URL!;
const pool = database(url);
const boss = queue(url, "worker");
const encoder = createEncoder();

const current = `v.owner_id=$1 AND v.document_id=$2 AND v.id=$3 AND v.job_id=$4 AND v.state='pending'
  AND EXISTS (SELECT 1 FROM documents d WHERE d.owner_id=v.owner_id AND d.id=v.document_id AND d.latest_id=v.id)`;

async function work(job: JobWithMetadata<Input>) {
  const { owner, document, version } = job.data;
  const binding = [owner, document, version, job.id];
  const attempt = [...binding, job.retryCount];
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 175_000);
  const heartbeat = setInterval(() => {
    void boss.touch(INDEX_QUEUE, job).then(({ affected }) => {
      if (affected !== 1) controller.abort();
    }).catch(() => controller.abort());
  }, 10_000);
  try {
    const body = await transaction(pool, async (client, db) => {
      await lockOwner(client, owner);
      if ((await boss.touch(INDEX_QUEUE, job, { db })).affected !== 1) throw new LostAttempt();
      if (!(await client.query(`UPDATE document_versions v SET phase='extracting', attempt=$5 WHERE ${current}`, attempt)).rowCount) {
        if ((await boss.complete(INDEX_QUEUE, job, null, { db })).affected !== 1) throw new LostAttempt();
        return null;
      }
      const { rows } = await client.query("SELECT body FROM document_files WHERE owner_id=$1 AND document_id=$2 AND version_id=$3", binding.slice(0, 3));
      if (!rows[0]) throw new Error("MISSING_FILE");
      return rows[0].body as Buffer;
    });
    if (!body) return;
    const parsed = await parsePdf(body, AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]));
    let error = "error" in parsed ? parsed.error : undefined;
    const pages = "pages" in parsed ? parsed.pages : [];
    const chunks: (Awaited<ReturnType<typeof chunkPages>>[number] & { embedding: number[] })[] = [];
    if (!error) {
      await transaction(pool, async (client, db) => {
        if ((await boss.touch(INDEX_QUEUE, job, { db })).affected !== 1) throw new LostAttempt();
        if (!(await client.query(`UPDATE document_versions v SET phase='embedding' WHERE ${current} AND attempt=$5`, attempt)).rowCount) throw new LostAttempt();
      });
      try {
        const pieces = await chunkPages(pages, encoder.tokens);
        for (let i = 0; i < pieces.length; i += 4) {
          controller.signal.throwIfAborted();
          const batch = pieces.slice(i, i + 4);
          const embeddings = await encoder.embed(batch.map((p) => p.body));
          batch.forEach((piece, index) => chunks.push({ ...piece, embedding: embeddings[index] }));
        }
      } catch (cause) {
        if (!(cause instanceof Error) || !["CHUNK_LIMIT", "TEXT_LIMIT"].includes(cause.message)) throw cause;
        error = cause.message;
      }
    }
    controller.signal.throwIfAborted();
    await transaction(pool, async (client, db) => {
      await lockOwner(client, owner);
      if ((await boss.complete(INDEX_QUEUE, job, error ? { code: error } : null, { db })).affected !== 1) throw new LostAttempt();
      const state = await client.query(`UPDATE document_versions v SET state=$6, phase=NULL, error_code=$7,
        page_count=$8, textless_count=$9, updated_at=now(), indexed_at=CASE WHEN $6='ready' THEN now() END
        WHERE ${current} AND attempt=$5`, [
        ...attempt, error ? "failed" : "ready", error ?? null, pages.length, pages.filter((page) => !page.text).length,
      ]);
      if (state.rowCount !== 1) throw new LostAttempt();
      if (error) return;
      for (const page of pages) {
        await client.query("INSERT INTO document_pages VALUES ($1,$2,$3,$4,$5,$6)", [owner, document, version, page.page, page.text, JSON.stringify(page.lines)]);
      }
      await client.query(`INSERT INTO document_chunks (owner_id,document_id,version_id,page,ordinal,kind,body,embedding)
        SELECT $1,$2,$3,c.page,c.ordinal,c.kind,c.body,c.embedding::text::vector
        FROM jsonb_to_recordset($4::jsonb) AS c(page int,ordinal int,kind text,body text,embedding jsonb)`,
      [owner, document, version, JSON.stringify(chunks)]);
    });
  } catch (error) {
    if (!(error instanceof LostAttempt)) {
      await boss.fail(INDEX_QUEUE, job, { code: controller.signal.aborted ? "INDEX_TIMEOUT" : "INDEX_TRANSIENT" });
    }
  } finally {
    clearInterval(heartbeat);
    clearTimeout(timeout);
  }
}

async function reconcile() {
  const { rows } = await pool.query(`SELECT v.owner_id,v.document_id,v.id,v.job_id FROM document_versions v
    JOIN documents d ON d.owner_id=v.owner_id AND d.id=v.document_id AND d.latest_id=v.id
    WHERE v.state='pending' AND v.updated_at < now() - interval '3 minutes' ORDER BY v.updated_at LIMIT 100`);
  for (const row of rows) {
    const [job] = await boss.findJobs(INDEX_QUEUE, { id: row.job_id });
    if (!job || job.state === "failed" || job.state === "completed" || job.state === "cancelled") {
      await transaction(pool, async (client) => {
        await lockOwner(client, row.owner_id);
        await client.query(`UPDATE document_versions v SET state='failed', phase=NULL, error_code='INDEX_FAILED',
          updated_at=now() WHERE ${current}`, [row.owner_id, row.document_id, row.id, row.job_id]);
      });
    }
  }
}

let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });
try {
  await encoder.ready;
  await boss.start();
  let nextReconcile = 0;
  while (!stopping) {
    try {
      const [job] = await boss.fetch<Input>(INDEX_QUEUE, { batchSize: 1, includeMetadata: true });
      if (job) await work(job);
      if (Date.now() >= nextReconcile) {
        await reconcile();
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
