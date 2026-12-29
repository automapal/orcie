// #1660 slice 4 web [automapal-orcie-fe-2]: "Sign out everywhere" on the People page (owner only, two steps) calls
// POST /api/people/:id/signout; a live view closed 1008 "signed_out" does not reconnect and goes to the sign-in page;
// the person.signed_out audit row names both people. docs/design/d1660-sessions.md §5, §6.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import { auditWords, detailParts } from "../../src/AuditPage";
import { GatedChannel, isSignedOutClose, setLiveSignedOut, startLive, WS_SIGNED_OUT, type LiveStatus, type RfbCtor, type SocketLike } from "../../src/browser/live";
import type { PersonView } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import { PeoplePage } from "../../src/PeoplePage";

afterEach(() => { act(() => setLocale("en")); });

const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true, ...over } as PersonView);
const PEOPLE = [person("owner", { role: "owner", email: "" }), person("co", { role: "owner" }), person("m1"), person("pend", { state: "pending" }), person("off", { state: "disabled" })];

function page(firstOwner = true, signOutPerson = vi.fn(async () => undefined)) {
  const api = { firstOwner, people: vi.fn(async () => PEOPLE), sessions: vi.fn(async () => []), signOutPerson } as unknown as Api;
  render(<PeoplePage api={api} onSignedOut={() => undefined} />);
  return { api, signOutPerson };
}
const row = async (id: string) => (await screen.findAllByTestId("person-row")).find((r) => r.getAttribute("data-id") === id)!;

describe("People page: Sign out everywhere", () => {
  it("asks first, then calls the route once and says it is done", async () => {
    const { signOutPerson } = page();
    const r = await row("m1");
    fireEvent.click(within(r).getByTestId("person-signout"));
    expect(signOutPerson).not.toHaveBeenCalled();
    expect(r).toHaveTextContent("Sign m1 out on every device now?");
    fireEvent.click(within(r).getByTestId("person-signout-confirm"));
    await waitFor(() => expect(signOutPerson).toHaveBeenCalledWith("m1"));
    expect(signOutPerson).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId("people-status")).toHaveTextContent("Signed m1 out everywhere."));
    expect(within(await row("m1")).getByTestId("person-signout")).toBeInTheDocument();
  });
  it("Cancel calls nothing", async () => {
    const { signOutPerson } = page();
    const r = await row("m1");
    fireEvent.click(within(r).getByTestId("person-signout"));
    fireEvent.click(within(r).getByTestId("person-signout-cancel"));
    expect(within(r).queryByTestId("person-signout-confirm")).toBeNull();
    expect(signOutPerson).not.toHaveBeenCalled();
  });
  it("only approved people other than the first owner; a co-owner only for the first owner", async () => {
    page(true);
    for (const id of ["owner", "pend", "off"]) expect(within(await row(id)).queryByTestId("person-signout"), id).toBeNull();
    expect(within(await row("co")).getByTestId("person-signout")).toBeInTheDocument();
  });
  it("a co-owner viewing the page gets no Sign out everywhere on another co-owner", async () => {
    page(false);
    expect(within(await row("co")).queryByTestId("person-signout")).toBeNull();
    expect(within(await row("m1")).getByTestId("person-signout")).toBeInTheDocument();
  });
  it("Api.signOutPerson POSTs /api/people/:id/signout and takes a 204", async () => {
    const f = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "/api/session") return new Response(JSON.stringify({ role: "owner", csrfToken: "c" }), { status: 200, headers: { "Content-Type": "application/json" } });
      void init; return new Response(null, { status: 204 });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    await api.signOutPerson("m1");
    const call = f.mock.calls.find(([u]) => String(u) === "/api/people/m1/signout");
    expect(call?.[1]?.method).toBe("POST");
  });
  it("has its own words in en and zh-CN", () => {
    const keys = ["people.signout", "people.signout.ask", "people.signout.confirm", "people.done.signout"] as const;
    const en = keys.map((k) => t(k, { name: "A" }, "en"));
    const zh = keys.map((k) => t(k, { name: "A" }, "zh-CN"));
    for (let i = 0; i < keys.length; i++) { expect(en[i]).not.toBe(keys[i]); expect(zh[i]).not.toBe(keys[i]); expect(zh[i]).not.toBe(en[i]); }
  });
});

