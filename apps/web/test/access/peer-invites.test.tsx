import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, normalizeInvite, type InviteView } from "../../src/api";
import { IncomingInvites, InviteSection, INVITE_TEXT, inviteErrorText } from "../../src/PeerInvites";

afterEach(cleanup);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

/** A fake Api with the invite calls; `rows` is what GET returns, read on every call so a test can change it. */
function fake(rows: InviteView[] | undefined, o: { publicAddress?: boolean; send?: (n: string) => Promise<InviteView> } = {}) {
  const state = { rows };
  const api = {
    publicAddress: o.publicAddress ?? false,
    peerInvites: vi.fn(async () => state.rows),
    sendInvite: vi.fn(o.send ?? (async (n: string) => { const i: InviteView = { id: "inv_new", direction: "out", name: n, state: "waiting" }; state.rows = [...(state.rows ?? []), i]; return i; })),
    acceptInvite: vi.fn(async () => undefined),
    declineInvite: vi.fn(async () => undefined),
    cancelInvite: vi.fn(async () => undefined),
  };
  return { api: api as unknown as Api & typeof api, state };
}

describe("D98 invites: what the page accepts from its server", () => {
  it("keeps the code only in the `code` state, formats it as 123 456, and drops bad names, states and directions", () => {
    expect(normalizeInvite({ id: "inv_1", direction: "out", name: "ann", state: "code", code: "123456" })).toEqual({ id: "inv_1", direction: "out", name: "ann", state: "code", code: "123 456" });
    expect(normalizeInvite({ id: "inv_1", direction: "in", name: "ann", state: "confirming", code: "123456" })).toEqual({ id: "inv_1", direction: "in", name: "ann", state: "confirming" });
    expect(normalizeInvite({ id: "inv_1", direction: "out", name: "ann", state: "code", code: "12345x" })).toEqual({ id: "inv_1", direction: "out", name: "ann", state: "code" });
    expect(normalizeInvite({ id: "inv_1", direction: "out", name: "<b>ann</b>", state: "waiting" })).toBeUndefined();
    expect(normalizeInvite({ id: "inv_1", direction: "out", name: "ann", state: "declined" })).toBeUndefined(); // the sender never sees a decline
    expect(normalizeInvite({ id: "inv_1", direction: "in", name: "ann", state: "not_accepted" })).toBeUndefined();
    expect(normalizeInvite({ id: "inv 1", direction: "in", name: "ann", state: "code" })).toBeUndefined();
  });
  it("routes: list, send (name only), accept, decline and cancel; a server without invites reads as undefined", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    let have = true;
    let status = 404;
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
      calls.push([String(u), i]);
      if (String(u) === "/api/session") return json({ csrfToken: "t" });
      if (!have) return json({ error: status === 501 ? "invites_unavailable" : "not found" }, status);
      if (String(u) === "/api/peers/invites" && (i?.method ?? "GET") === "POST") return json({ invite: { id: "inv_2", direction: "out", name: "ann", state: "waiting" } }, 201);
      return json({ invites: [{ id: "inv_2", direction: "out", name: "ann", state: "waiting" }] });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.peerInvites()).toEqual([{ id: "inv_2", direction: "out", name: "ann", state: "waiting" }]);
    expect((await api.sendInvite("ann")).state).toBe("waiting");
    expect(JSON.parse(String(calls.at(-1)![1]!.body))).toEqual({ name: "ann" });
    await api.acceptInvite("inv_2"); expect(calls.at(-1)![0]).toBe("/api/peers/invites/inv_2/accept");
    await api.declineInvite("inv_2"); expect(calls.at(-1)![0]).toBe("/api/peers/invites/inv_2/decline");
    await api.cancelInvite("inv_2"); expect(calls.at(-1)![0]).toBe("/api/peers/invites/inv_2"); expect(calls.at(-1)![1]!.method).toBe("DELETE");
    await expect(api.sendInvite("Not a name!")).rejects.toMatchObject({ code: "name_invalid" });
    have = false;
    expect(await api.peerInvites()).toBeUndefined();
    status = 501; // main before the pairing record is wired: the section hides the same way
    expect(await api.peerInvites()).toBeUndefined();
  });
});

