// Owner's report (HR's DM, "weird"): the header cut the status off ("Its AI provid…"), wrapped "Sign in again in Settings"
// into three lines beside it, and squeezed the agent menu's long note into its right side. The status now has its own line
// with its action, role/model/size go on the line under it, and the menu's note is a banner under the header.
// Author: automapal-orcie-frontend.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentMenu } from "../../src/AgentMenu";
import { useContext, useEffect } from "react";
import { HeaderNoteContext } from "../../src/headerNote";
import { ChatHeader } from "../../src/ChatHeader";
import type { ConversationView } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const conv = (id: string): ConversationView => ({ id, kind: "owner-dm", title: "HR", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" }) as unknown as ConversationView;
const hr = (status: string) => ({ id: "hr", name: "HR", status, model: "gpt-6-luna", profile: { role: "Hires and onboards agents" } });

describe("the agent header's status", () => {
  it("a signed-out provider: the whole sentence and its action on the status line; role, model and size under it", () => {
    render(<ChatHeader conversation={conv("dm-hr")} agent={hr("provider_signed_out")} working={false} isOwner resources="1 CPU, 2 GB" onOpenSettings={() => undefined} />);
    const status = screen.getByTestId("conversation-status");
    expect(within(status).getByTestId("provider-signed-out")).toHaveTextContent("Its AI provider is signed out");
    expect(within(status).getByTestId("provider-signed-out-settings")).toHaveTextContent("Sign in again in Settings");
    expect(within(status).queryByTestId("agent-role")).toBeNull();
    expect(screen.getByTestId("agent-meta")).toHaveTextContent("Hires and onboards agents · 1 CPU, 2 GB");
  });
  it("in Chinese too", () => {
    act(() => setLocale("zh-CN"));
    render(<ChatHeader conversation={conv("dm-hr")} agent={hr("idle")} working={false} isOwner resources="1 CPU, 2 GB" />);
    expect(screen.getByTestId("conversation-status")).toHaveTextContent(/^空闲$/);
    expect(screen.getByTestId("agent-meta")).toHaveTextContent("Hires and onboards agents · gpt-6-luna · 1 CPU, 2 GB");
  });
  it("the stylesheet wraps the status line in full and keeps its action on one line", () => {
    const css = readFileSync(join(__dirname, "../..", "src", "styles.css"), "utf8");
    const last = (sel: string) => [...css.matchAll(new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`, "g"))].at(-1)?.[2] ?? "";
    expect(last(".chat-status .subtitle-line")).toMatch(/white-space: normal/);
    expect(last(".chat-status .subtitle-line")).toMatch(/text-overflow: clip/);
    expect(last(".chat-status > .link")).toMatch(/white-space: nowrap/);
  });
});

describe("the agent menu's note in a header", () => {
  const menu = () => <AgentMenu agent={{ id: "hr", name: "HR", role: "hr" }} actions={{ onRestart: vi.fn(async () => undefined), onLayoff: vi.fn(async () => ({})) }} onLaidOff={() => undefined} />;
  it("shows as a banner under the header, not beside its buttons, and can be dismissed", async () => {
    const { container } = render(<ChatHeader conversation={conv("dm-hr")} agent={hr("idle")} working={false} isOwner agentMenu={menu()} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-restart"));
    const note = await screen.findByTestId("agent-menu-note");
    expect(note).toHaveTextContent("HR was restarted.");
    expect(note.closest("header")).toBeNull();
    expect(container.querySelector("header")!.nextElementSibling).toBe(screen.getByTestId("header-banner"));
    // #463: the live region is the message alone, not the close button ("× Dismiss") beside it.
    // Board #232: that region is always mounted (empty before), so the visible copy is hidden from it.
    expect(screen.getByTestId("header-banner-live")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("header-banner-live").textContent).toBe("HR was restarted.");
    expect(note).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("header-banner").getAttribute("role")).toBeNull();
    fireEvent.click(screen.getByTestId("header-banner-close"));
    expect(screen.queryByTestId("agent-menu-note")).toBeNull();
    expect(screen.getByTestId("header-banner-live").textContent).toBe("");
    // Board #232: the close button is gone, so focus goes back to the agent menu, not the page.
    expect(document.activeElement).toBe(screen.getByTestId("agent-menu"));
  });
  it("the live region is there, empty, before any note (Board #232)", () => {
    render(<ChatHeader conversation={conv("dm-hr")} agent={hr("idle")} working={false} isOwner agentMenu={menu()} />);
    expect(screen.getByTestId("header-banner-live")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("header-banner-live").textContent).toBe("");
  });
  it("is gone when another chat opens", async () => {
    const { rerender } = render(<ChatHeader conversation={conv("dm-hr")} agent={hr("idle")} working={false} isOwner agentMenu={menu()} />);
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-restart"));
    await screen.findByTestId("agent-menu-note");
    rerender(<ChatHeader conversation={conv("dm-ada")} agent={{ ...hr("idle"), name: "Ada" }} working={false} isOwner agentMenu={menu()} />);
    await waitFor(() => expect(screen.queryByTestId("agent-menu-note")).toBeNull());
  });
  it("a note set while the header mounts stays (the chat-change reset doesn't clear it)", () => {
    function Early() { const set = useContext(HeaderNoteContext); useEffect(() => { set?.({ text: "Early note", error: false }); }, [set]); return null; }
    render(<ChatHeader conversation={conv("dm-hr")} agent={hr("idle")} working={false} isOwner agentMenu={<Early />} />);
    expect(screen.getByTestId("agent-menu-note")).toHaveTextContent("Early note");
  });
  it("outside a header (an org chart card) the menu still shows it inline", async () => {
    render(menu());
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-restart"));
    expect((await screen.findByTestId("agent-menu-note")).tagName).toBe("SPAN");
  });
  it("outside a header its live region is always there and says the note (Board #232)", async () => {
    render(menu());
    const live = screen.getByTestId("agent-menu-live");
    expect(live).toHaveAttribute("role", "status");
    expect(live.textContent).toBe("");
    fireEvent.click(screen.getByTestId("agent-menu"));
    fireEvent.click(screen.getByTestId("menu-restart"));
    await waitFor(() => expect(live.textContent).toBe("HR was restarted."));
    expect(screen.getByTestId("agent-menu-note")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByTestId("header-banner-live")).toBeNull();
  });
});
