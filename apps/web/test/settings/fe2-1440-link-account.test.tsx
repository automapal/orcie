// #1440 slice 5 [automapal-orcie-fe-2]: "Link my account" in Settings → Notifications (plugins-settings-ui.md §6). A plugin
// channel with `link` shows its state and Link/Unlink; Link goes only to an https address; a refusal before the redirect is an
// alert; the return query is read once, taken off the address, and shown in a focused note with core's words, or the generic
// words with the plugin's code in brackets; Unlink is one step and focus goes back to Link my account.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, type NotificationChannel } from "../../src/api";
import { NotificationsSection, parseLinkReturn } from "../../src/NotificationsSection";

const chat = (linked: boolean): NotificationChannel => ({ id: "chatapp:notify", label: "ChatApp", on: true, link: { linked } });
const inbox: NotificationChannel = { id: "inbox", label: "In Orcie", on: true };

function mockApi(over: Partial<Record<"linkNotificationChannel" | "unlinkNotificationChannel", unknown>> & { channels?: NotificationChannel[] } = {}) {
  const { channels = [inbox, chat(false)], ...rest } = over;
  return {
    notificationChannels: vi.fn(async () => channels),
    setNotificationChannel: vi.fn(async (_id: string, on: boolean) => on),
    linkNotificationChannel: vi.fn(async () => "https://chat.example/link?s=1"),
    unlinkNotificationChannel: vi.fn(async () => false),
    ...rest,
  } as unknown as Api;
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="notifications-row"][data-channel="${id}"]`)!;

afterEach(() => { window.history.replaceState(null, "", "/"); });

describe("#1440 slice 5 the link line", () => {
  it("shows Not linked with Link my account and the hint, only on a channel with a link flow", async () => {
    render(<NotificationsSection api={mockApi()} onSignedOut={() => undefined} go={() => undefined} />);
    const btn = await screen.findByRole("button", { name: "Link my account" });
    const state = row("chatapp:notify").querySelector('[data-testid="notifications-link-state"]')!;
    expect(state).toHaveAttribute("data-linked", "false");
    expect(state).toHaveTextContent("Not linked");
    expect(btn).toHaveAccessibleDescription("Link your account first, or this channel can't reach you.");
    expect(row("inbox").querySelector('[data-testid="notifications-link-state"]')).toBeNull();
    // The switch still turns on and off without a link (opt-in is the member's own).
    expect(row("chatapp:notify").querySelector('[role="switch"]')).not.toHaveAttribute("aria-disabled");
  });

  it("Link my account says Opening… while the call runs, then goes to the https address", async () => {
    let answer!: (u: string) => void;
    const linkFn = vi.fn(() => new Promise<string>((res) => { answer = res; }));
    const go = vi.fn();
    render(<NotificationsSection api={mockApi({ linkNotificationChannel: linkFn })} onSignedOut={() => undefined} go={go} />);
    const btn = await screen.findByTestId("notifications-link");
    act(() => { fireEvent.click(btn); });
    expect(btn).toHaveTextContent("Opening…");
    expect(btn).toHaveAttribute("aria-disabled", "true");
    act(() => { fireEvent.click(btn); }); // dropped
    expect(linkFn).toHaveBeenCalledTimes(1);
    expect(linkFn).toHaveBeenCalledWith("chatapp:notify");
    await act(async () => { answer("https://chat.example/oauth?state=abc"); });
    expect(go).toHaveBeenCalledWith("https://chat.example/oauth?state=abc");
  });

  for (const url of ["http://chat.example/oauth", "javascript:alert(1)", "not a url"]) it(`does not go to ${url}, and says so`, async () => {
    const go = vi.fn();
    render(<NotificationsSection api={mockApi({ linkNotificationChannel: vi.fn(async () => url) })} onSignedOut={() => undefined} go={go} />);
    const btn = await screen.findByTestId("notifications-link");
    await act(async () => { fireEvent.click(btn); });
    expect(go).not.toHaveBeenCalled();
    const alert = screen.getByTestId("notifications-link-error");
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent("ChatApp couldn't link your account. Try again.");
    expect(btn).toHaveTextContent("Link my account");
    expect(btn).not.toHaveAttribute("aria-disabled");
    expect(btn.getAttribute("aria-describedby")).toContain(alert.id);
  });

  it("a plugin_unavailable refusal before the redirect has its own words", async () => {
    const go = vi.fn();
    render(<NotificationsSection api={mockApi({ linkNotificationChannel: vi.fn(async () => { throw new ApiError(409, "plugin_unavailable"); }) })} onSignedOut={() => undefined} go={go} />);
    const btn = await screen.findByTestId("notifications-link");
    await act(async () => { fireEvent.click(btn); });
    expect(screen.getByRole("alert")).toHaveTextContent("ChatApp isn't running right now. Try again later.");
    expect(go).not.toHaveBeenCalled();
  });

  it("Unlink is one step: Not linked again, a status says so, and focus goes to Link my account", async () => {
    const unlinkFn = vi.fn(async () => false);
    render(<NotificationsSection api={mockApi({ channels: [chat(true)], unlinkNotificationChannel: unlinkFn })} onSignedOut={() => undefined} go={() => undefined} />);
    const un = await screen.findByTestId("notifications-unlink");
    expect(screen.getByTestId("notifications-link-state")).toHaveAttribute("data-linked", "true");
    expect(screen.getByTestId("notifications-link-state")).toHaveTextContent("Linked");
    un.focus();
    await act(async () => { fireEvent.click(un); });
    expect(unlinkFn).toHaveBeenCalledWith("chatapp:notify");
    expect(screen.getByTestId("notifications-link-state")).toHaveAttribute("data-linked", "false");
    const note = screen.getByTestId("notifications-link-note");
    expect(note).toHaveAttribute("role", "status");
    expect(note).toHaveTextContent("Your ChatApp account is unlinked.");
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("notifications-link")));
  });

  it("a failed Unlink keeps it linked and says so", async () => {
    render(<NotificationsSection api={mockApi({ channels: [chat(true)], unlinkNotificationChannel: vi.fn(async () => { throw new ApiError(500); }) })} onSignedOut={() => undefined} go={() => undefined} />);
    const un = await screen.findByTestId("notifications-unlink");
    await act(async () => { fireEvent.click(un); });
    expect(screen.getByTestId("notifications-link-state")).toHaveAttribute("data-linked", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Your ChatApp account couldn't be unlinked. Try again.");
  });
});

describe("#1440 slice 5 coming back from the link page", () => {
  const land = async (q: string) => {
    window.history.replaceState(null, "", `/settings/notifications${q}`);
    render(<NotificationsSection api={mockApi({ channels: [inbox, chat(true)] })} onSignedOut={() => undefined} go={() => undefined} />);
    const note = await screen.findByTestId("notifications-link-note");
    expect(window.location.search).toBe("");
    expect(window.location.pathname).toBe("/settings/notifications");
    await vi.waitFor(() => expect(document.activeElement).toBe(note));
    return note;
  };

  it("result=ok: a status that the account is linked", async () => {
    const note = await land("?link=chatapp%3Anotify&result=ok");
    expect(note).toHaveAttribute("role", "status");
    expect(note).toHaveTextContent("Your ChatApp account is linked.");
  });

  for (const [code, text] of [
    ["state_expired", "The link took too long. Start again."],
    ["state_used", "This link was already used. Start again."],
    ["other_session", "Start again from this browser."],
    ["plugin_unavailable", "ChatApp isn't running right now. Try again later."],
  ] as const) it(`core's ${code} has its own words, with no code shown`, async () => {
    const note = await land(`?link=chatapp%3Anotify&result=refused&code=${code}`);
    expect(note).toHaveAttribute("role", "alert");
    expect(note).toHaveTextContent(text);
    expect(screen.queryByTestId("notifications-link-code")).toBeNull();
  });

  it("a plugin's code gets the generic words, with the code in brackets", async () => {
    const note = await land("?link=chatapp%3Anotify&result=refused&code=plugin_error");
    expect(note).toHaveTextContent("ChatApp couldn't link your account. Try again. [plugin_error]");
    expect(screen.getByTestId("notifications-link-code").tagName).toBe("CODE");
  });

  for (const code of ["Bad<b>x</b>", "a".repeat(33), "has space"]) it(`a code like ${code.slice(0, 12)} is dropped`, async () => {
    const note = await land(`?link=chatapp%3Anotify&result=refused&code=${encodeURIComponent(code)}`);
    expect(note).toHaveTextContent(/^ChatApp couldn't link your account\. Try again\.$/);
    expect(screen.queryByTestId("notifications-link-code")).toBeNull();
  });

  it("a channel no longer listed is named by its id, as text", async () => {
    const note = await land("?link=gone%3Anotify&result=ok");
    expect(note).toHaveTextContent("Your gone:notify account is linked.");
  });

  it("ignores an address with no link return", () => {
    expect(parseLinkReturn("?link=x")).toBeUndefined();
    expect(parseLinkReturn("?result=ok")).toBeUndefined();
    expect(parseLinkReturn("?link=x&result=maybe")).toBeUndefined();
    expect(parseLinkReturn("?link=x&result=ok&code=state_used")).toEqual({ channel: "x", ok: true });
  });
});

