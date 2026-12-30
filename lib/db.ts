import { SCHEMA } from "./schema";

export type Row = Record<string, any>;
export interface Queryable {
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
}

async function openPostgres(url: string): Promise<Db> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 5 });
  // An idle connection that Neon closes emits an error, which would crash the process if unhandled.
  pool.on("error", (e) => console.error("postgres pool", e.message));

  const db: Db = {
    query: async <T>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({ query: async <T>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[] });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
  };
  await db.tx(async (q) => {
    await q.query("SELECT pg_advisory_xact_lock(724001)");
    await q.query(SCHEMA);
  });
  return db;
}

export async function openLocal(dir?: string): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = dir ? new PGlite(dir) : new PGlite();
  await pg.exec(SCHEMA);
  return {
    query: async <T>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows,
    tx: (fn) =>
      pg.transaction((t) =>
        fn({ query: async <T>(sql: string, params: unknown[] = []) => (await t.query<T>(sql, params)).rows }),
      ) as Promise<any>,
  };
}

const globalDb = globalThis as unknown as { opsDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  if (!globalDb.opsDb) {
    const url = process.env.DATABASE_URL;
    if (!url && process.env.VERCEL) throw new Error("DATABASE_URL is not set");
    globalDb.opsDb = url ? openPostgres(url) : openLocal();
    globalDb.opsDb.catch(() => {
      globalDb.opsDb = undefined;
    });
  }
  return globalDb.opsDb;
}
