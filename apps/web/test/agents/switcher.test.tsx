import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Sidebar } from "../../src/Sidebar";
import type { HeldSession } from "../../src/sessions";

const owner: HeldSession = { slot: "owner", name: "Owner", role: "owner", current: true };
const member: HeldSession = { slot: "member", name: "Ada", role: "member", current: false };

function mount(held: HeldSession[], role: "owner" | "member" = "owner", onSwitch = vi.fn(async () => undefined)) {
  const load = vi.fn(async () => held);
  render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined}
    me={{ email: "x@example.test", role }} switcher={{ load, onSwitch, returnPath: () => "/r/ops" }} />);
  fireEvent.click(screen.getByTestId("tools-more"));
  return { load, onSwitch };
}

describe("D94 account switcher", () => {
  it("lists the other held session and switches to it; the current one isn't offered", async () => {
    const { onSwitch, load } = mount([owner, member]);
    fireEvent.click(await screen.findByTestId("more-switch-member"));
    expect(screen.getByTestId("more-switch-member")).toHaveTextContent("Switch to Ada (member)");
    expect(onSwitch).toHaveBeenCalledWith("member");
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("more-switch-owner")).toBeNull();
    expect(screen.queryByTestId("more-add-account")).toBeNull();
  });
  it("an owner with no member session gets Add another account, back to this page on this site", async () => {
    mount([owner]);
    const a = await screen.findByTestId("more-add-account");
    expect(a.getAttribute("href")).toBe("/api/auth/google/start?slot=member&return=%2Fr%2Fops");
  });
  it("a member never gets Add another account", async () => {
    const { load } = mount([{ ...member, current: true }], "member");
    await waitFor(() => expect(load).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId("more-add-account")).toBeNull();
    expect(screen.queryByTestId("more-switch-owner")).toBeNull();
  });
  it("a session that has ended says so and rereads the list", async () => {
    const { load } = mount([owner, member], "owner", vi.fn(async () => { throw new Error("no_session"); }));
    fireEvent.click(await screen.findByTestId("more-switch-member"));
    expect(await screen.findByTestId("more-switch-note")).toHaveTextContent("That account's session has ended.");
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId("more-switch-member")).toBeNull();
  });
  it("the removal isn't permanent: once that account is signed in again, the next menu open lists it", async () => {
    const { load } = mount([owner, member], "owner", vi.fn(async () => { throw new Error("no_session"); }));
    fireEvent.click(await screen.findByTestId("more-switch-member"));
    await screen.findByTestId("more-switch-note");
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId("more-switch-member")).toBeNull();
    // Signed in to the member account again: the server's list names a live member session.
    fireEvent.click(screen.getByTestId("tools-more"));
    fireEvent.click(screen.getByTestId("tools-more"));
    expect(await screen.findByTestId("more-switch-member")).toHaveTextContent("Switch to Ada (member)");
    expect(screen.queryByTestId("more-switch-note")).toBeNull();
  });
});

describe("D94 switcher before the server has it", () => {
  it("held sessions answering 404: no switch rows, no Add another account, no note, and sign-out stays", async () => {
    const { ApiError } = await import("../../src/api");
    const load = vi.fn(async () => { throw new ApiError(404); });
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined}
      me={{ email: "x@example.test", role: "owner" }} switcher={{ load, onSwitch: vi.fn(async () => undefined), returnPath: () => "/" }} />);
    fireEvent.click(screen.getByTestId("tools-more"));
    await waitFor(() => expect(load).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId("more-add-account")).toBeNull();
    expect(screen.queryByTestId("more-switch-owner")).toBeNull();
    expect(screen.queryByTestId("more-switch-member")).toBeNull();
    expect(screen.queryByTestId("more-switch-note")).toBeNull();
    expect(screen.getByTestId("more-sign-out")).toBeInTheDocument();
  });
});
