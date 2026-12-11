import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { conversations } from "../../apps/api/src/conversations.ts";
import { documents } from "../../apps/api/src/documents.ts";
import { HttpError } from "../../apps/api/src/http.ts";
import { provider } from "../../apps/api/src/provider.ts";
import { indexJob, reconcileIndex, type IndexInput } from "../../apps/worker/src/indexing.ts";
import { parsePdf } from "../../apps/worker/src/parse-pdf.ts";
import { MAX_PDF_BYTES } from "../../packages/shared/src/limits.ts";
import { database, INDEX_QUEUE, queue, transaction } from "../../packages/server/src/runtime-db.ts";
import { fixturePdf } from "./fixtures.ts";

assert.match(process.env.G2_ISOLATED_PROJECT ?? "", /^virallens-g2-[0-9a-f]{12}$/);
assert.equal(process.env.EXPECTED_PROVIDER, "mock");

const admin = database(process.env.MIGRATION_DATABASE_URL!);
const api = database(process.env.API_DATABASE_URL!);
const worker = database(process.env.WORKER_DATABASE_URL!);
const sender = queue(process.env.API_DATABASE_URL!, "api");
// The Compose worker is stopped for this suite. Disable queue supervision so the
// test can advance retry timestamps without another process claiming the fixtures.
const scheduler = queue(process.env.WORKER_DATABASE_URL!, "api");
const library = documents(api, sender);
const mock = provider({ LLM_PROVIDER: "mock" });
const input = { bytes: Buffer.from(fixturePdf(["Orchid survey counted 31 specimens."])), filename: "fixture.pdf" };
const vector = [1, ...Array<number>(383).fill(0)];
const encoder = {
  tokens: async (text: string) => text.split(/\s+/).length + 2,
  embed: async (texts: string[]) => texts.map(() => vector),
};
const deps = { pool: worker, boss: scheduler, encoder };
const createUser = async () => (await admin.query<{ id: string }>(
  "INSERT INTO users (email,password_hash) VALUES ($1,'synthetic-fixture') RETURNING id",
  [`g2-db-${randomUUID()}@example.test`],
)).rows[0].id;
const matches = (status: number, code: string) => (error: unknown) =>
  error instanceof HttpError && error.status === status && error.code === code;

async function claim(version: string) {
  const [job] = await scheduler.fetch<IndexInput>(INDEX_QUEUE, { includeMetadata: true, batchSize: 1 });
  assert.ok(job, "Expected job for fixture");
  assert.equal(job.data.version, version);
  return job;
}
async function jobId(version: string) {
  const result = await admin.query<{ job_id: string }>("SELECT job_id FROM document_versions WHERE id=$1", [version]);
  assert.equal(result.rowCount, 1);
  return result.rows[0].job_id;
}
async function expedite(id: string) {
  assert.equal((await admin.query("UPDATE pgboss.job SET start_after=now() WHERE name=$1 AND id=$2 AND state='retry'", [INDEX_QUEUE, id])).rowCount, 1);
}
async function persistedCounts(document: string) {
  const { rows: [row] } = await admin.query(`SELECT
    (SELECT count(*)::int FROM documents WHERE id=$1) AS documents,
    (SELECT count(*)::int FROM document_versions WHERE document_id=$1) AS versions,
    (SELECT count(*)::int FROM document_files WHERE document_id=$1) AS files,
    (SELECT count(*)::int FROM document_pages WHERE document_id=$1) AS pages,
    (SELECT count(*)::int FROM document_chunks WHERE document_id=$1) AS chunks,
    (SELECT count(*)::int FROM conversation_documents WHERE document_id=$1) AS bindings,
    (SELECT count(*)::int FROM message_citations WHERE document_id=$1) AS citations,
    (SELECT count(*)::int FROM pgboss.job WHERE name=$2 AND data->>'document'=$1::text) AS jobs`, [document, INDEX_QUEUE]);
  return row;
}
async function deleted(document: string) {
  assert.deepEqual(await persistedCounts(document), {
    documents: 0, versions: 0, files: 0, pages: 0, chunks: 0, bindings: 0, citations: 0, jobs: 0,
  });
}

