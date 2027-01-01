// #1745 acceptance audit (Q37) [automapal-orcie-fe-3]: one test per criterion of the issue, against main as it is. A plain `it`
// is a criterion main meets; an `it.fails` would mark a gap, with the reason on the line above it. Criteria 1–3 are parse and
// render checks; criterion 4 asks for a unit test, so it reads the test file the fix added.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Api } from "../../src/api";
import type { ExternalDeviceItem } from "../../src/contract";
import { ExternalDevicesSection } from "../../src/ExternalDevicesSection";
import { externalDevicesPageOf } from "../../src/externalDevices";
import { setLocale } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { act(() => setLocale("en")); });

const NOW = new Date().toISOString();
const item = (sessions: unknown[], deviceId = "dev_1") => ({
  deviceId, name: "Build box", agentId: "agent_1", agentName: "Codex helper", clientVersion: "1.4.0", updateAvailable: false,
  state: "online", lastSeenAt: NOW, firstSeenAt: NOW, adapters: [{ name: "codex", output: "text" }], sessions,
});
const ALL = { conversationId: "", conversationTitle: "Server title", adapter: "codex", lastClaimAt: null };
const NAMED = { conversationId: "conv_1", conversationTitle: "Release notes", adapter: "codex", lastClaimAt: NOW };
const UNTITLED = { conversationId: "conv_2", conversationTitle: "", adapter: "claude", lastClaimAt: null };
const sessionsOf = (sessions: unknown[]) => externalDevicesPageOf({ items: [item(sessions)] }).items[0]!.sessions;

function shown(sessions: unknown[]) {
  const api = { externalDevices: async () => ({ items: [item(sessions) as ExternalDeviceItem] }) } as unknown as Api;
  render(<ExternalDevicesSection api={api} onSignedOut={() => undefined} />);
  return screen.findByTestId("external-devices-list").then(() => {
    const row = screen.getByTestId("external-device");
    const toggle = within(row).getByTestId("external-device-toggle");
    fireEvent.click(toggle);
    return { row, toggle, titles: () => within(row).getAllByTestId("external-session-title").map((e) => e.textContent) };
  });
}

describe("#1745 audit: the All conversations external session", () => {
  it("1. an item whose sessions include conversationId \"\" keeps that session, in order, and counts it", async () => {
    expect(sessionsOf([ALL, NAMED])).toEqual([ALL, NAMED]);
    expect(sessionsOf([NAMED, ALL])).toEqual([NAMED, ALL]);
    const { toggle } = await shown([ALL, NAMED]);
    expect(toggle.textContent).toBe("2 sessions");
  });

  it("2. only the empty value is let through: blank, non-string and malformed ids are still dropped", () => {
    const bad = [" ", "  ", "\t", "\u0000", "bad id", "../x", "a".repeat(129), 0, false, null, undefined, [], {}];
    // Each bad session has its own title, so one that slipped through can't pass for the real "" session.
    const got = sessionsOf([...bad.map((conversationId, i) => ({ ...ALL, conversationId, conversationTitle: `bad ${i}` })), ALL]);
    expect(got).toEqual([ALL]);
    const { conversationId: _drop, ...noId } = ALL;
    expect(sessionsOf([noId, NAMED])).toEqual([NAMED]);
    // "" is special for conversationId only: an empty deviceId still drops the whole item.
    expect(externalDevicesPageOf({ items: [item([ALL], "")] }).items).toEqual([]);
  });

  it("3. it shows the All conversations label, not the server's title; other sessions keep theirs", async () => {
    const { row, titles } = await shown([ALL, NAMED, UNTITLED]);
    expect(titles()).toEqual([en["external.allConversations"], "Release notes", en["external.untitled"]]);
    expect(within(row).queryByText("Server title")).toBeNull();
    act(() => setLocale("zh-CN"));
    expect(titles()).toEqual([zh["external.allConversations"], "Release notes", zh["external.untitled"]]);
  });

  it("4. a unit test checks that an item with a conversationId \"\" session keeps it", () => {
    const src = readFileSync(resolve(__dirname, "fe2-1661-external-devices.test.tsx"), "utf8");
    const test = src.match(/it\("keeps the All conversations session[\s\S]*?\n {2}\}\);/)?.[0] ?? "";
    expect(test).toContain('conversationId: ""');
    // The "" session must be in what the test parses, not only in what it expects back.
    expect(test).toMatch(/const all = \{ conversationId: "",/);
    expect(test).toMatch(/externalDevicesPageOf\(\{ items: \[\{[^\n]*sessions: \[all\b/);
    expect(test).toMatch(/expect\(got\.items\[0\]!\.sessions\)\.toEqual\(\[all,/);
  });
});
