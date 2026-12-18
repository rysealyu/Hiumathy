import { Events } from "discord.js";

import type { BotModule } from "../core/module.ts";
import {
  handleAnnouncementChannelSelect,
  handleApprovalButton,
  replyWithApprovalButton,
} from "./approval.ts";

const MIN_DRAFT_LENGTH: number = 200; // Minimum length of a draft message to trigger approval button

export const announcementsModule: BotModule = {
  name: "announcements",
  register({ client, config, logger }) {
    const screeningChannelId = config.channels.announcementScreening;

    client.on(Events.MessageCreate, (message) => {
      if (message.author.bot) return;

      if (message.mentions.everyone) return;

      const isLong = message.content.length >= MIN_DRAFT_LENGTH;
      const hasRolePing = client.user && message.mentions.has(client.user);

      if (isLong || hasRolePing) {
        void replyWithApprovalButton(message, screeningChannelId).catch((error: unknown) => {
          logger.error("Failed to reply to announcement draft", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    });

    client.on(Events.InteractionCreate, (interaction) => {
      if (interaction.isButton()) {
        void handleApprovalButton(
          interaction as Parameters<typeof handleApprovalButton>[0],
          config.roles.officers,
          config.channels.announcements,
        ).catch((error: unknown) => {
          logger.error("Failed to handle announcement approval button", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
        return;
      }

      if (interaction.isChannelSelectMenu()) {
        void handleAnnouncementChannelSelect(
          interaction as Parameters<typeof handleAnnouncementChannelSelect>[0],
          config.roles.officers,
        ).catch(
          (error: unknown) => {
            logger.error("Failed to handle announcement channel selection", {
              error: error instanceof Error ? error.message : String(error),
            });
          },
        );
      }
    });

    logger.info("Announcements module registered");
  },
};
