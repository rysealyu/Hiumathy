import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { sql } from "drizzle-orm";

import {
  type DatabaseHandle,
  MIGRATIONS_FOLDER,
  openDatabase,
  runMigrations,
} from "../src/core/db.ts";

// Points at a Postgres server we may create and drop databases on:
// `docker compose up -d` locally, the service container in CI.
const adminUrl = process.env.TEST_DATABASE_URL?.trim();

if (!adminUrl && process.env.CI) {
  throw new Error("TEST_DATABASE_URL must be set in CI so database tests run");
}

const journal: { entries: unknown[] } = await Bun.file(
  `${MIGRATIONS_FOLDER}/meta/_journal.json`,
).json();
const migrationCount = String(journal.entries.length);

describe.skipIf(!adminUrl)("database (real Postgres)", () => {
  const dbName = `hiumathy_test_${crypto.randomUUID().replaceAll("-", "")}`;
  let admin: SQL;
  let handle: DatabaseHandle;

  beforeAll(async () => {
    admin = new SQL(adminUrl as string);
    await admin.unsafe(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl as string);
    url.pathname = `/${dbName}`;
    handle = openDatabase(url.toString());
  });

  afterAll(async () => {
    await handle?.close();
    await admin?.unsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.close();
  });

  test("applies every migration to an empty database", async () => {
    await runMigrations(handle.db);

    const rows = await handle.db.execute<{ count: string }>(
      sql`SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations`,
    );
    expect(rows[0]?.count).toBe(migrationCount);
  });

  test("running migrations again changes nothing", async () => {
    await runMigrations(handle.db);

    const rows = await handle.db.execute<{ count: string }>(
      sql`SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations`,
    );
    expect(rows[0]?.count).toBe(migrationCount);
  });

  test("queries through the shared connection", async () => {
    const rows = await handle.db.execute<{ answer: number }>(sql`SELECT 1 AS answer`);
    expect(rows[0]?.answer).toBe(1);
  });
});
