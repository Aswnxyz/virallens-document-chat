import { type database, transaction } from "../../../packages/server/src/runtime-db.ts";
import { HttpError } from "./http.ts";

export async function reserveDispatch(pool: ReturnType<typeof database>) {
  await transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(7409294)");
    await client.query("DELETE FROM provider_dispatches WHERE sent_at <= clock_timestamp() - interval '1 day'");
    const { rows: [budget] } = await client.query(`
      WITH clocks AS (SELECT clock_timestamp() AS current_time)
      SELECT count(*)::int AS day, count(*) FILTER (WHERE sent_at > clocks.current_time - interval '1 minute')::int AS minute,
        ceil(extract(epoch FROM min(sent_at) + interval '1 day' - clocks.current_time))::int AS day_retry,
        ceil(extract(epoch FROM min(sent_at) FILTER (WHERE sent_at > clocks.current_time - interval '1 minute')
          + interval '1 minute' - clocks.current_time))::int AS minute_retry
      FROM clocks LEFT JOIN provider_dispatches ON TRUE
      WHERE sent_at IS NOT NULL GROUP BY clocks.current_time
    `);
    if (budget && (budget.day >= 60 || budget.minute >= 2)) {
      throw new HttpError(429, "PROVIDER_RATE_LIMIT", String(Math.max(1, budget.day >= 60 ? budget.day_retry : budget.minute_retry)));
    }
    await client.query("INSERT INTO provider_dispatches DEFAULT VALUES");
  });
}