describe("D98 invites: the sender (Settings → Other Orcies)", () => {
  it("invites by name, then shows D98's waiting line, then the code with Cancel; nothing shows before a code arrives", async () => {
    const { api, state } = fake([]);
    render(<InviteSection api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} />);
    expect(await screen.findByText(INVITE_TEXT.label)).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("invite-name"), { target: { value: "Ann" } });
    expect(screen.getByTestId("invite-send")).toHaveTextContent("Invite");
    fireEvent.click(screen.getByTestId("invite-send"));
    await waitFor(() => expect(api.sendInvite).toHaveBeenCalledWith("ann"));
    expect(await screen.findByTestId("invite-waiting")).toHaveTextContent("Invite sent to ann. When they open it, a code will show here for you both to compare.");
    expect(screen.queryByTestId("invite-out-code")).toBeNull();
    expect(screen.getByTestId("invite-cancel")).toBeEnabled();
    cleanup();
    state.rows = [{ id: "inv_new", direction: "out", name: "ann", state: "code", code: "123 456" }];
    render(<InviteSection api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("invite-out-code")).toHaveTextContent("123 456");
    expect(screen.getByTestId("invite-out")).toHaveTextContent(INVITE_TEXT.readIt);
    expect(screen.getByTestId("invite-out")).toHaveTextContent(INVITE_TEXT.compareOutside);
    expect(screen.queryByTestId("invite-public-note")).toBeNull();
    fireEvent.click(screen.getByTestId("invite-cancel"));
    await waitFor(() => expect(api.cancelInvite).toHaveBeenCalledWith("inv_new"));
  });
  it("one 'Not accepted' for a decline or an expiry; failed says to invite again; a paired row leaves and reloads the list", async () => {
    const onPaired = vi.fn();
    const { api } = fake([
      { id: "inv_a", direction: "out", name: "ann", state: "not_accepted" },
      { id: "inv_b", direction: "out", name: "bob", state: "failed" },
      { id: "inv_c", direction: "out", name: "cy", state: "paired" },
    ]);
    render(<InviteSection api={api} publicAddress={false} pollMs={0} onPaired={onPaired} onSignedOut={() => undefined} liveRelayNames={["cy"]} />);
    expect(await screen.findByTestId("invite-not-accepted")).toHaveTextContent("ann: Not accepted");
    expect(screen.getByTestId("invite-out-failed")).toHaveTextContent(`bob: ${INVITE_TEXT.failedSender}`);
    expect(screen.getByTestId("invite-out-failed")).toHaveTextContent("bob: this pairing didn't work. Invite them again if you still want to connect.");
    expect(screen.getAllByTestId("invite-out")).toHaveLength(2);
    expect(screen.queryByTestId("invite-cancel")).toBeNull();
    await waitFor(() => expect(onPaired).toHaveBeenCalled());
    // Commander's D101 walk: a paired invite leaves one "linked" line, not an empty section.
    expect(screen.getAllByTestId("invite-linked").map((e) => e.textContent)).toEqual(["cy: linked with this Orcie. It's in the list of Other Orcies below."]);
  });
  it("on the accepting side, a paired invite shows one linked line, once per name (commander's D101 walk)", async () => {
    const { api } = fake([
      { id: "inv_d", direction: "in", name: "d101-alpha", state: "paired" },
      { id: "inv_e", direction: "out", name: "d101-alpha", state: "paired" },
      { id: "inv_f", direction: "in", name: "zed", state: "paired" },
    ]);
    render(<InviteSection api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} liveRelayNames={["d101-alpha", "zed"]} />);
    expect((await screen.findAllByTestId("invite-linked")).map((e) => e.textContent)).toEqual(["d101-alpha: linked with this Orcie. It's in the list of Other Orcies below.", "zed: linked with this Orcie. It's in the list of Other Orcies below."]);
    expect(screen.getByTestId("invite-name")).toHaveValue("");
  });
  it("a paired invite whose peer is cut or gone says nothing about being linked (QA on 0b58d6ec)", async () => {
    const { api } = fake([{ id: "inv_d", direction: "in", name: "d101-alpha", state: "paired" }]);
    render(<InviteSection api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} liveRelayNames={["other-orcie"]} />);
    expect(await screen.findByTestId("invite-name")).toBeInTheDocument();
    expect(screen.queryByTestId("invite-linked")).toBeNull();
  });
  it("refusals use D98's words; a bad name is caught before sending", async () => {
    expect(inviteErrorText(new ApiError(409, "invite_blocked"))).toBe("You can't invite this name right now.");
    expect(inviteErrorText(new ApiError(409, "invite_ended"))).toBe("This invite is no longer open.");
    expect(inviteErrorText(new ApiError(409, "no_name"))).toBe("Link this Orcie and claim a name in Settings before you invite another Orcie.");
    const { api } = fake([], { send: async () => { throw new ApiError(409, "invite_blocked"); } });
    render(<InviteSection api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} />);
    fireEvent.change(await screen.findByTestId("invite-name"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("invite-send"));
    expect(await screen.findByTestId("invite-form-error")).toHaveTextContent("Use the other Orcie's name: 3 to 32 characters, a-z, 0-9 and -, not starting or ending with -.");
    for (const bad of ["-ann", "ann-", "xn--ann"]) {
      fireEvent.change(screen.getByTestId("invite-name"), { target: { value: bad } });
      fireEvent.click(screen.getByTestId("invite-send"));
      await waitFor(() => expect(screen.getByTestId("invite-form-error")).toHaveTextContent("not starting or ending with -."));
    }
    fireEvent.change(screen.getByTestId("invite-name"), { target: { value: "admin" } }); // reserved: no Orcie can hold it
    fireEvent.click(screen.getByTestId("invite-send"));
    await waitFor(() => expect(screen.getByTestId("invite-form-error")).toHaveTextContent("No Orcie uses that name."));
    expect(api.sendInvite).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("invite-name"), { target: { value: "ann" } });
    fireEvent.click(screen.getByTestId("invite-send"));
    expect(await screen.findByTestId("invite-form-error")).toHaveTextContent("You can't invite this name right now.");
  });
  it("on the public address the code carries D98's warning", async () => {
    const { api } = fake([{ id: "inv_1", direction: "out", name: "ann", state: "code", code: "123 456" }]);
    render(<InviteSection api={api} publicAddress pollMs={0} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("invite-public-note")).toHaveTextContent(INVITE_TEXT.publicAddress);
  });
  it("a server without invite routes shows no invite field", async () => {
    const { api } = fake(undefined);
    const { container } = render(<InviteSection api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} />);
    await waitFor(() => expect(api.peerInvites).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});

