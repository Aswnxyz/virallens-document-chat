import { createHash, randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import Busboy from "busboy";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { validId } from "../../../packages/shared/src/g1.ts";
import { MAX_PDF_BYTES } from "../../../packages/shared/src/limits.ts";
import { MODEL_REVISION } from "../../../packages/server/src/model-assets.ts";
import { type database, type Db, INDEX_QUEUE, lockOwner, type queue, transaction } from "../../../packages/server/src/runtime-db.ts";
import { checkPdfInput } from "../../worker/src/pdf-input.ts";
import { HttpError } from "./http.ts";

const maximumRequest = MAX_PDF_BYTES + 16 * 1024;

export async function readUpload(req: Request, replacement = false) {
  const type = req.get("content-type") ?? "";
  if (!/^multipart\/form-data;\s*boundary=(?:"[^"\r\n]{1,70}"|[^;\s]{1,70})$/i.test(type)) throw new HttpError(415, "PDF_UPLOAD_REQUIRED");
  if (Number(req.get("content-length")) > maximumRequest) throw new HttpError(413, "PDF_TOO_LARGE");
  const { bytes, name, expectedLatestVersionId } = await new Promise<{
    bytes: Buffer; name: string; expectedLatestVersionId?: string;
  }>((resolve, reject) => {
    const parser = Busboy({ headers: req.headers, defParamCharset: "utf8",
      limits: { files: 1, fields: replacement ? 1 : 0, fieldSize: 64, parts: replacement ? 3 : 2, fileSize: MAX_PDF_BYTES + 1 } });
    const parts: Buffer[] = [];
    let name: string | undefined;
    let expectedLatestVersionId: string | undefined;
    let received = 0;
    let ended = false;
    const bounded = new Transform({ transform(part: Buffer, _encoding, callback) {
      received += part.length;
      if (received > maximumRequest) callback(new HttpError(413, "PDF_TOO_LARGE"));
      else callback(null, part);
    } });
    const closed = () => finish(new HttpError(400, "INVALID_UPLOAD"));
    const timeout = setTimeout(() => finish(new HttpError(408, "UPLOAD_TIMEOUT")), 30_000);
    function finish(error?: HttpError) {
      if (ended) return;
      ended = true;
      clearTimeout(timeout);
      req.off("close", requestClosed);
      req.unpipe(bounded);
      bounded.unpipe(parser);
      bounded.destroy();
      if (error || name === undefined || (replacement && !expectedLatestVersionId)) {
        if (!req.complete) req.res?.set("Connection", "close");
        parser.destroy();
        reject(error ?? new HttpError(400, name === undefined ? "ONE_PDF_REQUIRED" : "EXPECTED_VERSION_REQUIRED"));
      } else resolve({ bytes: Buffer.concat(parts), name, expectedLatestVersionId });
    }
    const requestClosed = () => { if (!req.complete) closed(); };
    req.on("close", requestClosed);
    bounded.on("error", (error) => finish(error instanceof HttpError ? error : new HttpError(400, "INVALID_UPLOAD")));
    parser.on("error", closed);
    for (const limit of ["filesLimit", "fieldsLimit", "partsLimit"] as const) {
      parser.on(limit, () => finish(new HttpError(400, "ONE_PDF_REQUIRED")));
    }
    parser.on("field", (field, value, info) => {
      if (!replacement || field !== "expectedLatestVersionId" || info.valueTruncated || !validId(value)) {
        finish(new HttpError(400, "EXPECTED_VERSION_REQUIRED"));
        return;
      }
      expectedLatestVersionId = value.toLowerCase();
    });
    parser.on("file", (field, stream, info) => {
      stream.on("error", closed);
      if (field !== "pdf") { finish(new HttpError(400, "ONE_PDF_REQUIRED")); return; }
      name = info.filename;
      stream.on("data", (part: Buffer) => parts.push(part));
      stream.on("limit", () => finish(new HttpError(413, "PDF_TOO_LARGE")));
    });
    parser.on("close", () => finish());
    req.pipe(bounded).pipe(parser);
  });
  if (bytes.length > MAX_PDF_BYTES) throw new HttpError(413, "PDF_TOO_LARGE");
  try { checkPdfInput(bytes); } catch { throw new HttpError(422, "INVALID_PDF"); }
  const filename = Array.from(name.toWellFormed().replace(/[\\/\p{Cc}\p{Cf}]/gu, "_")).slice(0, 160).join("").trim() || "document.pdf";
  return { bytes, filename, ...(expectedLatestVersionId ? { expectedLatestVersionId } : {}) };
}

const summaryColumns = `d.id, v.id AS "versionId", d.title, v.filename, v.number, v.byte_count AS "byteCount",
  v.state, v.updated_at AS "updatedAt", v.error_code AS "errorCode", v.textless_count AS "textlessCount",
  CASE WHEN v.state<>'pending' THEN initcap(v.state) WHEN j.state='retry' THEN 'Retrying'
    WHEN j.state='active' THEN CASE WHEN j.retry_count=v.attempt THEN coalesce(initcap(v.phase),'Indexing') ELSE 'Indexing' END
    ELSE 'Queued' END AS status`;

export function documents(pool: ReturnType<typeof database>, boss: ReturnType<typeof queue>) {
  async function current(client: PoolClient, owner: string, id: string) {
    const { rows: [version] } = await client.query<{
      id: string; title: string; number: number; state: string; job_id: string; error_code: string | null;
    }>(
      "SELECT v.id,d.title,v.number,v.state,v.job_id,v.error_code FROM documents d " +
      "JOIN document_versions v ON (v.owner_id,v.document_id,v.id)=(d.owner_id,d.id,d.latest_id) WHERE d.owner_id=$1 AND d.id=$2",
      [owner, id],
    );
    if (!version) throw new HttpError(404, "DOCUMENT_NOT_FOUND");
    return version;
  }

  async function quota(client: PoolClient, owner: string, bytes: number, addingDocument: boolean) {
    const { rows: [usage] } = await client.query(
      "SELECT (SELECT count(*)::int FROM documents WHERE owner_id=$1) AS documents," +
      " (SELECT coalesce(sum(byte_count),0)::int FROM document_versions WHERE owner_id=$1) AS bytes", [owner],
    );
    if (addingDocument && usage.documents >= 20) throw new HttpError(422, "DOCUMENT_LIMIT");
    if (usage.bytes + bytes > 100 * 1024 * 1024) throw new HttpError(422, "STORAGE_QUOTA_EXCEEDED");
  }

  async function enqueue(db: Db, owner: string, document: string, version: string) {
    const job = await boss.send(INDEX_QUEUE, { owner, document, version }, { db });
    if (!job) throw new Error("ENQUEUE_FAILED");
    return job;
  }

  async function store(client: PoolClient, owner: string, document: string, version: string, job: string,
    number: number, { bytes, filename }: Awaited<ReturnType<typeof readUpload>>) {
    await client.query(
      "INSERT INTO document_versions (id,owner_id,document_id,number,filename,byte_count,sha256,job_id,encoder_revision)" +
      " VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [version, owner, document, number, filename, bytes.length, createHash("sha256").update(bytes).digest(), job, MODEL_REVISION],
    );
    await client.query("INSERT INTO document_files VALUES ($1,$2,$3,$4)", [owner, document, version, bytes]);
  }
  return {
    async upload(owner: string, { bytes, filename }: Awaited<ReturnType<typeof readUpload>>) {
      return transaction(pool, async (client, db) => {
        await lockOwner(client, owner);
        await quota(client, owner, bytes.length, true);
        const id = randomUUID();
        const version = randomUUID();
        const job = await enqueue(db, owner, id, version);
        const title = filename.replace(/\.pdf$/i, "").trim() || filename;
        await client.query("INSERT INTO documents VALUES ($1,$2,$3,$4)", [id, owner, title, version]);
        await store(client, owner, id, version, job, 1, { bytes, filename });
        return { id, version, title };
      });
    },
    async replace(owner: string, id: string, upload: Awaited<ReturnType<typeof readUpload>>) {
      return transaction(pool, async (client, db) => {
        await lockOwner(client, owner);
        const previous = await current(client, owner, id);
        if (previous.id !== upload.expectedLatestVersionId) throw new HttpError(409, "STALE_DOCUMENT_VERSION");
        if (previous.number >= 5) throw new HttpError(409, "VERSION_LIMIT_REACHED");
        await quota(client, owner, upload.bytes.length, false);
        const version = randomUUID();
        if (previous.state === "pending") await boss.deleteJob(INDEX_QUEUE, previous.job_id, { db });
        await client.query("UPDATE document_versions SET state='superseded', phase=NULL, updated_at=now() WHERE owner_id=$1 AND document_id=$2 AND id=$3",
          [owner, id, previous.id]);
        const job = await enqueue(db, owner, id, version);
        await store(client, owner, id, version, job, previous.number + 1, upload);
        await client.query("UPDATE documents SET latest_id=$3 WHERE owner_id=$1 AND id=$2", [owner, id, version]);
        return { id, version, title: previous.title };
      });
    },
    async retry(owner: string, id: string, version: string) {
      return transaction(pool, async (client, db) => {
        await lockOwner(client, owner);
        const previous = await current(client, owner, id);
        if (previous.id !== version.toLowerCase()) throw new HttpError(409, "STALE_DOCUMENT_VERSION");
        if (previous.state !== "failed" || previous.error_code !== "INDEX_FAILED") throw new HttpError(409, "RETRY_UNAVAILABLE");
        await boss.deleteJob(INDEX_QUEUE, previous.job_id, { db });
        const job = await enqueue(db, owner, id, previous.id);
        await client.query(
          "UPDATE document_versions SET state='pending',job_id=$4,phase=NULL,attempt=NULL,error_code=NULL,updated_at=now()" +
          " WHERE owner_id=$1 AND document_id=$2 AND id=$3", [owner, id, previous.id, job],
        );
        return { id, version: previous.id };
      });
    },
    async remove(owner: string, id: string) {
      await transaction(pool, async (client, db) => {
        await lockOwner(client, owner);
        await current(client, owner, id);
        await client.query("DELETE FROM conversations c WHERE c.owner_id=$1 AND EXISTS (" +
          "SELECT 1 FROM conversation_documents cd WHERE cd.owner_id=c.owner_id AND cd.conversation_id=c.id AND cd.document_id=$2)",
        [owner, id]);
        const { rows } = await client.query<{ job_id: string }>(
          "SELECT job_id FROM document_versions WHERE owner_id=$1 AND document_id=$2", [owner, id],
        );
        await boss.deleteJob(INDEX_QUEUE, rows.map((row) => row.job_id), { db });
        await client.query("DELETE FROM documents WHERE owner_id=$1 AND id=$2", [owner, id]);
      });
    },
    async list(owner: string, search: string, offset: number, id?: string) {
      const { rows } = await pool.query(`SELECT ${summaryColumns}
        FROM documents d JOIN document_versions v ON (v.owner_id,v.document_id,v.id)=(d.owner_id,d.id,d.latest_id)
        LEFT JOIN pgboss.job j ON j.name=$5 AND j.id=v.job_id
        WHERE d.owner_id=$1 AND strpos(lower(d.title),lower($2))>0 AND ($4::uuid IS NULL OR d.id=$4)
        ORDER BY v.updated_at DESC,d.id LIMIT 20 OFFSET $3`, [owner, search, offset, id ?? null, INDEX_QUEUE]);
      return rows;
    },
    async versions(owner: string, id: string) {
      const { rows } = await pool.query(`SELECT ${summaryColumns},
        (d.latest_id=v.id) AS current, v.created_at AS "createdAt", v.page_count AS "pageCount",
        coalesce(d.latest_id=v.id AND v.state='failed' AND v.error_code='INDEX_FAILED',false) AS "canRetry"
        FROM documents d JOIN document_versions v ON (v.owner_id,v.document_id)=(d.owner_id,d.id)
        LEFT JOIN pgboss.job j ON j.name=$3 AND j.id=v.job_id
        WHERE d.owner_id=$1 AND d.id=$2 ORDER BY v.number DESC`, [owner, id, INDEX_QUEUE]);
      if (!rows.length) throw new HttpError(404, "DOCUMENT_NOT_FOUND");
      return rows;
    },
    async file(owner: string, id: string, version: string) {
      const { rows: [file] } = await pool.query<{ filename: string; body: Buffer }>(`SELECT v.filename,f.body
        FROM documents d JOIN document_versions v ON (v.owner_id,v.document_id,v.id)=(d.owner_id,d.id,d.latest_id)
        JOIN document_files f ON (f.owner_id,f.document_id,f.version_id)=(v.owner_id,v.document_id,v.id)
        WHERE d.owner_id=$1 AND d.id=$2 AND v.id=$3 AND v.state='ready'`, [owner, id, version]);
      if (!file) throw new HttpError(404, "DOCUMENT_FILE_NOT_FOUND");
      return file;
    },
  };
}
