import { handle, workspace } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const { db } = await workspace();
  const [m] = await db.query(
    `WITH recent AS (SELECT * FROM turns WHERE finished ORDER BY created_at DESC LIMIT 500),
          tickets AS (SELECT ws, session_id, sum(cost_usd) AS cost, sum(tokens_in + tokens_out) AS tokens FROM recent GROUP BY ws, session_id)
     SELECT (SELECT count(*)::int FROM recent) AS turns,
            (SELECT count(*)::int FROM tickets) AS tickets,
            (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FROM recent) AS p50,
            (SELECT percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) FROM recent) AS p95,
            (SELECT avg(tokens)::float FROM tickets) AS tokens_per_ticket,
            (SELECT avg(cost)::float FROM tickets) AS cost_per_ticket`,
  );
  return Response.json(m);
});
