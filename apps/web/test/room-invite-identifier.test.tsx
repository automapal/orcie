// C4 r2 host invite by identifier: the "Invite an Orcie" form in the room's share panel. [automapal-orcie-fe-2]
import { describe, expect, it, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError, Api } from "../src/api";
import { RoomSharing } from "../src/RoomSharing";
import { setLocale } from "../src/i18n";

afterEach(() => { cleanup(); setLocale("en"); });

const ID = "alice.user.orcie.automapal.com";
function open(onInvite?: (i: string) => Promise<void>) {
  render(<RoomSharing sharedWith={[]} remoteMembers={[]} loadPaired={async () => []} onShare={vi.fn()} onUnshare={vi.fn()} onRemoveAgent={vi.fn()} onInvite={onInvite} />);
  fireEvent.click(screen.getByTestId("room-share"));
}
const type = async (v: string) => fireEvent.change(await screen.findByTestId("share-invite-identifier"), { target: { value: v } });

describe("invite an Orcie by identifier", () => {
  it("no form without onInvite", async () => {
    open(undefined);
    await screen.findByTestId("share-none");
    expect(screen.queryByTestId("share-invite")).toBeNull();
  });
  it("sent: sends the trimmed identifier, says it was sent, clears the field", async () => {
    const onInvite = vi.fn(async () => {});
    open(onInvite);
    expect(await screen.findByTestId("share-invite-send")).toBeDisabled();
    await type(`  ${ID} `);
    fireEvent.click(screen.getByTestId("share-invite-send"));
    expect(await screen.findByTestId("share-invite-sent")).toHaveTextContent(`Invitation sent to ${ID}.`);
    expect(onInvite).toHaveBeenCalledWith(ID);
    expect(screen.getByTestId("share-invite-identifier")).toHaveValue("");
  });
  it.each([
    [400, "bad_identifier", "That isn't a valid Orcie identifier."],
    [409, "not_paired", "You aren't paired with that Orcie yet."],
    [409, "name_changed", "belongs to a different Orcie"],
    [409, "name_unchecked", "Couldn't check that name right now."],
  ])("refused %s %s: says so, nothing shown as sent, text kept", async (status, code, text) => {
    open(async () => { throw new ApiError(status, code); });
    await type(ID);
    fireEvent.click(screen.getByTestId("share-invite-send"));
    expect(await screen.findByTestId("room-share-error")).toHaveTextContent(text);
    expect(screen.queryByTestId("share-invite-sent")).toBeNull();
    expect(screen.getByTestId("share-invite-identifier")).toHaveValue(ID);
  });
  it("zh-CN refusal", async () => {
    setLocale("zh-CN");
    open(async () => { throw new ApiError(409, "not_paired"); });
    await type(ID);
    fireEvent.click(screen.getByTestId("share-invite-send"));
    expect(await screen.findByTestId("room-share-error")).toHaveTextContent("你还没有与该 Orcie 配对");
  });
  it("api posts {identifier} to /orcies", async () => {
    const calls: Array<{ url: string; body: string }> = [];
    const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" };
    const f = (async (u: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(u), body: String(init?.body) }); return new Response(JSON.stringify(calls.length === 1 ? session : {}), { status: 200, headers: { "Content-Type": "application/json" } }); }) as typeof fetch;
    const api = new Api({ fetch: f });
    await api.session(); calls.length = 0;
    await api.inviteOrcie("r_1", ID);
    expect(calls[0]).toEqual({ url: "/api/conversations/r_1/orcies", body: JSON.stringify({ identifier: ID }) });
  });
});
