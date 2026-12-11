import pg from "pg";
import { PgBoss, type Db } from "pg-boss";
export type { Db } from "pg-boss";

export const INDEX_QUEUE = "index_pdf";

export function database(url: string) {
  return new pg.Pool({
    connectionString: url, max: 5, connectionTimeoutMillis: 5000,
    statement_timeout: 10_000, options: "-c search_path=lens,public",
  });
}

export function queue(url: string, mode: "api" | "worker" | "migration") {
  const boss = new PgBoss({
    connectionString: url, max: 4, connectionTimeoutMillis: 5000,
    migrate: mode === "migration", supervise: mode === "worker", schedule: false,
    registerInstance: false, reindex: false, persistQueueStats: false,
    superviseIntervalSeconds: 10, monitorIntervalSeconds: 10,
  });
  boss.on("error", () => console.error("QUEUE_ERROR"));
  return boss;
}

export async function transaction<T>(pool: pg.Pool, run: (client: pg.PoolClient, db: Db) => Promise<T>) {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const result = await run(client, { executeSql: (sql, args) => client.query(sql, args) });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

export async function lockOwner(client: pg.PoolClient, owner: string) {
  // The same owner key serializes upload, scope binding and publication.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [owner]);
}
