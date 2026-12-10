import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { PgBoss, type Db } from "pg-boss";
import { EMBEDDING_DIMENSION } from "../../shared/src/limits.ts";

const queue = "g0_index_fixture";
const roles = ["migrator", "api", "worker"] as const;
type Role = typeof roles[number];

function connection(role: Role) {
  const password = process.env[`VIRALLENS_G0_${role.toUpperCase()}_PASSWORD`];
  if (!password) throw new Error(`Missing G0 ${role} password`);
  return { host: "db", database: "virallens_g0", user: `g0_${role}`, password };
}

function makePool(role: Role) {
  return new pg.Pool({ ...connection(role), max: 4, connectionTimeoutMillis: 5000 });
}

function makeBoss(role: Role) {
  return new PgBoss({
    ...connection(role),
    max: 4,
    connectionTimeoutMillis: 5000,
    migrate: role === "migrator",
    supervise: false,
    schedule: false,
  });
}

async function transaction<T>(
  pool: pg.Pool,
  run: (client: pg.PoolClient, db: Db) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const value = await run(client, { executeSql: (sql, args) => client.query(sql, args) });
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function bootstrap() {
  const pool = makePool("migrator");
  const boss = makeBoss("migrator");
  try {
    await pool.query("CREATE EXTENSION IF NOT EXISTS vector");
    await boss.start();
    await boss.createQueue(queue);
    await transaction(pool, async (client) => {
      for (const role of ["api", "worker"] as const) {
        const { user, password } = connection(role);
        const { rows } = await client.query(
          "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists",
          [user],
        );
        const statement = rows[0].exists ? "ALTER ROLE %I PASSWORD %L" : "CREATE ROLE %I LOGIN PASSWORD %L";
        const { rows: statements } = await client.query(
          "SELECT format($1::text, $2::text, $3::text) AS sql",
          [statement, user, password],
        );
        await client.query(statements[0].sql);
      }
      // These tables hold synthetic fixtures in the dedicated G0 database only.
      await client.query(`
        CREATE SCHEMA IF NOT EXISTS g0_fixture;
        CREATE TABLE IF NOT EXISTS g0_fixture.vectors (
          label text PRIMARY KEY,
          embedding vector(384) NOT NULL
        );
        CREATE TABLE IF NOT EXISTS g0_fixture.publications (
          job_id uuid PRIMARY KEY,
          ready boolean NOT NULL DEFAULT false
        );
        GRANT USAGE ON SCHEMA g0_fixture, pgboss TO g0_api, g0_worker;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA g0_fixture TO g0_api, g0_worker;
        GRANT SELECT ON ALL TABLES IN SCHEMA pgboss TO g0_api, g0_worker;
        GRANT INSERT, UPDATE, DELETE ON
          pgboss.job, pgboss.job_common, pgboss.job_dependency, pgboss.instance,
          pgboss.warning, pgboss.queue_stats
          TO g0_api, g0_worker;
        GRANT UPDATE (cron_on, flow_on, reindex_on, monitor_backoff_on)
          ON pgboss.version TO g0_api, g0_worker;
      `);
    });
    console.log("PASS migration: vector extension, pg-boss schema, queue and fixture-role grants");
  } finally {
    await boss.stop();
    await pool.end();
  }
}

function fixtureVector(axis: number, dimensions = EMBEDDING_DIMENSION) {
  return JSON.stringify(Array.from({ length: dimensions }, (_, index) => Number(index === axis)));
}

async function verifyPersistence(pool: pg.Pool) {
  const { rows } = await pool.query(`
    SELECT label, vector_dims(embedding) AS dimensions
    FROM g0_fixture.vectors ORDER BY embedding <=> $1::vector
  `, [fixtureVector(0)]);
  assert.deepEqual(rows, [
    { label: "nearest", dimensions: 384 },
    { label: "orthogonal", dimensions: 384 },
  ]);
}

async function verifyVectors(pool: pg.Pool) {
  const { rows } = await pool.query(`
    SELECT current_setting('server_version_num')::integer AS version,
           (SELECT extversion FROM pg_extension WHERE extname = 'vector') AS pgvector,
           has_database_privilege(current_user, current_database(), 'CREATE') AS can_create,
           has_table_privilege(current_user, 'pgboss.bam', 'INSERT') AS can_write_bam
  `);
  assert.ok(rows[0].version >= 170000 && rows[0].version < 180000);
  assert.equal(rows[0].pgvector, "0.8.7");
  assert.equal(rows[0].can_create, false);
  assert.equal(rows[0].can_write_bam, false);
  await pool.query(`
    INSERT INTO g0_fixture.vectors VALUES ('nearest', $1::vector), ('orthogonal', $2::vector)
    ON CONFLICT (label) DO UPDATE SET embedding = EXCLUDED.embedding
  `, [fixtureVector(0), fixtureVector(1)]);
  await assert.rejects(
    pool.query("INSERT INTO g0_fixture.vectors VALUES ('wrong_size', $1::vector)", [fixtureVector(0, 383)]),
    /expected 384 dimensions/,
  );
  await verifyPersistence(pool);
  console.log(`PASS readiness and vector: PostgreSQL ${rows[0].version}, pgvector ${rows[0].pgvector}, vector(384), cosine ranking and dimension rejection`);
}

async function publication(pool: pg.Pool, id: string) {
  const { rows } = await pool.query("SELECT ready FROM g0_fixture.publications WHERE job_id = $1", [id]);
  return rows[0]?.ready as boolean | undefined;
}

async function verifyQueue(apiPool: pg.Pool, workerPool: pg.Pool, api: PgBoss, worker: PgBoss) {
  let rolledBackId: string | null = null;
  await assert.rejects(transaction(apiPool, async (client, db) => {
    rolledBackId = await api.send(queue, null, { db });
    assert.ok(rolledBackId);
    await client.query("INSERT INTO g0_fixture.publications (job_id) VALUES ($1)", [rolledBackId]);
    throw new Error("fixture enqueue rollback");
  }), /fixture enqueue rollback/);
  assert.ok(rolledBackId);
  assert.equal(await publication(apiPool, rolledBackId), undefined);
  assert.equal((await api.findJobs(queue, { id: rolledBackId })).length, 0);

  const id = await transaction(apiPool, async (client, db) => {
    const jobId = await api.send(queue, null, { db });
    assert.ok(jobId);
    await client.query("INSERT INTO g0_fixture.publications (job_id) VALUES ($1)", [jobId]);
    return jobId;
  });
  assert.equal(await publication(workerPool, id), false);
  const claims = (await Promise.all([
    worker.fetch(queue, { includeMetadata: true, batchSize: 1 }),
    worker.fetch(queue, { includeMetadata: true, batchSize: 1 }),
  ])).flat();
  assert.deepEqual(claims.map((job) => job.id), [id]);
  const attempt = claims[0];
  const publish = async (rollback: boolean) => transaction(workerPool, async (client, db) => {
    assert.equal((await worker.complete(queue, attempt, null, { db })).affected, 1);
    await client.query("UPDATE g0_fixture.publications SET ready = true WHERE job_id = $1", [id]);
    if (rollback) throw new Error("fixture publication rollback");
  });
  await assert.rejects(publish(true), /fixture publication rollback/);
  assert.equal(await publication(apiPool, id), false);
  assert.equal((await worker.findJobs(queue, { id }))[0]?.state, "active");
  await publish(false);
  assert.equal(await publication(apiPool, id), true);
  assert.equal((await worker.findJobs(queue, { id }))[0]?.state, "completed");
  assert.equal((await worker.complete(queue, attempt)).affected, 0);
  console.log("PASS queue: atomic enqueue and publication rollback, one winning claim, completion and duplicate completion");

  const remove = async (rollback: boolean) => transaction(apiPool, async (client, db) => {
    assert.equal((await api.deleteJob(queue, id, { db })).affected, 1);
    await client.query("DELETE FROM g0_fixture.publications WHERE job_id = $1", [id]);
    if (rollback) throw new Error("fixture deletion rollback");
  });
  await assert.rejects(remove(true), /fixture deletion rollback/);
  assert.equal(await publication(apiPool, id), true);
  assert.equal((await worker.findJobs(queue, { id })).length, 1);
  await remove(false);
  assert.equal(await publication(apiPool, id), undefined);
  assert.equal((await worker.findJobs(queue, { id })).length, 0);
  console.log("PASS queue: transactional job deletion and rollback");

  const retryId = await transaction(apiPool, async (client, db) => {
    const jobId = await api.send(queue, null, { db, retryLimit: 1, retryDelay: 0 });
    assert.ok(jobId);
    await client.query("INSERT INTO g0_fixture.publications (job_id) VALUES ($1)", [jobId]);
    return jobId;
  });
  const [first] = await worker.fetch(queue, { includeMetadata: true });
  assert.equal(first?.id, retryId);
  assert.equal((await worker.fail(queue, first, { code: "G0_RETRY" })).affected, 1);
  assert.equal((await worker.findJobs(queue, { id: retryId }))[0]?.state, "retry");
  const [second] = await worker.fetch(queue, { includeMetadata: true });
  assert.equal(second?.id, retryId);
  assert.ok(second.retryCount > first.retryCount);
  await assert.rejects(transaction(workerPool, async (client, db) => {
    await client.query("UPDATE g0_fixture.publications SET ready = true WHERE job_id = $1", [retryId]);
    if ((await worker.complete(queue, first, null, { db })).affected !== 1) {
      throw new Error("fixture stale attempt");
    }
  }), /fixture stale attempt/);
  assert.equal(await publication(apiPool, retryId), false);
  assert.equal((await worker.fail(queue, first)).affected, 0);
  assert.equal((await worker.findJobs(queue, { id: retryId }))[0]?.state, "active");
  assert.equal((await worker.fail(queue, second, { code: "G0_EXHAUSTED" })).affected, 1);
  assert.equal((await worker.findJobs(queue, { id: retryId }))[0]?.state, "failed");
  assert.equal((await worker.fetch(queue)).length, 0);
  console.log("PASS queue: retry, new attempt, rejection of stale settlement, and terminal failure");
}

async function verify(persistenceOnly: boolean) {
  const apiPool = makePool("api");
  const workerPool = makePool("worker");
  const api = makeBoss("api");
  const worker = makeBoss("worker");
  try {
    if (persistenceOnly) {
      await verifyPersistence(apiPool);
      console.log("PASS persistence: original vectors survived database container replacement");
      return;
    }
    await verifyVectors(apiPool);
    await api.start();
    await worker.start();
    await verifyQueue(apiPool, workerPool, api, worker);
    console.log(JSON.stringify({
      node: process.version,
      platform: process.platform,
      peakProcessRssKiB: process.resourceUsage().maxRSS,
      cgroupPeakBytes: (await readFile("/sys/fs/cgroup/memory.peak", "utf8")).trim(),
    }));
  } finally {
    await Promise.allSettled([api.stop(), worker.stop(), apiPool.end(), workerPool.end()]);
  }
}

switch (process.argv[2]) {
  case "bootstrap": await bootstrap(); break;
  case "verify": await verify(false); break;
  case "persistence": await verify(true); break;
  default: throw new Error("Expected bootstrap, verify, or persistence");
}
