// #1631 gap 5 [automapal-orcie-fe-2]: the status card shows "waiting for the owner" while the agent has an open ask_owner
// (typing `owner: true`) and "offline, reconnecting" while its connector's heartbeat is lost (typing `offline: true`);
// the next typing event without them clears them.
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ExternalCards } from "../../src/ExternalCard";
import { applyEvent, cardOf, initialState } from "../../src/stream-state";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); });

const claimId = "3f9c1a2b" + "0".repeat(24);
const typing = (extra: Record<string, unknown>) => ({ type: "typing", conversationId: "c1", agentId: "a1", on: true, claimId, ...extra }) as never;

describe("#1631 gap 5 card state", () => {
  it("keeps owner and offline from the typing event, beside the session wait, and drops bad values", () => {
    expect(cardOf({ claimId, owner: true, offline: true })).toEqual({ claimId, owner: true, offline: true });
    expect(cardOf({ claimId, waiting: "session", queued: 3, owner: true })).toEqual({ claimId, waiting: { queued: 3 }, owner: true });
    expect(cardOf({ claimId, waiting: "owner", owner: "yes", offline: "yes" })).toEqual({ claimId });
    expect(cardOf({ claimId, waiting: "session", queued: 2 })).toEqual({ claimId, waiting: { queued: 2 } });
  });

  it("the next typing event without them clears them", () => {
    let s = applyEvent(initialState(), typing({ owner: true, offline: true }));
    expect(s.externalCards?.c1?.a1).toMatchObject({ owner: true, offline: true });
    s = applyEvent(s, typing({ offline: true }));
    expect(s.externalCards?.c1?.a1?.owner).toBeUndefined();
    expect(s.externalCards?.c1?.a1?.offline).toBe(true);
    s = applyEvent(s, typing({}));
    expect(s.externalCards?.c1?.a1).toEqual({ claimId });
  });
});

describe("#1631 gap 5 room header label", () => {
  for (const zh of [false, true]) it(`shows waiting for the owner and offline, reconnecting only while set${zh ? " (zh-CN)" : ""}`, () => {
    if (zh) act(() => setLocale("zh-CN"));
    const { rerender } = render(<ExternalCards names={{ a1: "Far" }} cards={{ a1: { claimId } }} />);
    expect(screen.queryByTestId("room-external-card-owner")).toBeNull();
    expect(screen.queryByTestId("room-external-card-offline")).toBeNull();
    rerender(<ExternalCards names={{ a1: "Far" }} cards={{ a1: { claimId, owner: true } }} />);
    expect(screen.getByTestId("room-external-card-owner")).toHaveTextContent(zh ? "正在等待负责人回复" : "waiting for the owner");
    expect(screen.getByTestId("room-external-card")).toHaveAttribute("data-state", "waiting");
    expect(screen.queryByTestId("room-external-card-offline")).toBeNull();
    rerender(<ExternalCards names={{ a1: "Far" }} cards={{ a1: { claimId, offline: true } }} />);
    expect(screen.getByTestId("room-external-card-offline")).toHaveTextContent(zh ? "已离线，正在重新连接" : "offline, reconnecting");
    expect(screen.getByTestId("room-external-card")).toHaveAttribute("data-state", "offline");
    expect(screen.queryByTestId("room-external-card-owner")).toBeNull();
    // Both waits at once: the session wait with its queue and the owner wait show side by side.
    rerender(<ExternalCards names={{ a1: "Far" }} cards={{ a1: { claimId, waiting: { queued: 2 }, owner: true } }} />);
    expect(screen.getByTestId("room-external-card-waiting")).toBeInTheDocument();
    expect(screen.getByTestId("room-external-card-queued")).toBeInTheDocument();
    expect(screen.getByTestId("room-external-card-owner")).toBeInTheDocument();
    expect(screen.getByTestId("room-external-card")).toHaveAttribute("data-state", "waiting");
  });
});
