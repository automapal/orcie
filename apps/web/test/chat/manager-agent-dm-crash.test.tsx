// #130: opening the general manager's DM showed "Orcie didn't finish loading": any render crash hit LoadGuard, which blamed load.
// Author: automapal-orcie-fe-2.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatHeader } from "../../src/ChatHeader";
import { AgentMenu } from "../../src/AgentMenu";
import { LoadGuard, isChunkLoadError } from "../../src/Root";
import type { ConversationView } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); vi.restoreAllMocks(); });
const conv = { id: "dm-gm", kind: "owner-dm", title: "General manager", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" } as unknown as ConversationView;

describe("a manager agent's DM with odd data", () => {
  // A manager with no model (older record, or a provider that names none), no role, an empty team and no provider account.
  const odd = { id: "gm", name: "General manager", status: "idle", org: { team: "", manager: undefined, responsibilities: undefined }, profile: {} } as never;
  it("the header renders without a model, a role or a team", () => {
    render(<ChatHeader conversation={conv} agent={odd} working={false} isOwner />);
    expect(screen.getByTestId("chat-title-name")).toHaveTextContent("General manager");
  });
  it("the header renders with no profile at all", () => {
    render(<ChatHeader conversation={conv} agent={{ id: "gm", name: "GM", status: "idle" } as never} working={false} isOwner />);
    expect(screen.getByTestId("chat-title-name")).toHaveTextContent("General manager");
  });
  it("the agent menu renders with no provider account, size or kind", () => {
    render(<AgentMenu agent={{ id: "gm", name: "General manager", role: "worker" }} actions={{} as never} onLaidOff={() => undefined} showRestart />);
  });
});

describe("LoadGuard", () => {
  const Boom = ({ e }: { e: unknown }): never => { throw e; };
  it("a chunk load error says too busy", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<LoadGuard><Boom e={new TypeError("Failed to fetch dynamically imported module: /assets/App-1.js")} /></LoadGuard>);
    expect(screen.getByTestId("load-failed")).toBeTruthy();
  });
  it("any other error says something broke, with its message, a reload, and console.error", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(<LoadGuard><Boom e={new TypeError("Cannot read properties of undefined (reading 'replace')")} /></LoadGuard>);
    expect(screen.queryByTestId("load-failed")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("Something broke on this page");
    expect(screen.getByTestId("page-broke-message")).toHaveTextContent("reading 'replace'");
    expect(screen.getByTestId("reload-page")).toBeTruthy();
    expect(spy.mock.calls.some((c) => String(c[0]).includes("Orcie render crash"))).toBe(true);
  });
  it("what counts as a chunk error", () => {
    expect(isChunkLoadError(Object.assign(new Error("x"), { name: "ChunkLoadError" }))).toBe(true);
    expect(isChunkLoadError(new Error("Request failed with 429"))).toBe(true);
    expect(isChunkLoadError(new TypeError("x is undefined"))).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});