describe("audit: person.signed_out", () => {
  it("reads in words and names both people", () => {
    expect(auditWords("person.signed_out")).toBe("Person signed out everywhere");
    const names = { agent: () => undefined, room: () => undefined, vault: () => undefined, request: () => undefined, person: (id: string) => ({ p_mia: "Mia", owner: "Ann" } as Record<string, string>)[id] };
    expect(detailParts("person.signed_out", "p_mia by owner", names).map((p) => p.text).join("")).toBe("Mia by Ann");
  });
});

class FakeSocket implements SocketLike {
  binaryType = ""; protocol = ""; readyState = 1;
  onopen: ((e: Event) => void) | null = null; onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null; onclose: ((e: CloseEvent) => void) | null = null;
  send() { /* */ } close() { /* */ }
}
async function live(onSignedOut?: () => void) {
  const listeners: Record<string, (e: Event) => void> = {};
  let ws: FakeSocket | undefined;
  const rfb = { viewOnly: true, scaleViewport: false, background: "", focusOnClick: false, qualityLevel: 6, compressionLevel: 2, disconnect: vi.fn(), addEventListener: (t: string, fn: (e: Event) => void) => { listeners[t] = fn; } };
  const Rfb = vi.fn(function (this: unknown, _t: HTMLElement, _c: GatedChannel) { return rfb; }) as unknown as RfbCtor;
  const statuses: LiveStatus[] = [];
  startLive(document.createElement("div"), "/api/agents/a_1/browser/live", false, (s) => statuses.push(s), {
    loadRfb: async () => Rfb, openSocket: () => (ws = new FakeSocket()), setTimer: () => ({}), clearTimer: () => undefined, ...(onSignedOut ? { onSignedOut } : {}),
  });
  await new Promise((r) => setTimeout(r, 0));
  listeners["connect"]!(new Event("connect"));
  const close = (code: number, reason: string, clean = true) => {
    ws!.onclose?.({ code, reason } as CloseEvent);
    listeners["disconnect"]!(Object.assign(new Event("disconnect"), { detail: { clean } }));
  };
  return { statuses, close };
}

describe("live view closed as signed out", () => {
  it("1008 signed_out: no reconnect offer, and the app's sign-in hook runs once", async () => {
    expect(WS_SIGNED_OUT).toEqual({ code: 1008, reason: "signed_out" });
    const hook = vi.fn(); const undo = setLiveSignedOut(hook);
    try {
      const x = await live();
      x.close(1008, "signed_out");
      expect(x.statuses.at(-1)).toEqual({ kind: "shots" }); // no `why`, so the panel shows no Reconnect
      expect(hook).toHaveBeenCalledTimes(1);
    } finally { undo(); }
  });
  it("a deps hook wins over the app hook", async () => {
    const app = vi.fn(); const undo = setLiveSignedOut(app); const own = vi.fn();
    try { const x = await live(own); x.close(1008, "signed_out"); expect(own).toHaveBeenCalledTimes(1); expect(app).not.toHaveBeenCalled(); } finally { undo(); }
  });
  it("any other close keeps today's behaviour and does not sign out", async () => {
    const hook = vi.fn(); const undo = setLiveSignedOut(hook);
    try {
      const a = await live(); a.close(1008, "policy"); expect(a.statuses.at(-1)).toEqual({ kind: "shots", why: "closed" });
      const b = await live(); b.close(1006, "", false); expect(b.statuses.at(-1)).toEqual({ kind: "shots", why: "dropped" });
      expect(hook).not.toHaveBeenCalled();
      expect(isSignedOutClose(1000, "signed_out")).toBe(false);
    } finally { undo(); }
  });
  it("undo clears the hook", async () => {
    const hook = vi.fn(); setLiveSignedOut(hook)();
    const x = await live(); x.close(1008, "signed_out");
    expect(hook).not.toHaveBeenCalled();
  });
});
