import { afterAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Copies the real db module into a folder whose path has a space, as a clone
// into "~/My Code/Hiumathy" would, and checks it still finds the migrations.
const repoRoot = join(import.meta.dir, "..");
// realpath: on macOS the temp folder is a symlink (/var -> /private/var).
const tempRoot = await realpath(await mkdtemp(join(tmpdir(), "hiumathy-")));
const spacedRepo = join(tempRoot, "My Code", "Hiumathy");

afterAll(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

describe("MIGRATIONS_FOLDER", () => {
  test("finds the migrations when the repo path contains a space", async () => {
    await cp(join(repoRoot, "src", "core"), join(spacedRepo, "src", "core"), { recursive: true });
    await cp(join(repoRoot, "migrations"), join(spacedRepo, "migrations"), { recursive: true });
    await symlink(join(repoRoot, "node_modules"), join(spacedRepo, "node_modules"));

    const { MIGRATIONS_FOLDER } = await import(join(spacedRepo, "src", "core", "db.ts"));

    expect(MIGRATIONS_FOLDER).toBe(join(spacedRepo, "migrations"));
    expect(await Bun.file(join(MIGRATIONS_FOLDER, "meta", "_journal.json")).exists()).toBe(true);
  });
});
