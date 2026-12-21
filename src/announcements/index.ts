import { Events } from "discord.js";

import { logPublishedAnnouncement } from "../core/action_logger.ts";
import type { BotModule } from "../core/module.ts";

import {
  handleAnnouncementChannelSelect,
  handleApprovalButton,
  handleConfirmAnnouncement,
  handleDraftEdited,
  handleSubmitDraftCommand,
  replyWithApprovalButton,
} from "./approval.ts";
import { registerAnnouncementCommands } from "./command.ts";

const MIN_DRAFT_LENGTH: number = 200;

export const announcementsModule: BotModule = {
  name: "announcements",
  register({ client, config, logger, db }) {
    const screeningChannelId = config.channels.announcementScreening;

    client.on(Events.MessageCreate, (message) => {
      if (message.author.bot) return;

      if (message.mentions.everyone) return;

      const isLong = message.content.length >= MIN_DRAFT_LENGTH;
      const hasRolePing = client.user && message.mentions.has(client.user);

      if (isLong || hasRolePing) {
        void replyWithApprovalButton(message, screeningChannelId, db).catch((error: unknown) => {
          logger.error("Failed to reply to announcement draft", {
            error: error instanceof Error ? error.message : String(error),
            cause: error instanceof Error ? String(error.cause) : undefined,
          });
        });
      }
    });

    client.on(Events.MessageUpdate, (_oldMessage, newMessage) => {
      void (async () => {
        const draft = newMessage.partial ? await newMessage.fetch() : newMessage;
        await handleDraftEdited(draft, screeningChannelId, db);
      })().catch((error: unknown) => {
        logger.error("Failed to handle draft edit", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    });

    client.on(Events.InteractionCreate, (interaction) => {
      const officersRoleId = config.roles.officers;

      const onError = (label: string) => (error: unknown) => {
        logger.error(label, {
          error: error instanceof Error ? error.message : String(error),
        });
      };

      if (interaction.isMessageContextMenuCommand()) {
        void handleSubmitDraftCommand(interaction, officersRoleId, db).catch(
          onError("Failed to handle submit-draft command"),
        );
        return;
      }

      if (interaction.isButton()) {
        void (async () => {
          if (await handleApprovalButton(interaction, officersRoleId, db)) {
            return;
          }
          await handleConfirmAnnouncement(interaction, officersRoleId, db, (details) =>
            logPublishedAnnouncement(client, config.channels, details),
          );
        })().catch(onError("Failed to handle announcement button"));
        return;
      }

      if (interaction.isChannelSelectMenu()) {
        void handleAnnouncementChannelSelect(interaction, officersRoleId, db).catch(
          onError("Failed to handle announcement channel selection"),
        );
      }
    });

    client.once(Events.ClientReady, (readyClient) => {
      const guildId = readyClient.guilds.cache.first()?.id;
      if (!guildId) {
        logger.error("Failed to register announcement commands: bot is not in a guild");
        return;
      }

      registerAnnouncementCommands(readyClient, guildId).catch((error: unknown) => {
        logger.error("Failed to register announcement commands", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    });

    logger.info("Announcements module registered");
  },
};
