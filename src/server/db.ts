import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL?.trim() ?? "";
const published = (process.env.CURSOR_APP_ID?.trim() ?? "") !== "";
const memory = process.env.MERIDIAN_DB === "memory";

type Row = Record<string, unknown>;
export type Sql = <T = Row>(text: string, params?: unknown[]) => Promise<T[]>;

type LocalDb = {
  query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  exec: (sql: string) => Promise<unknown>;
  transaction: <T>(fn: (tx: LocalDb) => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
};

const cache = globalThis as unknown as {
  dbPool?: pg.Pool;
  dbLocal?: Promise<LocalDb>;
};

let chain: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function sql<T = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  if (databaseUrl !== "") {
    cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 });
    return (await cache.dbPool.query(text, params)).rows as T[];
  }
  const building =
    process.env.npm_lifecycle_event === "build" || process.env.NEXT_PHASE === "phase-production-build";
  if (published && !building) {
    throw new Error("DATABASE_URL is not set: declare the database in cursor-app.json and publish again");
  }
  return enqueue(async () => {
    const db = await local();
    return (await db.query<T>(text, params)).rows;
  });
}

export async function one<T = Row>(q: Sql, text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(text, params);
  return rows[0] ?? null;
}

export async function withTransaction<T>(fn: (q: Sql) => Promise<T>): Promise<T> {
  if (databaseUrl !== "") {
    cache.dbPool ??= new pg.Pool({ connectionString: databaseUrl, max: 5 });
    const client = await cache.dbPool.connect();
    const q: Sql = async <T = Row>(text: string, params: unknown[] = []) =>
      (await client.query(text, params)).rows as T[];
    try {
      await client.query("begin");
      const result = await fn(q);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }
  return enqueue(async () => {
    const db = await local();
    return db.transaction(async (tx) => {
      const q: Sql = async <T = Row>(text: string, params: unknown[] = []) =>
        (await tx.query(text, params)).rows as T[];
      return fn(q);
    });
  });
}

async function local(): Promise<LocalDb> {
  cache.dbLocal ??= startLocal().catch((error: unknown) => {
    cache.dbLocal = undefined;
    throw error;
  });
  return cache.dbLocal;
}

async function startLocal(): Promise<LocalDb> {
  const { PGlite } = await import("@electric-sql/pglite");
  const persist = !memory && process.env.NODE_ENV !== "production";
  const db = new PGlite(persist ? ".pglite" : undefined);
  try {
    await db.exec("create table if not exists schema_migrations (name text primary key)");
    const done = new Set(
      (await db.query<{ name: string }>("select name from schema_migrations")).rows.map((row) => row.name),
    );
    const files = (await readdir("migrations").catch(() => [])).filter((file) => file.endsWith(".sql")).sort();
    for (const file of files.filter((item) => !done.has(item))) {
      const migration = await readFile(`migrations/${file}`, "utf8");
      await db.transaction(async (tx) => {
        await tx.exec(migration);
        await tx.query("insert into schema_migrations (name) values ($1)", [file]);
      });
    }
    return db as unknown as LocalDb;
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}
