// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { InviteLinks, LINK_TEXT, linkState, roomsWord, usesLine } from "../../src/InviteLinks";
import { JoinPage, joinTokenOf, SignedOut, takeSigninOutcome } from "../../src/SignedOut";
import { Api as ApiClient, ApiError, isJoinUrl, parseInviteLinks, type Api, type InviteLinkRow } from "../../src/api";

const TOKEN = "AbCdEfGhIjKlMnOpQrStUv";
const URL_OK = `https://orcie.example/join/${TOKEN}`;
const future = new Date(Date.now() + 6 * 86_400_000).toISOString();
const ROW: InviteLinkRow = { id: "l1", uses: 1, used: 0, expiresAt: future, letInWithoutAsking: false, role: "member", rooms: ["r1"] };
const rooms = [{ id: "r1", title: "General" }, { id: "r2", title: "Design" }];
const fake = (over: Partial<Record<"inviteLinks" | "createInviteLink" | "revokeInviteLink", unknown>> = {}) => ({
  inviteLinks: vi.fn().mockResolvedValue([]),
  createInviteLink: vi.fn().mockResolvedValue({ ...ROW, url: URL_OK }),
  revokeInviteLink: vi.fn().mockResolvedValue(undefined),
  ...over,
}) as unknown as Api;
afterEach(() => { window.history.replaceState({}, "", "/"); });

describe("invite links: parsing (D113)", () => {
  it("keeps well-formed rows, drops the rest, never carries a url", () => {
    const out = parseInviteLinks([{ ...ROW, url: URL_OK }, { ...ROW, id: "bad id" }, { ...ROW, uses: 26 }, { ...ROW, used: 2 }, { ...ROW, expiresAt: "x" }]);
    expect(out).toHaveLength(1);
    expect(out[0]).not.toHaveProperty("url");
  });
  it("a copyable link is exactly https?://host/join/<token>", () => {
    expect(isJoinUrl(URL_OK)).toBe(true);
    for (const u of [`javascript:alert(1)//join/${TOKEN}`, `https://x/join/${TOKEN}?a=1`, `https://x/join/${TOKEN}#h`, `https://u:p@x/join/${TOKEN}`, "https://x/join/short", `https://x/other/${TOKEN}`]) expect(isJoinUrl(u), u).toBe(false);
  });
  it("states and the uses line", () => {
    expect(linkState(ROW)).toBe("active");
    expect(linkState({ ...ROW, used: 1 })).toBe("used_up");
    // The server's word wins over the counts and dates (lead's 402f09b5).
    expect(linkState({ ...ROW, state: "revoked" })).toBe("revoked");
    expect(linkState({ ...ROW, used: 1, state: "active" })).toBe("active");
    expect(parseInviteLinks([{ ...ROW, state: "used_up" }, { ...ROW, state: "weird" }]).map((l) => l.state)).toEqual(["used_up", undefined]);
    expect(linkState({ ...ROW, expiresAt: new Date(Date.now() - 1000).toISOString() })).toBe("expired");
    expect(linkState({ ...ROW, revoked: true })).toBe("revoked");
    expect(usesLine(ROW)).toBe("Single-use");
    expect([0, 1, 3].map(roomsWord)).toEqual(["no rooms yet", "1 room", "3 rooms"]);
    expect(usesLine({ uses: 10, used: 3 })).toBe("3 of 10 used");
  });
});

describe("invite links: the create answer (QA on 14c10984)", () => {
  const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" };
  const client = async (body: unknown) => {
    const c = new ApiClient({ fetch: (async (u: string) => new Response(JSON.stringify(String(u).endsWith("/api/session") ? session : body), { status: String(u).endsWith("/api/session") ? 200 : 201, headers: { "Content-Type": "application/json" } })) as unknown as typeof fetch });
    await c.session();
    return c;
  };
  it("a create answer whose url isn't a join link is refused, so nothing odd is ever offered to copy", async () => {
    for (const url of [`javascript:alert(1)//join/${TOKEN}`, `https://x/join/${TOKEN}?next=//evil`, "https://x/settings", undefined]) {
      await expect((await client({ ...ROW, url })).createInviteLink({ uses: 1, days: 7 }), String(url)).rejects.toMatchObject({ code: "bad_answer" });
    }
    await expect((await client({ ...ROW, url: URL_OK })).createInviteLink({ uses: 1, days: 7 })).resolves.toMatchObject({ id: "l1", url: URL_OK });
  });
  it("a refused answer shows an error and no link", async () => {
    const api = fake({ createInviteLink: vi.fn().mockRejectedValue(new ApiError(500, "bad_answer")) });
    render(<InviteLinks api={api} rooms={rooms} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("link-new"));
    fireEvent.click(screen.getByTestId("link-create"));
    expect(await screen.findByTestId("link-error")).toBeTruthy();
    expect(screen.queryByTestId("link-url")).toBeNull();
  });
});

