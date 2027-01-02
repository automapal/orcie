// #1662 slice 5 [automapal-orcie-fe-3] (docs/design/d1662-chat-channels.md §9): Settings → Plugins → Installed loads the rooms for a
// plugin granted only a `channels` entry, so its Channels page names each binding's room and offers rooms to bind. (The e2e found
// that rooms were loaded for a `messages` entry only, so "Add a binding" offered no room.)
// Fails on main: PluginsInstalledSection never asks for /api/conversations for a channels-only plugin, and plugins-channel* don't exist.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import type { ConversationView } from "../../src/contract";
import { PluginsInstalledSection } from "../../src/PluginsInstalledSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const room = (id: string, title: string) =>
  ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["ag_1"], lastPreview: "" }) as ConversationView;
const B1 = "1".repeat(32);
const plugin = {
  id: "bridge", name: "Chat bridge", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0, slots: [],
  grants: { ports: { channels: [{ id: "team", label: "Team chat", secrets: [] }] }, net: [], secrets: [], people: [] },
};
const binding = { bindingId: B1, channelId: "team", groupLabel: "G1 sales", conversationId: "c_1", agentId: "ag_1", grant: "discuss",
  senders: "all", state: "on", deliveredToday: 0, refusedToday: 0, rules: [], createdAt: "2026-12-01T00:00:00.000Z" };

describe("#1662 Installed loads rooms for a channels entry", () => {
  it("asks for the rooms, names the binding's room and offers rooms to bind", async () => {
    const urls: string[] = [];
    const api = new Api({ fetch: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
      urls.push(u);
      if (u === "/api/plugins") return json({ docker: true, plugins: [plugin] });
      if (u === "/api/conversations") return json({ conversations: [room("c_1", "Support"), room("c_2", "Sales")] });
      if (u === "/api/plugins/bridge/channels") return json({ tenants: [], bindings: [binding], audit: [], refusesGuests: [] });
      if (u === "/api/agents") return json({ agents: [] });
      return json({ error: "missing" }, 404);
    }) as unknown as typeof fetch });
    await api.session();
    render(<PluginsInstalledSection api={api} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("plugins-settings"));
    await waitFor(() => expect(urls).toContain("/api/conversations"));
    const tr = await screen.findByTestId("plugins-channel-binding");
    await waitFor(() => expect(tr).toHaveTextContent("Support"));
    fireEvent.click(screen.getByTestId("plugins-channel-add"));
    // #2035 §15.1 [automapal-orcie-frontend]: pairing makes the room, so the form has agent ticks and no room picker.
    expect(screen.queryByTestId("plugins-channel-room")).toBeNull();
    expect(screen.getByTestId("binding-agents")).toHaveTextContent("You have no agents yet.");
  });
});