describe("#1440 slice 5 api.ts client", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  function stub(answers: Record<string, unknown>) {
    const calls: { method: string; url: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url });
      const body = url === "/api/session" ? { role: "member", csrfToken: "c" } : answers[`${init?.method ?? "GET"} ${url}`];
      return new Response(JSON.stringify(body ?? {}), { status: 200, headers: { "content-type": "application/json" } });
    }));
    return calls;
  }

  it("keeps a well-formed link and drops any other shape", async () => {
    stub({ "GET /api/me/notifications": { channels: [
      { id: "a", label: "A", on: true, link: { linked: true } },
      { id: "b", label: "B", on: false, link: { linked: "yes" } },
      { id: "c", label: "C", on: false, link: null },
      { id: "d", label: "D", on: false },
      { id: 5, label: "bad", on: true },
    ] } });
    const api = new Api();
    expect(await api.notificationChannels()).toEqual([
      { id: "a", label: "A", on: true, link: { linked: true } },
      { id: "b", label: "B", on: false },
      { id: "c", label: "C", on: false },
      { id: "d", label: "D", on: false },
    ]);
  });

  it("POSTs and DELETEs the channel's link route", async () => {
    const calls = stub({ "POST /api/me/notifications/chat%3An/link": { url: "https://x.example/" }, "DELETE /api/me/notifications/chat%3An/link": { linked: false } });
    const api = new Api();
    await api.session();
    expect(await api.linkNotificationChannel("chat:n")).toBe("https://x.example/");
    expect(await api.unlinkNotificationChannel("chat:n")).toBe(false);
    expect(calls.filter((c) => c.url.includes("/link")).map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST /api/me/notifications/chat%3An/link", "DELETE /api/me/notifications/chat%3An/link"]);
  });
});