describe("invite links in People (D113)", () => {
  it("hidden while the server doesn't serve them", async () => {
    const api = fake({ inviteLinks: vi.fn().mockResolvedValue(undefined) });
    const { container } = render(<InviteLinks api={api} rooms={rooms} onSignedOut={vi.fn()} />);
    await waitFor(() => expect(api.inviteLinks).toHaveBeenCalled());
    expect(container.querySelector("[data-testid=invite-links]")).toBeNull();
  });
  it("single-use by default, 7 days, the picker's grants; the link shows once with Copy, and Done forgets it", async () => {
    const api = fake();
    render(<InviteLinks api={api} rooms={rooms} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("link-new"));
    expect((screen.getByTestId("link-single") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByTestId("link-days") as HTMLSelectElement).value).toBe("7");
    expect(screen.queryByTestId("link-auto")).toBeNull();
    // D3667 §4 (Q195) [automapal-orcie-fe-4]: Member by default, no room list.
    expect(screen.getByTestId("access-role-member")).toBeChecked();
    expect(screen.queryAllByTestId("access-room")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("link-create"));
    await waitFor(() => expect(api.createInviteLink).toHaveBeenCalledWith({ uses: 1, days: 7, role: "member", canSend: true, rooms: [] }));
    const field = await screen.findByTestId("link-url") as HTMLInputElement;
    expect(field.value).toBe(URL_OK);
    expect(field.readOnly).toBe(true);
    expect(screen.getByTestId("link-once").textContent).toBe(LINK_TEXT.once);
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    fireEvent.click(screen.getByTestId("link-copy"));
    await waitFor(() => expect(write).toHaveBeenCalledWith(URL_OK));
    expect((await screen.findByTestId("link-copied")).textContent).toBe(LINK_TEXT.copied);
    fireEvent.click(screen.getByTestId("link-done"));
    expect(screen.queryByTestId("link-url")).toBeNull();
    expect(document.body.innerHTML.includes(TOKEN)).toBe(false);
  });
  it("several people: the count, 'let in without asking', and the approval note", async () => {
    const api = fake({ createInviteLink: vi.fn().mockResolvedValue({ ...ROW, uses: 10, letInWithoutAsking: true, url: URL_OK }) });
    render(<InviteLinks api={api} rooms={rooms} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("link-new"));
    fireEvent.click(screen.getByTestId("link-several"));
    expect(screen.getByTestId("link-approval-note").textContent).toBe(LINK_TEXT.queueNote);
    fireEvent.change(screen.getByTestId("link-uses"), { target: { value: "26" } });
    expect((screen.getByTestId("link-create") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("link-uses"), { target: { value: "10" } });
    fireEvent.click(screen.getByTestId("link-auto"));
    expect(screen.getByTestId("link-approval-note").textContent).toBe(LINK_TEXT.autoNote);
    fireEvent.change(screen.getByTestId("link-days"), { target: { value: "30" } });
    fireEvent.click(screen.getByTestId("link-create"));
    await waitFor(() => expect(api.createInviteLink).toHaveBeenCalledWith({ uses: 10, days: 30, letInWithoutAsking: true, role: "member", canSend: true, rooms: [] }));
    expect((await screen.findByTestId("link-made-meta")).textContent).toContain(LINK_TEXT.autoNote);
  });
  it("single-use never sends letInWithoutAsking, even after ticking it for several and switching back", async () => {
    const api = fake();
    render(<InviteLinks api={api} rooms={rooms} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("link-new"));
    fireEvent.click(screen.getByTestId("link-several"));
    fireEvent.click(screen.getByTestId("link-auto"));
    fireEvent.click(screen.getByTestId("link-single"));
    expect(screen.queryByTestId("link-auto")).toBeNull();
    fireEvent.click(screen.getByTestId("link-create"));
    await waitFor(() => expect(api.createInviteLink).toHaveBeenCalled());
    const body = (api.createInviteLink as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Record<string, unknown>;
    expect(body["uses"]).toBe(1);
    expect(body).not.toHaveProperty("letInWithoutAsking");
  });
  it("lists links with their state; only an active one can be revoked, after a confirm", async () => {
    const api = fake({ inviteLinks: vi.fn().mockResolvedValue([{ ...ROW, state: "active" }, { ...ROW, id: "l2", uses: 10, used: 10, state: "used_up" }, { ...ROW, id: "l3", state: "revoked" }, { ...ROW, id: "l4", state: "expired" }]) });
    render(<InviteLinks api={api} rooms={rooms} onSignedOut={vi.fn()} />);
    const rows = await screen.findAllByTestId("link-row");
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual(["active", "used_up", "revoked", "expired"]);
    expect(screen.getAllByTestId("link-revoke")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("link-revoke"));
    fireEvent.click(screen.getByTestId("link-revoke-confirm"));
    await waitFor(() => expect(api.revokeInviteLink).toHaveBeenCalledWith("l1"));
    expect(api.inviteLinks).toHaveBeenCalledTimes(2);
  });
  it("a refused create says why and keeps the form", async () => {
    const api = fake({ createInviteLink: vi.fn().mockRejectedValue(new ApiError(400, "bad_grants")) });
    render(<InviteLinks api={api} rooms={rooms} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("link-new"));
    fireEvent.click(screen.getByTestId("link-create"));
    expect((await screen.findByTestId("link-error")).textContent).toContain("weren't accepted");
    expect(screen.getByTestId("link-form")).toBeTruthy();
  });
});

describe("the join page (D113)", () => {
  it("reads the token only from /join/<token>", () => {
    expect(joinTokenOf(`/join/${TOKEN}`)).toBe(TOKEN);
    expect(joinTokenOf(`/join/${TOKEN}/`)).toBe(TOKEN);
    expect(joinTokenOf("/join/short")).toBeUndefined();
    expect(joinTokenOf(`/join/${TOKEN}/x`)).toBeUndefined();
    expect(joinTokenOf("/settings")).toBeUndefined();
  });
  it("a working link: the Orcie's name and Sign in with Google carrying the token", async () => {
    render(<JoinPage api={{ joinInfo: vi.fn().mockResolvedValue({ orcieName: "Acme" }), joinWithPassword: vi.fn() }} token={TOKEN} />);
    expect((await screen.findByTestId("join-title")).textContent).toBe("You're invited to Acme");
    const a = screen.getByTestId("join-google") as HTMLAnchorElement;
    expect(a.getAttribute("href")).toBe(`/api/auth/google/start?join=${TOKEN}`);
    expect(a.rel).toBe("noreferrer");
  });
  it("no name: a plain title", async () => {
    render(<JoinPage api={{ joinInfo: vi.fn().mockResolvedValue({}), joinWithPassword: vi.fn() }} token={TOKEN} />);
    expect((await screen.findByTestId("join-title")).textContent).toBe("You're invited to an Orcie");
  });
  it("unknown, used-up, expired or revoked: one answer, no sign-in button", async () => {
    render(<JoinPage api={{ joinInfo: vi.fn().mockResolvedValue(undefined), joinWithPassword: vi.fn() }} token={TOKEN} />);
    expect(await screen.findByTestId("join-unknown")).toBeTruthy();
    expect(screen.queryByTestId("join-google")).toBeNull();
  });
  it("back from Google with already_member: says so above the button", async () => {
    render(<JoinPage api={{ joinInfo: vi.fn().mockResolvedValue({}), joinWithPassword: vi.fn() }} token={TOKEN} outcome="already_member" />);
    expect((await screen.findByTestId("signin-outcome")).textContent).toContain("You already have access");
  });
});

describe("back from Google after a refused link (backend's ?join= codes)", () => {
  it("reads ?join=already_member and ?join=link_unknown, cleans the address, and an odd code reads as link_unknown", () => {
    for (const [q, want] of [["already_member", "already_member"], ["link_unknown", "link_unknown"], ["weird", "link_unknown"]] as const) {
      window.history.replaceState({}, "", `/?join=${q}&x=1`);
      expect(takeSigninOutcome()).toBe(want);
      expect(window.location.search).toBe("?x=1");
    }
    window.history.replaceState({}, "", "/");
    expect(takeSigninOutcome()).toBeUndefined();
  });
  it("the signed-out page says it", async () => {
    const api = { authMethods: vi.fn().mockResolvedValue({ google: true }) } as unknown as Api;
    render(<SignedOut api={api} outcome="link_unknown" />);
    expect(screen.getByTestId("signin-outcome").textContent).toContain("That invite link doesn't work any more");
  });
});