describe("D98 invites: the receiver (Needs you)", () => {
  it("shows the name and the code with D98's line and one-press Accept and Decline; no fingerprint, no Google address", async () => {
    const onCount = vi.fn();
    const { api } = fake([{ id: "inv_1", direction: "in", name: "ann", state: "code", code: "654 321" }]);
    render(<IncomingInvites api={api} publicAddress={false} pollMs={0} onCount={onCount} onSignedOut={() => undefined} />);
    const card = await screen.findByTestId("invite-in");
    expect(card).toHaveTextContent("ann wants to connect with your Orcie.");
    expect(screen.getByTestId("invite-in-code")).toHaveTextContent("654 321");
    expect(card).toHaveTextContent(INVITE_TEXT.checkIt);
    expect(card.textContent).not.toMatch(/@|[0-9a-f]{4} [0-9a-f]{4}/);
    expect(screen.queryByText(/They match/)).toBeNull();
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1));
    fireEvent.click(screen.getByTestId("invite-accept"));
    await waitFor(() => expect(api.acceptInvite).toHaveBeenCalledWith("inv_1"));
    fireEvent.click(screen.getByTestId("invite-decline"));
    await waitFor(() => expect(api.declineInvite).toHaveBeenCalledWith("inv_1"));
  });
  it("confirming says it's waiting, with no button (only the sender can cancel); failed says to ask again; a code row without a code isn't offered", async () => {
    const { api } = fake([
      { id: "inv_1", direction: "in", name: "ann", state: "confirming" },
      { id: "inv_2", direction: "in", name: "bob", state: "failed" },
      { id: "inv_3", direction: "in", name: "cy", state: "code" },
      { id: "inv_4", direction: "in", name: "dee", state: "declined" },
    ]);
    render(<IncomingInvites api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("invite-confirming")).toHaveTextContent("Waiting for ann to finish pairing.");
    expect(screen.getByTestId("invite-in-failed")).toHaveTextContent(`bob: ${INVITE_TEXT.failedReceiver}`);
    expect(screen.getByTestId("invite-in-failed")).toHaveTextContent("bob: this pairing didn't work. Ask them to invite you again.");
    expect(screen.getAllByTestId("invite-in")).toHaveLength(2);
    expect(screen.queryByTestId("invite-accept")).toBeNull();
    expect(screen.getByTestId("invite-confirming").closest("li")!.querySelectorAll("button")).toHaveLength(0);
    expect(screen.queryByTestId("invite-in-cancel")).toBeNull();
    expect(api.cancelInvite).not.toHaveBeenCalled();
  });
  it("a 2fa_required on Accept or Invite leaves no refusal line (the two-step screen takes over)", async () => {
    const { api } = fake([{ id: "inv_1", direction: "in", name: "ann", state: "code", code: "654 321" }], { send: async () => { throw new ApiError(403, "2fa_required"); } });
    api.acceptInvite.mockRejectedValueOnce(new ApiError(403, "2fa_required"));
    render(<InviteSection api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("invite-accept"));
    await waitFor(() => expect(api.acceptInvite).toHaveBeenCalled());
    fireEvent.change(screen.getByTestId("invite-name"), { target: { value: "ann" } });
    fireEvent.click(screen.getByTestId("invite-send"));
    await waitFor(() => expect(api.sendInvite).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId("invite-send")).toBeEnabled());
    expect(screen.queryByTestId("invite-error")).toBeNull();
    expect(screen.queryByTestId("invite-form-error")).toBeNull();
  });
  it("Accept on an ended invite says so", async () => {
    const { api } = fake([{ id: "inv_1", direction: "in", name: "ann", state: "code", code: "654 321" }]);
    api.acceptInvite.mockRejectedValueOnce(new ApiError(409, "invite_ended"));
    render(<IncomingInvites api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("invite-accept"));
    expect(await screen.findByTestId("invite-error")).toHaveTextContent("This invite is no longer open.");
  });
});

