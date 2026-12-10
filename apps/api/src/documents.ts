import { createHash, randomUUID } from "node:crypto";
import { Transform } from "node:stream";
import Busboy from "busboy";
import type { Request } from "express";
import { MAX_PDF_BYTES } from "../../../packages/shared/src/limits.ts";
import { MODEL_REVISION } from "../../../packages/server/src/model-assets.ts";
import { type database, INDEX_QUEUE, lockOwner, type queue, transaction } from "../../../packages/server/src/runtime-db.ts";
import { checkPdfInput } from "../../worker/src/pdf-input.ts";
import { HttpError } from "./http.ts";

const maximumRequest = MAX_PDF_BYTES + 16 * 1024;

export async function readUpload(req: Request) {
  const type = req.get("content-type") ?? "";
  if (!/^multipart\/form-data;\s*boundary=(?:"[^"\r\n]{1,70}"|[^;\s]{1,70})$/i.test(type)) throw new HttpError(415, "PDF_UPLOAD_REQUIRED");
  if (Number(req.get("content-length")) > maximumRequest) throw new HttpError(413, "PDF_TOO_LARGE");
  const { bytes, name } = await new Promise<{ bytes: Buffer; name: string }>((resolve, reject) => {
    const parser = Busboy({ headers: req.headers, defParamCharset: "utf8",
      limits: { files: 1, fields: 0, parts: 2, fileSize: MAX_PDF_BYTES + 1 } });
    const parts: Buffer[] = [];
    let name: string | undefined;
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
      if (error || name === undefined) {
        if (!req.complete) req.res?.set("Connection", "close");
        parser.destroy();
        reject(error ?? new HttpError(400, "ONE_PDF_REQUIRED"));
      } else resolve({ bytes: Buffer.concat(parts), name });
    }
    const requestClosed = () => { if (!req.complete) closed(); };
    req.on("close", requestClosed);
    bounded.on("error", (error) => finish(error instanceof HttpError ? error : new HttpError(400, "INVALID_UPLOAD")));
    parser.on("error", closed);
    for (const limit of ["filesLimit", "fieldsLimit", "partsLimit"] as const) {
      parser.on(limit, () => finish(new HttpError(400, "ONE_PDF_REQUIRED")));
    }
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
  return { bytes, filename };
}

const summaryColumns = `d.id, d.title, v.filename, v.number, v.byte_count AS "byteCount",
  v.state, v.updated_at AS "updatedAt", v.error_code AS "errorCode", v.textless_count AS "textlessCount",
  CASE WHEN v.state<>'pending' THEN initcap(v.state) WHEN j.state='retry' THEN 'Retrying'
    WHEN j.state='active' THEN CASE WHEN j.retry_count=v.attempt THEN coalesce(initcap(v.phase),'Indexing') ELSE 'Indexing' END
    ELSE 'Queued' END AS status`;

export function documents(pool: ReturnType<typeof database>, boss: ReturnType<typeof queue>) {
  return {
    async upload(owner: string, { bytes, filename }: Awaited<ReturnType<typeof readUpload>>) {
      return transaction(pool, async (client, db) => {
        await lockOwner(client, owner);
        const { rows: [quota] } = await client.query(`SELECT
          (SELECT count(*)::int FROM documents WHERE owner_id=$1) AS documents,
          (SELECT coalesce(sum(byte_count), 0)::int FROM document_versions WHERE owner_id=$1) AS bytes`, [owner]);
        if (quota.documents >= 20) throw new HttpError(422, "DOCUMENT_LIMIT");
        if (quota.bytes + bytes.length > 100 * 1024 * 1024) throw new HttpError(422, "STORAGE_QUOTA_EXCEEDED");
        const id = randomUUID();
        const version = randomUUID();
        const job = await boss.send(INDEX_QUEUE, { owner, document: id, version }, { db });
        if (!job) throw new Error("ENQUEUE_FAILED");
        const title = filename.replace(/\.pdf$/i, "").trim() || filename;
        await client.query("INSERT INTO documents VALUES ($1,$2,$3,$4)", [id, owner, title, version]);
        await client.query(`INSERT INTO document_versions
          (id,owner_id,document_id,number,filename,byte_count,sha256,job_id,encoder_revision)
          VALUES ($1,$2,$3,1,$4,$5,$6,$7,$8)`,
        [version, owner, id, filename, bytes.length, createHash("sha256").update(bytes).digest(), job, MODEL_REVISION]);
        await client.query("INSERT INTO document_files VALUES ($1,$2,$3,$4)", [owner, id, version, bytes]);
        return { id, version, title };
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
  };
}
