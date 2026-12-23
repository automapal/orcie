// C4 r2 #198: waiting unpaired invites from the host room view (`invitesPending`) in the share panel. [automapal-orcie-fe-4]
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InviteOrcieState } from "../../src/api";
import { RoomSharing, sharingOf, type PendingInvite, type RemoteMember, type SharedOrg } from "../../src/RoomSharing";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); setLocale("en"); });

const ID = "bob.user.orcie.automapal.com";
const SINCE = "2026-12-21T12:00:00.000Z";
const PENDING: PendingInvite = { identifier: ID, name: "bob", since: SINCE };
const loadPaired = async () => [];
const base = {
  loadPaired, sharedWith: [] as readonly SharedOrg[], remoteMembers: [] as readonly RemoteMember[],
  invitesPending: [] as readonly PendingInvite[], onShare: vi.fn(async () => undefined), onUnshare: vi.fn(async () => undefined), onRemoveAgent: vi.fn(async () => undefined),
};

describe("waiting unpaired invites in the share panel", () => {
  it("sharingOf reads well-formed invitesPending items and drops malformed ones", () => {
    expect(sharingOf({ invitesPending: [
      PENDING,
      { identifier: "", name: "bob", since: SINCE },
      { identifier: "eve.user.orcie.automapal.com", name: 3, since: SINCE },
      { identifier: "eve.user.orcie.automapal.com", name: "eve", since: "yesterday" },
      null,
      { identifier: "eve.user.orcie.automapal.com", name: "eve", since: SINCE, extra: "ignored" },
    ] })).toEqual({
      sharedWith: [], remoteMembers: [],
      invitesPending: [PENDING, { identifier: "eve.user.orcie.automapal.com", name: "eve", since: SINCE }],
    });
    expect(sharingOf({ invitesPending: "not a list" }).invitesPending).toEqual([]);
  });

  it("lists each waiting invite with its identifier and since time (en)", async () => {
    render(<RoomSharing {...base} invitesPending={[PENDING]} />);
    fireEvent.click(screen.getByTestId("room-share"));
    const rows = await screen.findAllByTestId("share-invite-pending");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent(`Pairing requested with ${ID}. Invite sent when they accept.`);
    expect(rows[0]).toHaveAttribute("data-identifier", ID);
    expect(rows[0]).toHaveAttribute("data-since", SINCE);
    expect(screen.queryByTestId("share-none")).toBeNull();
  });

  it("reads in zh-CN", async () => {
    setLocale("zh-CN");
    render(<RoomSharing {...base} invitesPending={[PENDING]} />);
    fireEvent.click(screen.getByTestId("room-share"));
    expect(await screen.findByTestId("share-invite-pending")).toHaveTextContent(`已请求与 ${ID} 配对。对方接受后会发送邀请。`);
  });

  it("replaces the local pairing line with the room view's row and never brings it back after the invite goes out", async () => {
    const onInvite = vi.fn(async (): Promise<InviteOrcieState> => "pairing");
    const { rerender } = render(<RoomSharing {...base} onInvite={onInvite} />);
    fireEvent.click(screen.getByTestId("room-share"));
    fireEvent.change(await screen.findByTestId("share-invite-identifier"), { target: { value: ID } });
    fireEvent.click(screen.getByTestId("share-invite-send"));
    expect(await screen.findByTestId("share-invite-sent")).toHaveAttribute("data-state", "pairing");
    rerender(<RoomSharing {...base} onInvite={onInvite} invitesPending={[PENDING]} />);
    await waitFor(() => expect(screen.queryByTestId("share-invite-sent")).toBeNull());
    expect(screen.getAllByTestId("share-invite-pending")).toHaveLength(1);
    rerender(<RoomSharing {...base} onInvite={onInvite} sharedWith={[{ peerId: "p-bob", org: "Bob Co" }]} invitesPending={[]} />);
    await waitFor(() => expect(screen.queryByTestId("share-invite-pending")).toBeNull());
    expect(screen.queryByTestId("share-invite-sent")).toBeNull();
    expect(screen.getByTestId("share-org")).toHaveTextContent("Shared with Bob Co");
  });
});
