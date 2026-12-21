import {
  ActionRowBuilder,
  ButtonBuilder,
  type ButtonInteraction,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  type ChannelSelectMenuInteraction,
  ChannelType,
  EmbedBuilder,
  type Message,
  type MessageContextMenuCommandInteraction,
  MessageFlags,
  type Role,
} from "discord.js";

import { isOfficer } from "../core/permissions.ts";

import { SUBMIT_DRAFT_COMMAND_NAME } from "./command.ts";

// #region Constants

export const APPROVAL_BUTTON_PREFIX = "announcement:approve:";
export const CHANNEL_SELECT_PREFIX = "announcement:select-channel:";
export const CONFIRM_BUTTON_PREFIX = "announcement:confirm:";
export const CANCEL_BUTTON_PREFIX = "announcement:cancel:";

const DISCORD_ID_PATTERN = /^\d{17,20}$/;

const PUBLISHED_TITLE = "✅ Announcement Published";
const draftFooter = (draftId: string): string => `Draft ID: ${draftId}`;

// Prevent parallel approvals of a draft within this process.
const publishing = new Set<string>();

// Block pings to broad or privileged roles.
const BLOCKED_ROLE_TAGS = new Set(["@everyone", "admin", "officers"]);

const MESSAGES = {
  invalidInteraction: "This announcement action is invalid or has expired.",
  notOfficer: "You do not have permission to approve announcements.",
  invalidChannel: "Select a valid announcement channel.",
} as const;

// #endregion

// #region Types

export interface PublishedDetails {
  authorId: string;
  approverId: string;
  targetChannelId: string;
  messageUrl: string;
}

type OfficerInteraction = ButtonInteraction | ChannelSelectMenuInteraction;

type IdTuples = { 1: [string]; 2: [string, string]; 3: [string, string, string] };

type DraftStatus =
  | { state: "pending"; draftId: string; authorId: string; announcementUrl?: string | undefined }
  | {
      state: "published";
      draftId: string;
      authorId: string;
      approverId: string;
      targetChannelId: string;
      announcementUrl: string;
    };

// #endregion

// #region Helpers

function isDiscordId(value: string | undefined): value is string {
  return value !== undefined && DISCORD_ID_PATTERN.test(value);
}

function getActorRoleIds({
  member,
}: OfficerInteraction | MessageContextMenuCommandInteraction): string[] {
  if (!member) return [];

  const { roles } = member;
  return Array.isArray(roles) ? roles : [...roles.cache.keys()];
}

function parseIds<N extends keyof IdTuples>(
  customId: string,
  prefix: string,
  count: N,
): IdTuples[N] | undefined {
  const parts = customId.slice(prefix.length).split(":");
  if (parts.length !== count || !parts.every(isDiscordId)) return undefined;
  return parts as IdTuples[N];
}

function replyEphemeral(
  interaction: OfficerInteraction | MessageContextMenuCommandInteraction,
  options: {
    content: string;
    components?: ActionRowBuilder<ButtonBuilder | ChannelSelectMenuBuilder>[];
  },
): Promise<unknown> {
  return interaction.reply({ ...options, flags: MessageFlags.Ephemeral });
}

