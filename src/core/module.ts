import type { Client } from "discord.js";

import type { BotConfig, ModuleName } from "./config.ts";
import type { Database } from "./db.ts";
import type { Logger } from "./logger.ts";

export interface BotContext<TClient = Client> {
  readonly client: TClient;
  readonly config: BotConfig;
  // The shared database. Features query through this and never open their own connection.
  readonly db: Database;
  readonly logger: Logger;
}

export interface BotModule<TClient = Client> {
  readonly name: ModuleName;
  register(context: BotContext<TClient>): void | Promise<void>;
}