async function rehearseUpgrade() {
  await admin.query("CREATE DATABASE g2_upgrade_fixture");
  const url = new URL(process.env.MIGRATION_DATABASE_URL!);
  url.pathname = "/g2_upgrade_fixture";
  const upgrade = database(url.toString());
  const document = randomUUID();
  const version = randomUUID();
  const updated = "2026-01-01T00:00:00.000Z";
  try {
    await transaction(upgrade, async (client) => {
      await client.query(await readFile(new URL("../../database/migrations/001_g1.sql", import.meta.url), "utf8"));
      const { rows: [{ id }] } = await client.query("INSERT INTO users(email,password_hash) VALUES ('upgrade@example.test','fixture') RETURNING id");
      await client.query("INSERT INTO documents VALUES ($1,$2,'Upgrade fixture',$3)", [document, id, version]);
      await client.query(`INSERT INTO document_versions
        (id,owner_id,document_id,number,filename,byte_count,sha256,state,job_id,encoder_revision,updated_at)
        VALUES ($1,$2,$3,1,'fixture.pdf',$4,$5,'ready',$6,'fixture',$7)`,
      [version, id, document, input.bytes.length, Buffer.alloc(32), randomUUID(), updated]);
      await client.query("INSERT INTO document_files VALUES ($1,$2,$3,$4)", [id, document, version, input.bytes]);
    });
    await upgrade.query(await readFile(new URL("../../database/migrations/002_g2.sql", import.meta.url), "utf8"));
    const { rows: [migrated] } = await upgrade.query(`SELECT d.latest_id,v.created_at,v.updated_at,v.state,f.body
      FROM documents d JOIN document_versions v ON (v.owner_id,v.document_id,v.id)=(d.owner_id,d.id,d.latest_id)
      JOIN document_files f ON (f.owner_id,f.document_id,f.version_id)=(v.owner_id,v.document_id,v.id) WHERE d.id=$1`, [document]);
    assert.equal(migrated.latest_id, version);
    assert.equal(migrated.created_at.toISOString(), updated);
    assert.equal(migrated.state, "ready");
    assert.deepEqual(migrated.body, input.bytes);
    console.log("PASS G2 migration on a populated G1 schema preserves the version pointer and PDF bytes");
  } finally {
    await upgrade.end();
    await admin.query("DROP DATABASE g2_upgrade_fixture");
  }
}