describe("D98 invites: the `invites` event", () => {
  it("carries the bell count and bumps the cards' reload counter; a bad count keeps the last one", async () => {
    const { applyEvent, initialState } = await import("../../src/stream-state");
    let s = applyEvent(initialState(), { id: 1, type: "invites", waiting: 1 } as never);
    expect(s.invites).toEqual({ waiting: 1, changes: 1 });
    s = applyEvent(s, { id: 2, type: "invites", waiting: -3 } as never);
    expect(s.invites).toEqual({ waiting: 1, changes: 2 });
    s = applyEvent(s, { id: 3, type: "invites", waiting: 0 } as never);
    expect(s.invites).toEqual({ waiting: 0, changes: 3 });
  });
  it("a bump refetches the Settings card and the Needs-you card without polling", async () => {
    const out = () => undefined;
    const { api, state } = fake([]);
    const { rerender } = render(<InviteSection api={api} publicAddress={false} pollMs={0} changes={0} onSignedOut={out} />);
    await screen.findByTestId("invite-section");
    rerender(<InviteSection api={api} publicAddress={false} pollMs={0} changes={0} onSignedOut={out} />);
    expect(api.peerInvites).toHaveBeenCalledTimes(1);
    state.rows = [{ id: "inv_9", direction: "out", name: "ann", state: "code", code: "123 456" }];
    rerender(<InviteSection api={api} publicAddress={false} pollMs={0} changes={1} onSignedOut={out} />);
    expect(await screen.findByTestId("invite-out-code")).toHaveTextContent("123 456");
    cleanup();
    const b = fake([]);
    const onCount = vi.fn();
    const r2 = render(<IncomingInvites api={b.api} publicAddress={false} pollMs={0} changes={0} onCount={onCount} onSignedOut={out} />);
    await waitFor(() => expect(b.api.peerInvites).toHaveBeenCalledTimes(1));
    r2.rerender(<IncomingInvites api={b.api} publicAddress={false} pollMs={0} changes={0} onCount={onCount} onSignedOut={out} />);
    expect(b.api.peerInvites).toHaveBeenCalledTimes(1);
    b.state.rows = [{ id: "inv_8", direction: "in", name: "bob", state: "code", code: "654 321" }];
    r2.rerender(<IncomingInvites api={b.api} publicAddress={false} pollMs={0} changes={1} onCount={onCount} onSignedOut={out} />);
    expect(await screen.findByTestId("invite-in-code")).toHaveTextContent("654 321");
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(1)); // the count is reported in an effect after the render
  });
  it("Needs you doesn't say nothing needs you while an invite waits, and reports the count to the bell", async () => {
    const { NeedsPage } = await import("../../src/NeedsPage");
    const { api } = fake([{ id: "inv_8", direction: "in", name: "bob", state: "code", code: "654 321" }]);
    const full = Object.assign(api, { promises: async () => [], requests: async () => ({ requests: [], openCount: 0 }), accessRequests: async () => ({ requests: [] }), notices: async () => [], sessions: async () => [] });
    const onInvitesCount = vi.fn();
    render(<NeedsPage api={full as unknown as Api} agents={[]} rooms={[]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} onAccessCount={() => undefined} onInvitesCount={onInvitesCount} />);
    expect(await screen.findByTestId("invite-in")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("needs-empty")).toHaveTextContent("Nothing else from your agents."));
    await waitFor(() => expect(onInvitesCount).toHaveBeenLastCalledWith(1));
  });
});

describe("D98 invites: refusals read from the server's body", () => {
  it.each([[{ error: "no_name", code: "no_name" }], [{ error: "no_name" }]])("no_name (%j) shows the lead's line, not the generic one", async (body) => {
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => {
      if (String(u) === "/api/session") return json({ csrfToken: "t" });
      if ((i?.method ?? "GET") === "POST") return json(body, 409);
      return json({ invites: [] });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    render(<InviteSection api={api} publicAddress={false} pollMs={0} onSignedOut={() => undefined} />);
    fireEvent.change(await screen.findByTestId("invite-name"), { target: { value: "ann" } });
    fireEvent.click(screen.getByTestId("invite-send"));
    expect(await screen.findByTestId("invite-form-error")).toHaveTextContent("Link this Orcie and claim a name in Settings before you invite another Orcie.");
  });
});
