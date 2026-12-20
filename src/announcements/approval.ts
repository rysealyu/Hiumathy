import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  type InteractionReplyOptions,
  MessageFlags,
  type MessageReplyOptions,
} from "discord.js";

import { isOfficer } from "../core/permissions.ts";

// #region Constants

export const APPROVAL_BUTTON_PREFIX = "announcement:approve:";
export const CHANNEL_SELECT_PREFIX = "announcement:select-channel:";
export const CONFIRM_BUTTON_PREFIX = "announcement:confirm:";
export const CANCEL_BUTTON_PREFIX = "announcement:cancel:";

const DISCORD_ID_PATTERN = /^\d{17,20}$/;

const MESSAGES = {
  invalidInteraction: "This announcement action is invalid or has expired.",
  notOfficer: "You do not have permission to approve announcements.",
  invalidChannel: "Select a valid announcement channel.",
} as const;

// #endregion

// #region Types
// Structural types, so handlers can be unit-tested without real discord.js objects.

interface InteractionMember {
  readonly roles:
    | readonly string[] // raw API member
    | { readonly cache: { keys(): IterableIterator<string> } }; // GuildMember
}

export interface ScreeningMessage {
  readonly id: string;
  readonly channelId: string;
  readonly author: { readonly bot: boolean };
  reply(options: MessageReplyOptions): Promise<unknown>;
}

export interface FetchedMessage {
  readonly content: string;
  readonly attachments: {
    readonly size: number;
    values(): IterableIterator<{ readonly url: string }>;
  };
  edit(options: MessageReplyOptions): Promise<unknown>;
}

export interface TextSendableChannel {
  isTextBased(): boolean;
  send(options: { content?: string; files?: readonly string[] }): Promise<unknown>;
}

interface GuildAnnouncementInteraction {
  readonly customId: string;
  readonly guildId: string | null;
  readonly user: { readonly id: string };
  readonly member: InteractionMember | null;
  readonly message: { readonly id: string } | null;
  readonly channel: {
    readonly messages: {
      fetch(messageId: string): Promise<FetchedMessage>;
    };
  } | null;
  readonly client: {
    readonly channels: {
      fetch(channelId: string): Promise<TextSendableChannel | null>;
    };
  };
  reply(options: InteractionReplyOptions): Promise<unknown>;
  update(options: Omit<InteractionReplyOptions, "flags">): Promise<unknown>;
}

export type ApprovalButtonInteraction = GuildAnnouncementInteraction;
export type ConfirmationButtonInteraction = GuildAnnouncementInteraction;

export interface AnnouncementChannelSelectInteraction extends GuildAnnouncementInteraction {
  readonly values: readonly string[];
}

// #endregion

// #region Helpers

function isDiscordId(value: string | undefined): value is string {
  return value !== undefined && DISCORD_ID_PATTERN.test(value);
}

function getActorRoleIds({ member }: GuildAnnouncementInteraction): string[] {
  if (!member) return [];

  const { roles } = member;
  return "cache" in roles ? [...roles.cache.keys()] : [...roles];
}

function parseIds(customId: string, prefix: string, count: number): string[] | undefined {
  const parts = customId.slice(prefix.length).split(":");
  if (parts.length !== count || !parts.every(isDiscordId)) return undefined;
  return parts;
}

function replyEphemeral(
  interaction: GuildAnnouncementInteraction,
  options: Omit<InteractionReplyOptions, "flags">,
): Promise<unknown> {
  return interaction.reply({ ...options, flags: MessageFlags.Ephemeral });
}

/**
 * Shared guard for every announcement interaction.
 * Returns the draft message ID if the actor may proceed. Otherwise it has
 * already replied to the user and returns undefined.
 */
async function authorizeOfficer(
  interaction: GuildAnnouncementInteraction,
  prefix: string,
  officerRoleId: string,
  idCount: number,
): Promise<string[] | undefined> {
  const ids = parseIds(interaction.customId, prefix, idCount);

  if (!interaction.guildId || !ids) {
    await replyEphemeral(interaction, { content: MESSAGES.invalidInteraction });
    return undefined;
  }

  if (!isOfficer(getActorRoleIds(interaction), officerRoleId)) {
    await replyEphemeral(interaction, { content: MESSAGES.notOfficer });
    return undefined;
  }

  return ids;
}

// #endregion

// #region Component builders

function buildApprovalRow(draftMessageId: string): ActionRowBuilder<ButtonBuilder> {
  const button = new ButtonBuilder()
    .setCustomId(`${APPROVAL_BUTTON_PREFIX}${draftMessageId}`)
    .setLabel("Approve & Post")
    .setStyle(ButtonStyle.Primary);

  return new ActionRowBuilder<ButtonBuilder>().addComponents(button);
}

function buildChannelSelectRow(
  draftMessageId: string,
  botReplyId: string,
): ActionRowBuilder<ChannelSelectMenuBuilder> {
  const select = new ChannelSelectMenuBuilder()
    .setCustomId(`${CHANNEL_SELECT_PREFIX}${draftMessageId}:${botReplyId}`)
    .setPlaceholder("Select a channel to post the announcement")
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement])
    .setMinValues(1)
    .setMaxValues(1);

  return new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(select);
}

function buildConfirmationRow(
  draftMessageId: string,
  targetChannelId: string,
  botReplyId: string,
): ActionRowBuilder<ButtonBuilder> {
  const confirmButton = new ButtonBuilder()
    .setCustomId(`${CONFIRM_BUTTON_PREFIX}${draftMessageId}:${targetChannelId}:${botReplyId}`)
    .setLabel("Confirm")
    .setStyle(ButtonStyle.Success);

  const cancelButton = new ButtonBuilder()
    .setCustomId(CANCEL_BUTTON_PREFIX)
    .setLabel("Cancel")
    .setStyle(ButtonStyle.Danger);

  return new ActionRowBuilder<ButtonBuilder>().addComponents(confirmButton, cancelButton);
}
// #endregion

