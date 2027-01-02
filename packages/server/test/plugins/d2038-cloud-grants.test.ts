// #2038 S2 (Q150a) [automapal-orcie-fe-3] (docs/design/d2038-google-chat-shared-app.md §6.2): a channel's `cloud` label is a grant.
// An update that adds `cloud` to a held channel or changes it is held for the owner, and the card lists only the new cloud.
import { describe, expect, it } from "vitest";
import type { PluginChatChannelEntry, PluginGrants } from "@orcie/contract";
import { grantsBeyond, grantsWithin } from "../../src/domain/plugins.js";

const spaces: PluginChatChannelEntry = { id: "spaces", label: "Spaces", hook: "events", cloud: "google" };
const g = (channels: PluginChatChannelEntry[]): PluginGrants => ({ ports: { hooks: [{ path: "events" }], channels }, net: [], secrets: [], people: [] });

describe("#2038: channel cloud in grantsWithin and grantsBeyond", () => {
  const cur = g([spaces]);
  it("the same cloud, or none, stays within and lists nothing new", () => {
    expect(grantsWithin(g([spaces]), cur)).toBe(true);
    expect(grantsWithin(g([{ ...spaces, label: "Renamed" }]), cur)).toBe(true);
    const { cloud: _c, ...bare } = spaces;
    expect(grantsWithin(g([bare]), cur)).toBe(true);
    expect(grantsBeyond(g([spaces]), cur).ports).toEqual({});
  });
  it("an added or changed cloud is beyond, listed with only the cloud", () => {
    const { cloud: _c, ...bare } = spaces;
    expect(grantsWithin(g([spaces]), g([bare]))).toBe(false);
    expect(grantsBeyond(g([spaces]), g([bare])).ports).toEqual({ channels: [{ id: "spaces", label: "Spaces", cloud: "google" }] });
    const other = { ...spaces, cloud: "other" };
    expect(grantsWithin(g([other]), cur)).toBe(false);
    expect(grantsBeyond(g([other]), cur).ports).toEqual({ channels: [{ id: "spaces", label: "Spaces", cloud: "other" }] });
  });
  it("a new channel with a cloud is listed whole; another channel's cloud doesn't cover it", () => {
    const rooms: PluginChatChannelEntry = { id: "rooms", label: "Rooms", hook: "events", cloud: "google" };
    expect(grantsWithin(g([spaces, rooms]), cur)).toBe(false);
    expect(grantsBeyond(g([spaces, rooms]), cur).ports).toEqual({ channels: [rooms] });
    expect(grantsWithin(g([{ ...rooms, id: "spaces", label: "Spaces" }]), g([{ ...spaces, cloud: undefined }, rooms]))).toBe(false);
  });
});
