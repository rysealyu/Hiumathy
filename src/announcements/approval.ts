import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  type InteractionReplyOptions,
  MessageFlags,
  type MessageReplyOptions,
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

// Draft IDs being published right now (assumes a single bot instance).
const publishing = new Set<string>();

// Role names (lowercase) that "@-name" tags are never allowed to ping.
const BLOCKED_ROLE_TAGS = new Set(["@everyone", "admin", "officers"]);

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
  readonly author: { readonly id: string; readonly bot: boolean };
  reply(options: MessageReplyOptions): Promise<unknown>;
}

export interface EditMessageOptions {
  content?: string | null;
  embeds?: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder>[];
  allowedMentions?: { parse: [] };
  attachments?: [];
  files?: readonly string[];
}

interface PromptEmbed {
  readonly title?: string | null;
  readonly footer?: { readonly text: string } | null;
  readonly fields?: readonly { readonly name: string; readonly value: string }[];
}

interface MessageFetcher {
  fetch(message: string | { message: string; force: boolean }): Promise<FetchedMessage>;
  fetch(query: { limit: number; after?: string }): Promise<{
    values(): IterableIterator<FetchedMessage>;
  }>;
}

export interface EditedDraft {
  readonly id: string;
  readonly channelId: string;
  readonly editedTimestamp: number | null;
  readonly author: { readonly id: string; readonly bot: boolean };
  readonly channel: { readonly messages: MessageFetcher };
  readonly client: { readonly user: { readonly id: string } };
}

interface GuildRole {
  readonly id: string;
  readonly name: string;
}

export interface FetchedMessage {
  readonly content: string;
  readonly guild: {
    readonly roles: { readonly cache: { values(): IterableIterator<GuildRole> } };
  } | null;
  readonly createdTimestamp: number;
  readonly editedTimestamp: number | null;
  readonly author: { readonly id: string; readonly username: string };
  readonly attachments: {
    readonly size: number;
    values(): IterableIterator<{ readonly url: string }>;
  };
  readonly embeds: readonly PromptEmbed[];
  edit(options: EditMessageOptions): Promise<unknown>;
}

export interface SubmitDraftInteraction {
  readonly commandName: string;
  readonly guildId: string | null;
  readonly member: InteractionMember | null;
  readonly targetMessage: ScreeningMessage;
  reply(options: InteractionReplyOptions): Promise<unknown>;
}

export interface TextSendableChannel {
  isTextBased(): boolean;
  send(options: {
    content?: string;
    files?: readonly string[];
    nonce?: string;
    enforceNonce?: boolean;
    allowedMentions?: { parse: []; roles?: string[] };
  }): Promise<{ readonly id: string }>;
  readonly messages: { fetch(messageId: string): Promise<Pick<FetchedMessage, "edit">> };
}

interface GuildAnnouncementInteraction {
  readonly customId: string;
  readonly guildId: string | null;
  readonly user: { readonly id: string };
  readonly member: InteractionMember | null;
  readonly message: {
    readonly id: string;
    readonly createdTimestamp: number;
    readonly embeds: readonly PromptEmbed[];
  } | null;
  readonly channel: { readonly messages: MessageFetcher } | null;
  readonly client: {
    readonly channels: {
      fetch(channelId: string): Promise<TextSendableChannel | null>;
    };
  };
  reply(options: InteractionReplyOptions): Promise<unknown>;
  update(options: Omit<InteractionReplyOptions, "flags">): Promise<unknown>;
  deferUpdate(): Promise<unknown>;
  editReply(options: { content: string; components: [] }): Promise<unknown>;
}

export type ApprovalButtonInteraction = GuildAnnouncementInteraction;
export type ConfirmationButtonInteraction = GuildAnnouncementInteraction;

export interface AnnouncementChannelSelectInteraction extends GuildAnnouncementInteraction {
  readonly values: readonly string[];
}

