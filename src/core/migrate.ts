import { openDatabase, runMigrations } from "./db.ts";
import { createLogger } from "./logger.ts";

// Applies pending migrations. Reads only DATABASE_URL so a deploy can migrate
// before the bot's other secrets are needed.
if (import.meta.main) {
  const logger = createLogger("migrate");
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    logger.error("DATABASE_URL is required");
    process.exit(1);
  }
  const { db, close } = openDatabase(databaseUrl);
  try {
    await runMigrations(db);
    logger.info("Migrations applied");
  } finally {
    await close();
  }
}