try {
  await Promise.all([sender.start(), scheduler.start()]);
  await rehearseUpgrade();
  const owner = await createUser();
  const other = await createUser();

  // Roll back a send if file acceptance fails after both entities and job were written.
  await admin.query(`CREATE FUNCTION lens.g2_reject_fixture_file() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'synthetic insert failure'; END; $$;
    CREATE TRIGGER g2_reject_fixture_file BEFORE INSERT ON lens.document_files
    FOR EACH ROW EXECUTE FUNCTION lens.g2_reject_fixture_file()`);
  try { await assert.rejects(library.upload(owner, input), /synthetic insert failure/); }
  finally { await admin.query("DROP TRIGGER g2_reject_fixture_file ON document_files; DROP FUNCTION lens.g2_reject_fixture_file()"); }
  assert.equal((await admin.query("SELECT id FROM documents WHERE owner_id=$1", [owner])).rowCount, 0);
  assert.equal((await admin.query("SELECT id FROM pgboss.job WHERE data->>'owner'=$1", [owner])).rowCount, 0);

  const rollback = await library.upload(owner, input);
  await assert.rejects(api.query("UPDATE document_versions SET byte_count=1 WHERE id=$1", [rollback.version]), { code: "42501" });
  await assert.rejects(worker.query("SELECT password_hash FROM users LIMIT 0"), { code: "42501" });
  await assert.rejects(api.query("INSERT INTO document_files VALUES ($1,$2,$3,$4)",
    [other, rollback.id, randomUUID(), input.bytes]), { code: "23503" });

  const first = await claim(rollback.version);
  await indexJob({ ...deps, encoder: { ...encoder, embed: async () => [[1]] } }, first);
  const aborted = await persistedCounts(rollback.id);
  assert.equal(aborted.pages, 0);
  assert.equal(aborted.chunks, 0);
  assert.equal((await library.versions(owner, rollback.id))[0].status, "Retrying");
  await expedite(first.id);
  const second = await claim(rollback.version);
  assert.equal(second.id, first.id);
  assert.ok(second.retryCount > first.retryCount);
  let staleParsed = false;
  await indexJob({ ...deps, parse: async (...args) => { staleParsed = true; return parsePdf(...args); } }, first);
  assert.equal(staleParsed, false);
  await indexJob(deps, second);
  assert.equal((await library.versions(owner, rollback.id))[0].state, "ready");
  assert.ok((await persistedCounts(rollback.id)).chunks > 0);
  console.log("PASS G2 PostgreSQL grants, ownership FK, atomic enqueue, publication rollback and stale attempt fencing");

  const pendingReplacement = await library.upload(owner, input);
  const replaceJob = await claim(pendingReplacement.version);
  const replaceEntered = Promise.withResolvers<void>();
  const replaceRelease = Promise.withResolvers<void>();
  const parsing = indexJob({ ...deps, parse: async (...args) => {
    replaceEntered.resolve();
    await replaceRelease.promise;
    return parsePdf(...args);
  } }, replaceJob);
  await replaceEntered.promise;
  const newer = await library.replace(owner, pendingReplacement.id, { ...input, expectedLatestVersionId: pendingReplacement.version });
  replaceRelease.resolve();
  await parsing;
  assert.equal((await scheduler.findJobs(INDEX_QUEUE, { id: replaceJob.id })).length, 0);
  assert.equal((await persistedCounts(pendingReplacement.id)).chunks, 0);
  await indexJob(deps, await claim(newer.version));

  const active = await library.upload(owner, input);
  const activeJob = await claim(active.version);
  const activeEntered = Promise.withResolvers<void>();
  const activeRelease = Promise.withResolvers<void>();
  const running = indexJob({ ...deps, parse: async (...args) => {
    activeEntered.resolve();
    await activeRelease.promise;
    return parsePdf(...args);
  } }, activeJob);
  await activeEntered.promise;
  await library.remove(owner, active.id);
  activeRelease.resolve();
  await running;
  await deleted(active.id);

  const recovery = await library.upload(owner, input);
  const failedId = await jobId(recovery.version);
  for (let i = 0; i < 3; i++) {
    const job = await claim(recovery.version);
    await indexJob({ ...deps, parse: async () => { throw new Error("synthetic transient parser failure"); } }, job);
    if (i < 2) await expedite(failedId);
  }
  assert.equal((await scheduler.findJobs(INDEX_QUEUE, { id: failedId }))[0].state, "failed");
  await admin.query("UPDATE document_versions SET updated_at=now()-interval '4 minutes' WHERE id=$1", [recovery.version]);
  await reconcileIndex(worker, scheduler);
  assert.equal((await library.versions(owner, recovery.id))[0].canRetry, true);
  const retries = await Promise.allSettled([library.retry(owner, recovery.id, recovery.version), library.retry(owner, recovery.id, recovery.version)]);
  assert.equal(retries.filter((item) => item.status === "fulfilled").length, 1);
  const rejected = retries.find((item) => item.status === "rejected") as PromiseRejectedResult;
  assert.ok(matches(409, "RETRY_UNAVAILABLE")(rejected.reason));
  const retryJob = await claim(recovery.version);
  assert.notEqual(retryJob.id, failedId);
  assert.equal((await scheduler.findJobs(INDEX_QUEUE, { id: failedId })).length, 0);
  await indexJob(deps, retryJob);
  const [recovered] = await library.versions(owner, recovery.id);
  assert.equal(recovered.number, 1);
  assert.equal(recovered.state, "ready");
  assert.deepEqual((await library.file(owner, recovery.id, recovery.version)).body, input.bytes);
  console.log("PASS G2 active worker replacement and deletion, retry exhaustion and same-version recovery");

  const chats = conversations(api, encoder, mock);
  const savedChat = await chats.create(owner, [rollback.id, recovery.id]);
  await chats.answer(owner, savedChat.id, randomUUID(), "What did the Orchid survey count?");
  const gone = await chats.create(owner, [rollback.id]);
  const changing = await chats.create(owner, [pendingReplacement.id]);
  async function interrupt(id: string, mutate: () => Promise<unknown>, expected: (reason: unknown) => boolean) {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const fenced = conversations(api, encoder, {
      async generate(...args) {
        await args[3]();
        entered.resolve();
        await release.promise;
        return mock.generate(args[0], args[1], args[2], async () => {});
      },
    });
    const response = fenced.answer(owner, id, randomUUID(), "How many Orchid specimens?");
    const rejected = assert.rejects(response, expected);
    try {
      await Promise.race([entered.promise, response.then(() => { throw new Error("Provider gate was bypassed"); })]);
      await mutate();
    } finally { release.resolve(); }
    await rejected;
  }
  await interrupt(changing.id, () => library.replace(owner, pendingReplacement.id, { ...input, expectedLatestVersionId: newer.version }),
    matches(409, "CONVERSATION_READ_ONLY"));
  assert.deepEqual((await chats.detail(owner, changing.id)).turns, []);
  const deletedChatIds = [gone.id, savedChat.id];
  await interrupt(gone.id, () => library.remove(owner, rollback.id), matches(404, "CONVERSATION_NOT_FOUND"));
  await deleted(rollback.id);
  for (const table of ["conversations", "messages", "message_citations"]) {
    const column = table === "conversations" ? "id" : "conversation_id";
    assert.equal((await admin.query(`SELECT 1 FROM ${table} WHERE ${column}=ANY($1::uuid[])`, [deletedChatIds])).rowCount, 0);
  }
  await library.remove(owner, pendingReplacement.id);
  await library.remove(owner, recovery.id);
  console.log("PASS G2 inference races, multi-document conversation purge and physical live-record deletion");

  const quotaOwner = await createUser();
  const seeds: string[] = [];
  await transaction(admin, async (client) => {
    for (let number = 0; number < 9; number++) {
      const document = randomUUID();
      const version = randomUUID();
      seeds.push(document);
      await client.query("INSERT INTO documents VALUES ($1,$2,'Synthetic quota fixture',$3)", [document, quotaOwner, version]);
      await client.query(`INSERT INTO document_versions
        (id,owner_id,document_id,number,filename,byte_count,sha256,state,job_id,encoder_revision)
        VALUES ($1,$2,$3,1,'fixture.pdf',$4,$5,'failed',$6,'fixture')`,
      [version, quotaOwner, document, MAX_PDF_BYTES, Buffer.alloc(32), randomUUID()]);
      await client.query(`INSERT INTO document_files VALUES ($1,$2,$3,
        $4::bytea || convert_to(repeat(' ', $5::int-octet_length($4::bytea)), 'UTF8'))`,
      [quotaOwner, document, version, input.bytes, MAX_PDF_BYTES]);
    }
  });
  const large = { bytes: Buffer.from(fixturePdf(["Synthetic quota test."], 6 * 1024 * 1024)), filename: "fixture.pdf" };
  const competing = await Promise.allSettled([library.upload(quotaOwner, large), library.upload(quotaOwner, large)]);
  const added = competing.find((item) => item.status === "fulfilled");
  assert.ok(added);
  assert.equal(competing.filter((item) => item.status === "fulfilled").length, 1);
  const over = competing.find((item) => item.status === "rejected") as PromiseRejectedResult;
  assert.ok(matches(422, "STORAGE_QUOTA_EXCEEDED")(over.reason));
  const before = await library.versions(quotaOwner, seeds[0]);
  await assert.rejects(library.replace(quotaOwner, seeds[0], { ...large, expectedLatestVersionId: before[0].versionId }),
    matches(422, "STORAGE_QUOTA_EXCEEDED"));
  assert.deepEqual(await library.versions(quotaOwner, seeds[0]), before);
  for (const id of [...seeds, added.value.id]) await library.remove(quotaOwner, id);
  const countOwner = await createUser();
  const countDocs = [];
  for (let i = 0; i < 20; i++) countDocs.push(await library.upload(countOwner, input));
  await assert.rejects(library.upload(countOwner, input), matches(422, "DOCUMENT_LIMIT"));
  assert.equal((await admin.query("SELECT id FROM pgboss.job WHERE data->>'owner'=$1", [countOwner])).rowCount, 20);
  for (const doc of countDocs) await library.remove(countOwner, doc.id);
  console.log("PASS G2 concurrent storage quota, rejected replacement preservation and 20-document quota");
} finally {
  await Promise.allSettled([sender.stop(), scheduler.stop(), admin.end(), api.end(), worker.end()]);
}
