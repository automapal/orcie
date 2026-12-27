// @vitest-environment jsdom
// #467 [automapal-orcie-fe-4]: the web side of be-3's #1320. In a member's chat with an agent they manage, Stop, Pause and
// Resume call the server and say what happened; a 403 cannot_send (or a session that cannot send) shows the agent as
// read-only instead of the controls. In en and zh-CN. This fails on be3/member-agent-controls, which has no such controls.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { managedInDm } from "../../src/App";
import { ManagedControls } from "../../src/ManagedControls";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

const AGENT = { id: "a1", name: "Scout" };
function controls(over: Partial<Parameters<typeof ManagedControls>[0]> = {}) {
  const props = {
    agent: AGENT, readOnly: false,
    onStop: vi.fn(async () => true as boolean | undefined),
    onPause: vi.fn(async (_id: string, on: boolean) => on),
    onReadOnly: vi.fn(), onSignedOut: vi.fn(), ...over,
  };
  const view = render(<ManagedControls {...props} />);
  return { props, view };
}

describe("managedInDm", () => {
  const managed = [{ id: "a1", name: "Scout" }, { id: "a2", name: "Ada" }];
  it("finds the managed agent by the DM's ids, else by its title", () => {
    expect(managedInDm(managed, { title: "x", memberIds: ["u1", "a2"] })?.id).toBe("a2");
    expect(managedInDm(managed, { title: "Scout" })?.id).toBe("a1");
    expect(managedInDm(managed, { title: "Scout", memberIds: ["u1", "a9"] })).toBeUndefined();
  });
});

describe.each(["en", "zh-CN"] as const)("a manager's agent controls (%s)", (locale) => {
  it("Stop, Pause and Resume call the server for that agent and say what happened", async () => {
    act(() => setLocale(locale));
    const { props } = controls();
    expect(screen.getByRole("group", { name: t("managed.heading", { name: "Scout" }) })).toBeInTheDocument();
    const status = screen.getByTestId("managed-done");
    expect(status).toHaveAttribute("role", "status");

    fireEvent.click(screen.getByRole("button", { name: t("managed.aria", { verb: t("managed.stop"), name: "Scout" }) }));
    await waitFor(() => expect(status).toHaveTextContent(t("managed.done.stop", { name: "Scout" })));
    expect(props.onStop).toHaveBeenCalledWith("a1");

    fireEvent.click(screen.getByTestId("managed-pause"));
    await waitFor(() => expect(status).toHaveTextContent(t("managed.done.paused", { name: "Scout" })));
    expect(props.onPause).toHaveBeenLastCalledWith("a1", true);

    fireEvent.click(screen.getByTestId("managed-resume"));
    await waitFor(() => expect(status).toHaveTextContent(t("managed.done.resumed", { name: "Scout" })));
    expect(props.onPause).toHaveBeenLastCalledWith("a1", false);
  });

  it("a Stop with no turn running says the agent was idle", async () => {
    act(() => setLocale(locale));
    controls({ onStop: vi.fn(async () => false) });
    fireEvent.click(screen.getByTestId("managed-stop"));
    await waitFor(() => expect(screen.getByTestId("managed-done")).toHaveTextContent(t("managed.done.idle", { name: "Scout" })));
  });

  it("a 403 cannot_send tells the parent the member is read-only, which then shows a note", async () => {
    act(() => setLocale(locale));
    const refuse = vi.fn(async () => { throw new ApiError(403, "cannot_send"); });
    const { props, view } = controls({ onPause: refuse as never });
    fireEvent.click(screen.getByTestId("managed-pause"));
    await waitFor(() => expect(props.onReadOnly).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("managed-error")).toBeNull();
    view.rerender(<ManagedControls {...props} readOnly />);
    expect(screen.queryByTestId("managed-controls")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("managed-read-only")).toHaveTextContent(t("managed.readOnly", { name: "Scout" }));
  });

  it("a 404 says the member no longer manages the agent, as an alert", async () => {
    act(() => setLocale(locale));
    controls({ onStop: vi.fn(async () => { throw new ApiError(404, "not_found"); }) });
    fireEvent.click(screen.getByTestId("managed-stop"));
    const err = await screen.findByTestId("managed-error");
    expect(err).toHaveAttribute("role", "alert");
    expect(err).toHaveTextContent(t("managed.notManaged", { name: "Scout" }));
    expect(screen.getByTestId("managed-stop")).toHaveAttribute("aria-describedby", err.id);
  });

  it("a Resume of an owner's pause says only an owner can resume it", async () => {
    act(() => setLocale(locale));
    const { props } = controls({ onPause: vi.fn(async () => { throw new ApiError(403, "paused_by_owner"); }) });
    fireEvent.click(screen.getByTestId("managed-resume"));
    expect(await screen.findByTestId("managed-error")).toHaveTextContent(t("managed.pausedByOwner", { name: "Scout" }));
    expect(props.onReadOnly).not.toHaveBeenCalled();
    expect(screen.getByTestId("managed-controls")).toBeInTheDocument();
  });

  it("a member who cannot send sees only the read-only note", () => {
    act(() => setLocale(locale));
    controls({ readOnly: true });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent(t("managed.readOnly", { name: "Scout" }));
  });
});