async function authorizeOfficer<N extends keyof IdTuples>(
  interaction: OfficerInteraction,
  prefix: string,
  officerRoleId: string,
  idCount: N,
): Promise<IdTuples[N] | undefined> {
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

function getAnnouncementUrl(embeds: Message["embeds"]): string | undefined {
  const field = embeds.flatMap((e) => e.fields ?? []).find((f) => f.name === "Announcement");
  return field?.value.match(/https:\/\/discord\.com\/channels\/\d+\/\d+\/\d+/)?.[0];
}

async function findPrompts(
  messages: Message["channel"]["messages"],
  draftId: string,
  botId: string,
): Promise<Message[]> {
  const nearDraft = await messages.fetch({ after: draftId, limit: 100 });
  const latest = await messages.fetch({ limit: 100 });

  return [...nearDraft.values(), ...latest.values()].filter(
    (message) =>
      message.author.id === botId &&
      message.embeds.some((embed) => embed.footer?.text === draftFooter(draftId)),
  );
}

const isPublished = (message: Message): boolean =>
  message.embeds.some((embed) => embed.title === PUBLISHED_TITLE);

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function prepareAnnouncement(
  text: string,
  bot: { readonly id: string; readonly username: string },
  guildRoles: Iterable<Pick<Role, "id" | "name">>,
): { content: string; roles: string[] } {
  // Match longer role names before shorter overlapping names.
  const allRoles = [...guildRoles].sort((a, b) => b.name.length - a.name.length);
  const botName = bot.username.toLowerCase();

  // Remove every mention form of the bot before resolving role pings.
  const botForms = [
    `<@!?${bot.id}>`,
    ...allRoles.filter((r) => r.name.toLowerCase() === botName).map((r) => `<@&${r.id}>`),
    `@${escapeRegExp(bot.username)}(?![\\w-])`,
  ];
  let content = text.replace(new RegExp(`(?:${botForms.join("|")})[ \\t]*`, "gi"), "");

  const roles = new Set<string>();
  for (const { id, name } of allRoles) {
    if (BLOCKED_ROLE_TAGS.has(name.toLowerCase())) continue;
    content = content.replace(new RegExp(`@-${escapeRegExp(name)}(?![\\w-])`, "gi"), () => {
      roles.add(id);
      return `<@&${id}>`;
    });
  }

  return { content: content.trim(), roles: [...roles] };
}

// #endregion

// #region Component builders

function buildStatusEmbed(status: DraftStatus): EmbedBuilder {
  const embed = new EmbedBuilder().setFooter({ text: draftFooter(status.draftId) }).setTimestamp();

  if (status.announcementUrl) {
    embed.addFields({
      name: "Announcement",
      value: `[Jump to announcement](${status.announcementUrl})`,
    });
  }

  if (status.state === "pending") {
    return embed
      .setColor(0xf1c40f)
      .setTitle("⏳ Announcement Draft Pending Review")
      .setDescription(
        "Review the message above. Approving will let you choose a destination channel to publish it.",
      )
      .addFields(
        { name: "Submitted By", value: `<@${status.authorId}>`, inline: true },
        { name: "Status", value: "Pending Review", inline: true },
      );
  }

  return embed
    .setColor(0x2ecc71)
    .setTitle(PUBLISHED_TITLE)
    .addFields(
      { name: "Submitted By", value: `<@${status.authorId}>`, inline: true },
      { name: "Approved By", value: `<@${status.approverId}>`, inline: true },
      { name: "Posted To", value: `<#${status.targetChannelId}>`, inline: true },
    );
}

function buildApprovalRow(draftMessageId: string): ActionRowBuilder<ButtonBuilder> {
  const button = new ButtonBuilder()
    .setCustomId(`${APPROVAL_BUTTON_PREFIX}${draftMessageId}`)
    .setLabel("Approve")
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

// Return false only when another handler should process the interaction.

export async function postApprovalPrompt(message: Message): Promise<void> {
  await message.reply({
    embeds: [
      buildStatusEmbed({
        state: "pending",
        draftId: message.id,
        authorId: message.author.id,
      }),
    ],
    components: [buildApprovalRow(message.id)],
    // Keep status replies from notifying anyone.
    allowedMentions: {
      repliedUser: false,
      parse: [],
    },
  });
}

export async function replyWithApprovalButton(
  message: Message,
  screeningChannelId: string,
): Promise<boolean> {
  if (message.channelId !== screeningChannelId || message.author.bot) {
    return false;
  }

  await postApprovalPrompt(message);
  return true;
}

export async function handleDraftEdited(
  draft: Message,
  screeningChannelId: string,
): Promise<boolean> {
  const { editedTimestamp } = draft;
  if (draft.channelId !== screeningChannelId || draft.author.bot || !editedTimestamp) {
    return false;
  }

  const prompts = await findPrompts(draft.channel.messages, draft.id, draft.client.user.id);
  // Reopen only when the draft edit is newer than its published status.
  const outdated = new Map(
    prompts
      .filter((p) => isPublished(p) && editedTimestamp > (p.editedTimestamp ?? p.createdTimestamp))
      .map((p) => [p.createdTimestamp, p]), // Remove overlap between the two searches.
  );

  for (const prompt of outdated.values()) {
    await prompt.edit({
      embeds: [
        buildStatusEmbed({
          state: "pending",
          draftId: draft.id,
          authorId: draft.author.id,
          announcementUrl: getAnnouncementUrl(prompt.embeds),
        }),
      ],
      components: [buildApprovalRow(draft.id)],
      allowedMentions: { parse: [] },
    });
  }
  return outdated.size > 0;
}

export async function handleApprovalButton(
  interaction: ButtonInteraction,
  officerRoleId: string,
): Promise<boolean> {
  if (!interaction.customId.startsWith(APPROVAL_BUTTON_PREFIX)) return false;

  const ids = await authorizeOfficer(interaction, APPROVAL_BUTTON_PREFIX, officerRoleId, 1);
  if (!ids) return true;

  const [draftMessageId] = ids;

  // Carry this public reply's ID through the ephemeral confirmation steps.
  const botReplyId = interaction.message.id;

  const url = getAnnouncementUrl(interaction.message.embeds);
  const existingChannelId = url?.split("/").at(-2);
  if (existingChannelId) {
    await replyEphemeral(interaction, {
      content: `Update the existing announcement in <#${existingChannelId}>?`,
      components: [buildConfirmationRow(draftMessageId, existingChannelId, botReplyId)],
    });
    return true;
  }

  await replyEphemeral(interaction, {
    content: "Select a channel to publish this draft to.",
    components: [buildChannelSelectRow(draftMessageId, botReplyId)],
  });
  return true;
}

export async function handleAnnouncementChannelSelect(
  interaction: ChannelSelectMenuInteraction,
  officerRoleId: string,
): Promise<boolean> {
  if (!interaction.customId.startsWith(CHANNEL_SELECT_PREFIX)) return false;

  const ids = await authorizeOfficer(interaction, CHANNEL_SELECT_PREFIX, officerRoleId, 2);
  if (!ids) return true;

  const [draftMessageId, botReplyId] = ids;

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
  interaction: ButtonInteraction,
  officerRoleId: string,
  onPublished?: (details: PublishedDetails) => Promise<unknown>,
): Promise<boolean> {
  if (interaction.customId.startsWith(CANCEL_BUTTON_PREFIX)) {
    await interaction.update({
      content: "Announcement posting canceled.",
      components: [],
    });
    return true;
  }

  if (!interaction.customId.startsWith(CONFIRM_BUTTON_PREFIX)) return false;

  const ids = await authorizeOfficer(interaction, CONFIRM_BUTTON_PREFIX, officerRoleId, 3);
  if (!ids) return true;

  if (!interaction.channel) {
    await replyEphemeral(interaction, { content: MESSAGES.invalidInteraction });
    return true;
  }

  const [draftMessageId, selectedChannelId, botReplyId] = ids;
  const reviewStartedAt = interaction.message.createdTimestamp;

  if (publishing.has(draftMessageId)) {
    await interaction.update({
      content: "Another officer is already publishing this draft.",
      components: [],
    });
    return true;
  }
  // Reserve the draft before awaiting to block concurrent approvals.
  publishing.add(draftMessageId);

  const { messages } = interaction.channel;
  const finish = (content: string) => interaction.editReply({ content, components: [] });

  try {
    // Acknowledge before Discord's interaction timeout.
    await interaction.deferUpdate();

    const botReply = await messages.fetch({ message: botReplyId, force: true });
    const prompts = [
      botReply,
      ...(await findPrompts(messages, draftMessageId, botReply.author.id)),
    ];
    if (prompts.some(isPublished)) {
      await finish("This draft has already been published.");
      return true;
    }

    // Reuse a previous post rather than creating a duplicate.
    const existingUrl = prompts.map((p) => getAnnouncementUrl(p.embeds)).find(Boolean);
    const [existingChannelId, existingMessageId] = existingUrl?.split("/").slice(-2) ?? [];
    const targetChannelId = existingChannelId ?? selectedChannelId;

    const draftMessage = await messages.fetch(draftMessageId);
    if ((draftMessage.editedTimestamp ?? 0) > reviewStartedAt) {
      await finish("The draft changed during review. Click Approve again.");
      return true;
    }

    const { content, roles } = prepareAnnouncement(
      draftMessage.content,
      botReply.author,
      draftMessage.guild?.roles.cache.values() ?? [],
    );

    const targetChannel = await interaction.client.channels.fetch(targetChannelId);

    if (!targetChannel?.isSendable()) {
      await finish(MESSAGES.invalidChannel);
      return true;
    }

    const attachmentUrls = [...draftMessage.attachments.values()].map((att) => att.url);

    if (!content && attachmentUrls.length === 0) {
      await finish("The draft message has no content to post.");
      return true;
    }

    let announcement: Message;
    if (existingMessageId) {
      const previous = await targetChannel.messages.fetch(existingMessageId);
      announcement = await previous.edit({
        content,
        attachments: [],
        files: attachmentUrls,
        allowedMentions: { parse: [] },
      });
    } else {
      announcement = await targetChannel.send({
        content,
        files: attachmentUrls,
        nonce: draftMessageId,
        enforceNonce: true,
        allowedMentions: { parse: [], roles },
      });
    }
    const messageUrl = announcement.url;

    // A status-edit failure must not make a successful post appear to fail.
    try {
      await botReply.edit({
        content: null,
        embeds: [
          buildStatusEmbed({
            state: "published",
            draftId: draftMessageId,
            authorId: draftMessage.author.id,
            approverId: interaction.user.id,
            targetChannelId,
            announcementUrl: messageUrl,
          }),
        ],
        components: [],
        allowedMentions: { parse: [] },
      });
    } catch (editError) {
      console.error("Failed to update the screening reply:", editError);
    }

    try {
      await onPublished?.({
        authorId: draftMessage.author.id,
        approverId: interaction.user.id,
        targetChannelId,
        messageUrl,
      });
    } catch (logError) {
      console.error("Failed to log the announcement:", logError);
    }

    await finish(`Announcement successfully published to <#${targetChannelId}>!`);
  } catch (error) {
    console.error("Failed to publish announcement:", error);
    await finish(
      "Failed to publish. Check bot permissions, the draft, and the target channel before retrying.",
    );
  } finally {
    publishing.delete(draftMessageId);
  }

  return true;
}

export async function handleSubmitDraftCommand(
  interaction: MessageContextMenuCommandInteraction,
  officerRoleId: string,
): Promise<boolean> {
  if (interaction.commandName !== SUBMIT_DRAFT_COMMAND_NAME) return false;

  if (!interaction.guildId || !isOfficer(getActorRoleIds(interaction), officerRoleId)) {
    await replyEphemeral(interaction, { content: MESSAGES.notOfficer });
    return true;
  }

  if (interaction.targetMessage.author.bot) {
    await replyEphemeral(interaction, { content: "Bot messages can't be used as drafts." });
    return true;
  }

  await postApprovalPrompt(interaction.targetMessage);
  await replyEphemeral(interaction, { content: "Approval prompt posted under that message." });
  return true;
}

// #endregion
