import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  MessageFlags,
  type InteractionReplyOptions,
  type MessageReplyOptions,
} from "discord.js";

import { isOfficer } from "../core/permissions.ts";

// #region Constants

export const APPROVAL_BUTTON_PREFIX = "announcement:approve:";
export const CHANNEL_SELECT_PREFIX = "announcement:select-channel:";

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
      readonly size: number
      values(): IterableIterator<{ readonly url: string }> 
    };
}

export interface TextSendableChannel {
    isTextBased(): boolean;
    send(options: {content?: string, files?: readonly string[]}): Promise<unknown>;
}

interface GuildAnnouncementInteraction {
  readonly customId: string;
  readonly guildId: string | null;
  readonly user: { readonly id: string };
  readonly member: InteractionMember | null;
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
}

export type ApprovalButtonInteraction = GuildAnnouncementInteraction;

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

function parseDraftMessageId(customId: string, prefix: string): string | undefined {
  const id = customId.slice(prefix.length);
  return isDiscordId(id) ? id : undefined;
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
): Promise<string | undefined> {
  const draftMessageId = parseDraftMessageId(interaction.customId, prefix);

  if (!interaction.guildId || !draftMessageId) {
    await replyEphemeral(interaction, { content: MESSAGES.invalidInteraction });
    return undefined;
  }

  if (!isOfficer(getActorRoleIds(interaction), officerRoleId)) {
    await replyEphemeral(interaction, { content: MESSAGES.notOfficer });
    return undefined;
  }

  return draftMessageId;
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
): ActionRowBuilder<ChannelSelectMenuBuilder> {
  const select = new ChannelSelectMenuBuilder()
    .setCustomId(`${CHANNEL_SELECT_PREFIX}${draftMessageId}`)
    .setPlaceholder("Select a channel to post the announcement")
    .setChannelTypes([ChannelType.GuildText, ChannelType.GuildAnnouncement])
    .setMinValues(1)
    .setMaxValues(1)

  return new ActionRowBuilder<ChannelSelectMenuBuilder>().addComponents(select);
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
  announcementsChannelId: string,
): Promise<boolean> {
  if (!interaction.customId.startsWith(APPROVAL_BUTTON_PREFIX)) return false;

  const draftMessageId = await authorizeOfficer(interaction, APPROVAL_BUTTON_PREFIX, officerRoleId);
  if (!draftMessageId) return true;

  await replyEphemeral(interaction, {
    content: "Select a channel for this draft. Posting is not enabled yet.",
    components: [buildChannelSelectRow(draftMessageId)],
  });
  return true;
}

export async function handleAnnouncementChannelSelect(
  interaction: AnnouncementChannelSelectInteraction,
  officerRoleId: string,
): Promise<boolean> {
  if (!interaction.customId.startsWith(CHANNEL_SELECT_PREFIX)) return false;

  const draftMessageId = await authorizeOfficer(interaction, CHANNEL_SELECT_PREFIX, officerRoleId);
  if (!draftMessageId) return true;

  const selectedChannelId = interaction.values.length === 1 ? interaction.values[0] : undefined;
  if (!isDiscordId(selectedChannelId)) {
    await replyEphemeral(interaction, { content: MESSAGES.invalidChannel });
    return true;
  }

  if (!interaction.channel) {
    await replyEphemeral(interaction, { content: MESSAGES.invalidInteraction });
    return true;
  }

  try {
    const draftMessage = await interaction.channel.messages.fetch(draftMessageId);
    const targetChannel = await interaction.client.channels.fetch(selectedChannelId);

    if (!targetChannel || !targetChannel.isTextBased()) {
      await replyEphemeral(interaction, { content: MESSAGES.invalidChannel });
      return true;
    }

    const attachmentUrls = [...draftMessage.attachments.values()].map((att) => att.url);

    if (!draftMessage.content && attachmentUrls.length === 0) {
      await replyEphemeral(interaction, { content: "The draft message has no content to post." });
      return true;
    }

    await targetChannel.send({
      content: draftMessage.content || undefined,
      files: attachmentUrls
    });

  } catch (error) {
    console.error("Failed to publish announcement:", error);
    await replyEphemeral(interaction, {
    content: "Failed to fetch the draft or send the announcement. Check bot permissions or verify the draft still exists.",
    });
  }

  return true;
}


// #endregion