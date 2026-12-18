import { describe, expect, test } from "bun:test";
import {
  ActionRowBuilder,
  ButtonStyle,
  MessageFlags,
  type InteractionReplyOptions,
  type MessageReplyOptions,
} from "discord.js";

import {
  APPROVAL_BUTTON_PREFIX,
  CHANNEL_SELECT_PREFIX,
  handleApprovalButton,
  handleAnnouncementChannelSelect,
  replyWithApprovalButton,
  type AnnouncementChannelSelectInteraction,
  type ApprovalButtonInteraction,
  type ScreeningMessage,
} from "../src/announcements/approval.ts";

const OFFICER_ROLE_ID = "100000000000000001";
const SOURCE_MESSAGE_ID = "100000000000000020";

function makeInteractionReplyRecorder(
  callback: (options: InteractionReplyOptions) => void,
): (options: InteractionReplyOptions) => Promise<unknown> {
  return async (options) => callback(options);
}

describe("announcement approval prototype", () => {
  test("replies to a screening-channel message with an approval button", async () => {
    let replyOptions: MessageReplyOptions | undefined;
    const message: ScreeningMessage = {
      id: SOURCE_MESSAGE_ID,
      channelId: "100000000000000010",
      author: { bot: false },
      reply: async (options) => {
        replyOptions = options;
      },
    };

    await expect(replyWithApprovalButton(message, "100000000000000010")).resolves.toBe(true);

    expect(replyOptions?.content).toContain("not implemented");
    const row = replyOptions?.components?.[0];
    expect(row).toBeInstanceOf(ActionRowBuilder);
    if (!(row instanceof ActionRowBuilder)) {
      throw new Error("Expected an approval button row");
    }
    expect(row.toJSON().components[0]).toMatchObject({
      custom_id: `${APPROVAL_BUTTON_PREFIX}${SOURCE_MESSAGE_ID}`,
      label: "Approve & Post",
      style: ButtonStyle.Primary,
    });
  });

  test("does not reply to bot messages or messages outside the screening channel", async () => {
    let replyCount = 0;
    const message: ScreeningMessage = {
      id: "100000000000000020",
      channelId: "100000000000000010",
      author: { bot: true },
      reply: async () => {
        replyCount += 1;
      },
    };

    await expect(replyWithApprovalButton(message, "100000000000000010")).resolves.toBe(false);
    await expect(
      replyWithApprovalButton({ ...message, author: { bot: false } }, "100000000000000011"),
    ).resolves.toBe(false);
    expect(replyCount).toBe(0);
  });

  test("an officer clicking the approval button gets a channel picker tied to the draft", async () => {
    let replyOptions: InteractionReplyOptions | undefined;
    const interaction: ApprovalButtonInteraction = {
      customId: `${APPROVAL_BUTTON_PREFIX}${SOURCE_MESSAGE_ID}`,
      guildId: "100000000000000030",
      user: { id: "100000000000000040" },
      member: { roles: [OFFICER_ROLE_ID] },
      reply: makeInteractionReplyRecorder((options) => {
        replyOptions = options;
      }),
    };

    await expect(
      handleApprovalButton(interaction, OFFICER_ROLE_ID, "100000000000000050"),
    ).resolves.toBe(true);

    expect(replyOptions?.flags).toBe(MessageFlags.Ephemeral);
    const row = replyOptions?.components?.[0];
    expect(row).toBeInstanceOf(ActionRowBuilder);
    if (!(row instanceof ActionRowBuilder)) {
      throw new Error("Expected a channel-select row");
    }
    expect(row.toJSON().components[0]).toMatchObject({
      custom_id: `${CHANNEL_SELECT_PREFIX}${SOURCE_MESSAGE_ID}`,
    });
  });

  test("a non-officer is refused the channel picker", async () => {
    let replyOptions: InteractionReplyOptions | undefined;
    const interaction: ApprovalButtonInteraction = {
      customId: `${APPROVAL_BUTTON_PREFIX}${SOURCE_MESSAGE_ID}`,
      guildId: "100000000000000030",
      user: { id: "100000000000000041" },
      member: { roles: [] },
      reply: makeInteractionReplyRecorder((options) => {
        replyOptions = options;
      }),
    };

    await expect(
      handleApprovalButton(interaction, OFFICER_ROLE_ID, "100000000000000050"),
    ).resolves.toBe(true);

    expect(replyOptions?.content).toContain("do not have permission");
    expect(replyOptions?.components).toBeUndefined();
  });

  test("channel selection is acknowledged but does not post without database-backed approval", async () => {
    let replyOptions: InteractionReplyOptions | undefined;
    const interaction: AnnouncementChannelSelectInteraction = {
      customId: `${CHANNEL_SELECT_PREFIX}${SOURCE_MESSAGE_ID}`,
      guildId: "100000000000000030",
      user: { id: "100000000000000040" },
      member: { roles: [OFFICER_ROLE_ID] },
      values: ["100000000000000050"],
      reply: makeInteractionReplyRecorder((options) => {
        replyOptions = options;
      }),
    };

    await expect(
      handleAnnouncementChannelSelect(interaction, OFFICER_ROLE_ID),
    ).resolves.toBe(true);

    expect(replyOptions?.content).toContain("<#100000000000000050>");
    expect(replyOptions?.content).toContain("No announcement was posted");
    expect(replyOptions?.flags).toBe(MessageFlags.Ephemeral);
  });

  test("channel selection checks the officer role again", async () => {
    let replyOptions: InteractionReplyOptions | undefined;
    const interaction: AnnouncementChannelSelectInteraction = {
      customId: `${CHANNEL_SELECT_PREFIX}${SOURCE_MESSAGE_ID}`,
      guildId: "100000000000000030",
      user: { id: "100000000000000041" },
      member: { roles: [] },
      values: ["100000000000000050"],
      reply: makeInteractionReplyRecorder((options) => {
        replyOptions = options;
      }),
    };

    await expect(
      handleAnnouncementChannelSelect(interaction, OFFICER_ROLE_ID),
    ).resolves.toBe(true);

    expect(replyOptions?.content).toContain("do not have permission");
    expect(replyOptions?.content).not.toContain("No announcement was posted");
  });

  test("unrelated buttons and select menus are ignored", async () => {
    let replyCount = 0;
    const reply = async () => {
      replyCount += 1;
    };
    const button: ApprovalButtonInteraction = {
      customId: "other:button",
      guildId: "100000000000000030",
      user: { id: "100000000000000040" },
      member: { roles: [OFFICER_ROLE_ID] },
      reply,
    };
    const select: AnnouncementChannelSelectInteraction = {
      customId: "other:select",
      guildId: "100000000000000030",
      user: { id: "100000000000000040" },
      member: { roles: [OFFICER_ROLE_ID] },
      values: ["100000000000000050"],
      reply,
    };

    await expect(
      handleApprovalButton(button, OFFICER_ROLE_ID, "100000000000000050"),
    ).resolves.toBe(false);
    await expect(handleAnnouncementChannelSelect(select, OFFICER_ROLE_ID)).resolves.toBe(false);
    expect(replyCount).toBe(0);
  });

});
