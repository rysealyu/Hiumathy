import { Events } from "discord.js";

import type { BotModule } from "../core/module.ts";

import {
  handleAnnouncementChannelSelect,
  handleApprovalButton,
  handleConfirmAnnouncement,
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
      const officersRoleId = config.roles.officers;

      const onError = (label: string) => (error: unknown) => {
        logger.error(label, {
          error: error instanceof Error ? error.message : String(error),
        });
      };

      if (interaction.isButton()) {
        void (async () => {
          const btn = interaction as Parameters<typeof handleApprovalButton>[0];

          if (await handleApprovalButton(btn, officersRoleId, config.channels.announcements)) {
            return;
          }
          await handleConfirmAnnouncement(
            interaction as Parameters<typeof handleConfirmAnnouncement>[0],
            officersRoleId,
          );
        })().catch(onError("Failed to handle announcement button"));
        return;
      }

      if (interaction.isChannelSelectMenu()) {
        void handleAnnouncementChannelSelect(
          interaction as Parameters<typeof handleAnnouncementChannelSelect>[0],
          officersRoleId,
        ).catch(onError("Failed to handle announcement channel selection"));
      }
    });

    logger.info("Announcements module registered");
  },
};