export interface PublishedDetails {
  authorId: string;
  approverId: string;
  targetChannelId: string;
  messageUrl: string;
}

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

function getActorRoleIds({ member }: Pick<GuildAnnouncementInteraction, "member">): string[] {
  if (!member) return [];

  const { roles } = member;
  return "cache" in roles ? [...roles.cache.keys()] : [...roles];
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
  interaction: Pick<GuildAnnouncementInteraction, "reply">,
  options: Omit<InteractionReplyOptions, "flags">,
): Promise<unknown> {
  return interaction.reply({ ...options, flags: MessageFlags.Ephemeral });
}

async function authorizeOfficer<N extends keyof IdTuples>(
  interaction: GuildAnnouncementInteraction,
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

/** The link to the live announcement, stored in the status embed. */
function getAnnouncementUrl(embeds: readonly PromptEmbed[]): string | undefined {
  const field = embeds.flatMap((e) => e.fields ?? []).find((f) => f.name === "Announcement");
  return field?.value.match(/https:\/\/discord\.com\/channels\/\d+\/\d+\/\d+/)?.[0];
}

/** This bot's status replies for a draft, within the searched range. */
async function findPrompts(
  messages: MessageFetcher,
  draftId: string,
  botId: string,
): Promise<FetchedMessage[]> {
  const nearDraft = await messages.fetch({ after: draftId, limit: 100 });
  const latest = await messages.fetch({ limit: 100 });

  return [...nearDraft.values(), ...latest.values()].filter(
    (message) =>
      message.author.id === botId &&
      message.embeds.some((embed) => embed.footer?.text === draftFooter(draftId)),
  );
}

const isPublished = (message: FetchedMessage): boolean =>
  message.embeds.some((embed) => embed.title === PUBLISHED_TITLE);

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Removes mentions of this bot and turns "@-role name" into a real role mention. */
export function prepareAnnouncement(
  text: string,
  bot: { readonly id: string; readonly username: string },
  guildRoles: Iterable<GuildRole>,
): { content: string; roles: string[] } {
  // Longest first, so "@-core team" wins over "@-core".
  const allRoles = [...guildRoles].sort((a, b) => b.name.length - a.name.length);
  const botName = bot.username.toLowerCase();

  // The bot can appear as a user ID, its own role's ID, or plain "@name" text.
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

/**
 * One embed builder for every draft status, so the pending and published
 * states stay visually consistent. Add a branch here for new states
 * (e.g. "rejected", "failed").
 */
function buildStatusEmbed(status: DraftStatus): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setFooter({ text: draftFooter(status.draftId) })
    .setTimestamp();

  if (status.announcementUrl) {
    embed.addFields({
      name: "Announcement",
      value: `[Jump to announcement](${status.announcementUrl})`,
    });
  }

  if (status.state === "pending") {
    return embed
      .setColor(0xf1c40f) // Amber = pending review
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
    .setColor(0x2ecc71) // Green = published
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
// Each returns true if the interaction was ours (and replied to),
// false if it should fall through to other handlers.

export async function postApprovalPrompt(message: ScreeningMessage): Promise<void> {
  await message.reply({
    embeds: [
      buildStatusEmbed({
        state: "pending",
        draftId: message.id,
        authorId: message.author.id,
      }),
    ],
    components: [buildApprovalRow(message.id)],
    allowedMentions: {
      repliedUser: false, // don't ping the submitter via the reply
      parse: [], // the <@user> mention in the embed must not notify anyone
    },
  });
}

export async function replyWithApprovalButton(
  message: ScreeningMessage,
  screeningChannelId: string,
): Promise<boolean> {
  if (message.channelId !== screeningChannelId || message.author.bot) {
    return false;
  }

  await postApprovalPrompt(message);
  return true;
}

/** Puts a published draft back into review after its author edits it. */
export async function handleDraftEdited(
  draft: EditedDraft,
  screeningChannelId: string,
): Promise<boolean> {
  const { editedTimestamp } = draft;
  if (draft.channelId !== screeningChannelId || draft.author.bot || !editedTimestamp) {
    return false;
  }

  const prompts = await findPrompts(draft.channel.messages, draft.id, draft.client.user.id);
  // Skip updates that aren't newer than the publish, such as link previews loading.
  const outdated = new Map(
    prompts
      .filter((p) => isPublished(p) && editedTimestamp > (p.editedTimestamp ?? p.createdTimestamp))
      .map((p) => [p.createdTimestamp, p]), // the two searches can overlap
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
  interaction: ApprovalButtonInteraction,
  officerRoleId: string,
): Promise<boolean> {
  if (!interaction.customId.startsWith(APPROVAL_BUTTON_PREFIX)) return false;

  const ids = await authorizeOfficer(interaction, APPROVAL_BUTTON_PREFIX, officerRoleId, 1);
  if (!ids) return true;

  const [draftMessageId] = ids;

  // Only valid at this step: the Approve button sits on the bot's public reply.
  // Later steps are ephemeral, so the ID has to ride along in the custom IDs.
  const botReplyId = interaction.message?.id;
  if (!botReplyId) {
    await replyEphemeral(interaction, {
      content: "Could not find the original bot message. Please try again.",
    });
    return true;
  }

  const url = getAnnouncementUrl(interaction.message?.embeds ?? []);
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
  interaction: AnnouncementChannelSelectInteraction,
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
  interaction: ConfirmationButtonInteraction,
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
  const reviewStartedAt = interaction.message?.createdTimestamp ?? 0;

  if (publishing.has(draftMessageId)) {
    await interaction.update({
      content: "Another officer is already publishing this draft.",
      components: [],
    });
    return true;
  }
  publishing.add(draftMessageId); // must happen before any await

  const { messages } = interaction.channel;
  const finish = (content: string) => interaction.editReply({ content, components: [] });

  try {
    await interaction.deferUpdate(); // answers Discord within 3 seconds

    const botReply = await messages.fetch({ message: botReplyId, force: true });
    const prompts = [
      botReply,
      ...(await findPrompts(messages, draftMessageId, botReply.author.id)),
    ];
    if (prompts.some(isPublished)) {
      await finish("This draft has already been published.");
      return true;
    }

    // Set if this draft was published before, so we edit instead of posting again.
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

    if (!targetChannel?.isTextBased()) {
      await finish(MESSAGES.invalidChannel);
      return true;
    }

    const attachmentUrls = [...draftMessage.attachments.values()].map((att) => att.url);

    if (!content && attachmentUrls.length === 0) {
      await finish("The draft message has no content to post.");
      return true;
    }

    let announcementId = existingMessageId;
    if (announcementId) {
      const announcement = await targetChannel.messages.fetch(announcementId);
      await announcement.edit({
        content,
        attachments: [], // drop the old files
        files: attachmentUrls,
        allowedMentions: { parse: [] },
      });
    } else {
      const sent = await targetChannel.send({
        content: content || undefined,
        files: attachmentUrls,
        nonce: draftMessageId,
        enforceNonce: true,
        allowedMentions: { parse: [], roles }, // only "@-" tags can ping
      });
      announcementId = sent.id;
    }
    const messageUrl = `https://discord.com/channels/${interaction.guildId}/${targetChannelId}/${announcementId}`;

    // Inner try/catch: a failed edit must not look like a failed post.
    try {
      await botReply.edit({
        content: null, // clear any old text; the embed carries the status now
        embeds: [
          buildStatusEmbed({
            state: "published",
            draftId: draftMessageId,
            authorId: draftMessage.author.id, // taken from the draft itself
            approverId: interaction.user.id,
            targetChannelId,
            announcementUrl: messageUrl,
          }),
        ],
        components: [], // removes the Approve button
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
  interaction: SubmitDraftInteraction,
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