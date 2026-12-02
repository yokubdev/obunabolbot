import { describe, expect, it } from "vitest";
import { missingChannelRights, missingGroupRights, splitStartPayload, supportReplyTarget } from "../src/handlers.js";

describe("missingChannelRights", () => {
  it("accepts a channel admin with every right, where can_restrict_members is false", () => {
    // What Telegram sends for a channel admin given all rights: there is no ban toggle in channels.
    expect(missingChannelRights({ can_invite_users: true, can_restrict_members: false } as never)).toEqual([]);
  });
  it("asks for the invite right when it is missing", () => {
    expect(missingChannelRights({ can_invite_users: false })).toHaveLength(1);
  });
});

describe("splitStartPayload", () => {
  it("reads a promo code after the channel link", () => {
    expect(splitStartPayload("fitness-akademiya")).toEqual(["fitness-akademiya", null]);
    expect(splitStartPayload("fitness-akademiya_bahor20")).toEqual(["fitness-akademiya", "BAHOR20"]);
    expect(splitStartPayload("kanal_<x>")).toEqual(["kanal", null]);
  });
});

describe("missingGroupRights", () => {
  it("needs both the invite and the ban right in a group", () => {
    expect(missingGroupRights({ can_invite_users: true, can_restrict_members: true })).toEqual([]);
    expect(missingGroupRights({ can_invite_users: true, can_restrict_members: false })).toHaveLength(1);
    expect(missingGroupRights({})).toHaveLength(2);
  });
});

describe("supportReplyTarget", () => {
  it("takes the sender id from the end of the header line", () => {
    expect(supportReplyTarget("💬 Ali @ali (id 12345):\nSalom")).toBe(12345);
  });
  it("ignores an id written into the sender's name or message", () => {
    expect(supportReplyTarget("💬 Ali (id 999): (id 12345):\nSalom (id 777):")).toBe(12345);
    expect(supportReplyTarget("Yuborildi.")).toBeNull();
    expect(supportReplyTarget(undefined)).toBeNull();
  });
});