// #region Handlers
// Each returns true if the interaction was ours (and replied to),
// false if it should fall through to other handlers.

export async function replyWithApprovalButton(
  message: ScreeningMessage,
  screeningChannelId: string,
): Promise<boolean> {
  if (message.channelId !== screeningChannelId || message.author.bot) {
    return false;
  }

  await message.reply({
    content: "Prototype only: approval and posting are not implemented yet.",
    components: [buildApprovalRow(message.id)],
    allowedMentions: { repliedUser: false }, // don't ping the submitter
  });
  return true;
}

export async function handleApprovalButton(
  interaction: ApprovalButtonInteraction,
  officerRoleId: string,
  _announcementsChannelId: string,
): Promise<boolean> {
  if (!interaction.customId.startsWith(APPROVAL_BUTTON_PREFIX)) return false;

  const ids = await authorizeOfficer(interaction, APPROVAL_BUTTON_PREFIX, officerRoleId, 1);
  if (!ids) return true;

  const [draftMessageId] = ids;

  if (!draftMessageId) {
    await replyEphemeral(interaction, {
      content: "Draft message ID is missing. Please try again.",
    });
    return false;
  }

  const botReplyId = interaction.message?.id;

  if (!botReplyId) {
    await replyEphemeral(interaction, {
      content: "Could not find the original bot message. Please try again.",
    });
    return false;
  }

  await replyEphemeral(interaction, {
    content: "Select a channel for this draft. Posting is not enabled yet.",
    components: [buildChannelSelectRow(draftMessageId, botReplyId)],
  });
  return true;
}

export async function handleAnnouncementChannelSelect(
  interaction: AnnouncementChannelSelectInteraction,
  officerRoleId: string,
): Promise<boolean> {
  if (!interaction.customId.startsWith(CHANNEL_SELECT_PREFIX)) return false;

  const ids = await authorizeOfficer(interaction, CHANNEL_SELECT_PREFIX, officerRoleId, 2);
  if (!ids) return true;

  const [draftMessageId, botReplyId] = ids;

  if (draftMessageId === undefined || botReplyId === undefined) {
    await replyEphemeral(interaction, {
      content: "Draft message ID or bot reply ID is missing. Please try again.",
    });
    return false;
  }

  const selectedChannelId = interaction.values.length === 1 ? interaction.values[0] : undefined;
  if (!isDiscordId(selectedChannelId)) {
    await replyEphemeral(interaction, { content: MESSAGES.invalidChannel });
    return true;
  }

  await interaction.update({
    content: `Are you sure you want to publish this announcement to <#${selectedChannelId}>?`,
    components: [buildConfirmationRow(draftMessageId, selectedChannelId, botReplyId)],
  });

  return true;
}

export async function handleConfirmAnnouncement(
  interaction: ConfirmationButtonInteraction,
  officerRoleId: string,
): Promise<boolean> {
  if (interaction.customId.startsWith(CANCEL_BUTTON_PREFIX)) {
    await interaction.update({
      content: "Announcement posting canceled.",
      components: [],
    });
    return true;
  }

  if (!interaction.customId.startsWith(CONFIRM_BUTTON_PREFIX)) return false;

  // Verify the officer role
  if (!interaction.guildId || !isOfficer(getActorRoleIds(interaction), officerRoleId)) {
    await replyEphemeral(interaction, { content: MESSAGES.notOfficer });
    return true;
  }

  const parsed = parseIds(interaction.customId, CONFIRM_BUTTON_PREFIX, 3);
  if (!parsed || !interaction.channel) {
    await replyEphemeral(interaction, { content: MESSAGES.invalidInteraction });
    return true;
  }

  const [draftMessageId, targetChannelId, botReplyId] = parsed;
  if (!isDiscordId(draftMessageId) || !isDiscordId(targetChannelId) || !isDiscordId(botReplyId)) {
    await replyEphemeral(interaction, { content: MESSAGES.invalidInteraction });
    return true;
  }

  try {
    const draftMessage = await interaction.channel.messages.fetch(draftMessageId);
    const targetChannel = await interaction.client.channels.fetch(targetChannelId);

    if (!targetChannel?.isTextBased()) {
      await interaction.update({ content: MESSAGES.invalidChannel, components: [] });
      return true;
    }

    const attachmentUrls = [...draftMessage.attachments.values()].map((att) => att.url);

    if (!draftMessage.content && attachmentUrls.length === 0) {
      await interaction.update({
        content: "The draft message has no content to post.",
        components: [],
      });
      return true;
    }

    await targetChannel.send({
      content: draftMessage.content || undefined,
      files: attachmentUrls,
    });

    // Inner try/catch: a failed edit must not look like a failed post.
    try {
      const botReply = await interaction.channel.messages.fetch(botReplyId);
      await botReply.edit({
        content: `✅ Approved by <@${interaction.user.id}> • Posted to <#${targetChannelId}>`,
        components: [],
        allowedMentions: { parse: [] },
      });
    } catch (editError) {
      console.error("Failed to update the screening reply:", editError);
    }

    await interaction.update({
      content: `Announcement successfully published to <#${targetChannelId}>!`,
      components: [],
    });
  } catch (error) {
    console.error("Failed to publish announcement:", error);
    await interaction.update({
      content:
        "Failed to fetch the draft or send the announcement. Check bot permissions or verify the draft still exists.",
      components: [],
    });
  }

  return true;
}

// #endregion
