import { readFile } from "node:fs/promises";
import { database, INDEX_QUEUE, queue, transaction } from "./runtime-db.ts";

const url = process.env.MIGRATION_DATABASE_URL!;
const pool = database(url);
const boss = queue(url, "migration");

function sensitiveValues() {
  return ["MIGRATION_DATABASE_URL", "API_DATABASE_URL", "WORKER_DATABASE_URL"]
    .flatMap((key) => {
      const value = process.env[key];
      if (!value) return [];
      const values = [value];
      try {
        const parsed = new URL(value);
        values.push(parsed.password);
        try { values.push(decodeURIComponent(parsed.password)); } catch { /* keep the encoded value */ }
      } catch { /* keep the raw value */ }
      return values.filter((item) => item.length > 0);
    })
    .sort((a, b) => b.length - a.length);
}

function sanitize(value: unknown) {
  let text = typeof value === "string" ? value : String(value);
  for (const secret of sensitiveValues()) text = text.split(secret).join("[redacted]");
  return text;
}

function failure(error: unknown) {
  let target: { role?: string; host?: string; database?: string } = {};
  try {
    const parsed = new URL(url);
    target = { role: parsed.username, host: parsed.hostname, database: parsed.pathname.slice(1) };
  } catch { /* omit the target */ }
  if (!(error instanceof Error)) return { ...target, category: "UNEXPECTED", message: sanitize(error) };
  const details = error as Error & Record<string, unknown>;
  const code = typeof details.code === "string" ? details.code : undefined;
  const categories: Record<string, string> = {
    "28P01": "AUTHENTICATION_FAILED", "28000": "AUTHORIZATION_FAILED", "3D000": "DATABASE_MISSING",
    "42501": "PERMISSION_DENIED", "53300": "TOO_MANY_CONNECTIONS",
  };
  const hints: Record<string, string> = {
    "28P01": "The migration URL password was rejected. Use the password configured when this database volume was initialized.",
  };
  const hint = code && hints[code] ? hints[code] : details.hint ? sanitize(details.hint) : undefined;
  return {
    ...target, category: code ? categories[code] ?? "DATABASE_ERROR" : "MIGRATION_ERROR", code,
    name: error.name, message: sanitize(error.message),
    ...(details.detail ? { detail: sanitize(details.detail) } : {}),
    ...(hint ? { hint } : {}),
    ...(details.constraint ? { constraint: String(details.constraint) } : {}),
    ...(details.schema ? { schema: String(details.schema) } : {}),
    ...(details.table ? { table: String(details.table) } : {}),
  };
}

try {
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(7409293)");
    await client.query("CREATE SCHEMA IF NOT EXISTS lens; CREATE TABLE IF NOT EXISTS lens.migrations (id integer PRIMARY KEY)");
    const migrations = [[1, "001_g1.sql"], [2, "002_g2.sql"]] as const;
    for (const [id, file] of migrations) {
      if ((await client.query("SELECT 1 FROM lens.migrations WHERE id=$1", [id])).rowCount) continue;
      await client.query(await readFile(new URL(`../../../database/migrations/${file}`, import.meta.url), "utf8"));
      await client.query("INSERT INTO lens.migrations VALUES ($1)", [id]);
    }
  });
  await boss.start();
  await boss.createQueue(INDEX_QUEUE, { retryLimit: 2, retryDelay: 5, retryBackoff: true, expireInSeconds: 180, heartbeatSeconds: 30, retentionSeconds: 604800, deleteAfterSeconds: 604800 });
  await transaction(pool, async (client) => {
    for (const [key, role] of [["API_DATABASE_URL", "lens_api"], ["WORKER_DATABASE_URL", "lens_worker"]] as const) {
      const connection = new URL(process.env[key]!);
      const password = decodeURIComponent(connection.password);
      if (connection.username !== role || !password) throw new Error("INVALID_ROLE_CONFIGURATION");
      const existing = await client.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [role]);
      const statement = existing.rowCount ? "ALTER ROLE %I PASSWORD %L" : "CREATE ROLE %I LOGIN PASSWORD %L";
      const { rows } = await client.query("SELECT format($1::text, $2::text, $3::text) AS sql", [statement, role, password]);
      await client.query(rows[0].sql);
    }
    await client.query(`
      GRANT USAGE ON SCHEMA lens, pgboss TO lens_api, lens_worker;
      GRANT SELECT, INSERT ON users, documents, document_versions, document_files, conversation_documents, messages, message_citations TO lens_api;
      GRANT UPDATE (latest_id), DELETE ON documents TO lens_api;
      GRANT UPDATE (state, job_id, phase, attempt, error_code, updated_at) ON document_versions TO lens_api;
      GRANT SELECT, INSERT, DELETE ON sessions TO lens_api;
      GRANT SELECT, INSERT, DELETE ON provider_dispatches TO lens_api;
      GRANT SELECT, INSERT, UPDATE, DELETE ON conversations TO lens_api;
      GRANT SELECT ON document_chunks TO lens_api;
      GRANT SELECT ON documents, document_versions, document_files TO lens_worker;
      GRANT UPDATE (phase, attempt, state, page_count, textless_count, error_code, updated_at, indexed_at) ON document_versions TO lens_worker;
      GRANT INSERT ON document_pages, document_chunks TO lens_worker;
      GRANT SELECT ON ALL TABLES IN SCHEMA pgboss TO lens_api, lens_worker;
      GRANT INSERT, DELETE ON pgboss.job, pgboss.job_common TO lens_api;
      GRANT UPDATE (retained_count, total_count) ON pgboss.queue TO lens_api;
      GRANT INSERT, UPDATE, DELETE ON pgboss.job, pgboss.job_common, pgboss.job_dependency, pgboss.instance,
        pgboss.warning, pgboss.queue_stats TO lens_worker;
      GRANT UPDATE (monitor_claim_on, deferred_count, blocked_count, queued_count, ready_count,
        active_count, failed_count, retained_count, retained_on, total_count, singletons_active,
        monitor_on, ready_history, maintain_on) ON pgboss.queue TO lens_worker;
      GRANT UPDATE (cron_on, flow_on, reindex_on, monitor_backoff_on) ON pgboss.version TO lens_worker;
    `);
  });
  console.log("MIGRATION_READY");
} catch (error) {
  console.error("MIGRATION_FAILED", JSON.stringify(failure(error)));
  process.exitCode = 1;
} finally {
  await boss.stop();
  await pool.end();
}
