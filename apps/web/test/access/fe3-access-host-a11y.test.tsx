// AccessRequests + HostAgent a11y [automapal-orcie-fe-3], in English and Chinese. Opening Approve… or Deny… moves focus into what
// opened, and Cancel or Escape puts it back on the button that opened it. A busy button keeps focus. An answered card hands focus
// to the next card, or to the Needs you panel once none are left. Restart and Unlink hand focus to the bar once their button goes.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessRequests } from "../../src/AccessRequests";
import { HostAgentBar } from "../../src/HostAgent";
import { ApiError, type Api } from "../../src/api";
import type { HostAgentView } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const row = (id: string, displayName: string) => ({ id, displayName, email: `${id}@example.test`, requestedAt: when(-3_600_000), expiresAt: when(86_400_000) });
const card = (id: string) => screen.getAllByTestId("access-card").find((c) => c.dataset.id === id)!;

function mount(api: Record<string, unknown>) {
  return render(<div data-testid="needs-panel" tabIndex={0}>
    <AccessRequests api={api as unknown as Api} rooms={[{ id: "room1", title: "Team" }]} changes={0} onCount={() => undefined} onSignedOut={() => undefined} />
  </div>);
}

describe("access requests", () => {
  for (const [locale, picker, ask] of [["en", "What Ann Lee can use", "Turn Ann Lee down?"], ["zh-CN", "Ann Lee 可以使用的内容", "要拒绝 Ann Lee 吗？"]] as const) {
    it(`${locale}: Approve… and Deny… move focus in, name what they open, and Cancel / Escape put it back`, async () => {
      act(() => setLocale(locale));
      mount({ accessRequests: vi.fn(async () => ({ requests: [row("p_ann", "Ann Lee"), row("p_bo", "Bo Chen")], full: false })) });
      await screen.findAllByTestId("access-card");
      const c = within(card("p_ann"));
      expect(c.getByTestId("access-approve")).toHaveAccessibleDescription("Ann Lee");
      expect(c.getByTestId("access-deny")).toHaveAccessibleDescription("Ann Lee");

      c.getByTestId("access-approve").focus();
      fireEvent.click(c.getByTestId("access-approve"));
      expect(c.getByTestId("access-picker")).toHaveAccessibleName(picker);
      await waitFor(() => expect(c.getByTestId("access-role-viewer")).toHaveFocus());
      fireEvent.keyDown(c.getByTestId("access-role-viewer"), { key: "Escape" });
      expect(c.queryByTestId("access-picker")).toBeNull();
      await waitFor(() => expect(c.getByTestId("access-approve")).toHaveFocus());

      c.getByTestId("access-deny").focus();
      fireEvent.click(c.getByTestId("access-deny"));
      expect(c.getByTestId("access-deny-box")).toHaveAccessibleName(expect.stringContaining(ask));
      await waitFor(() => expect(c.getByTestId("access-cancel")).toHaveFocus());
      fireEvent.click(c.getByTestId("access-cancel"));
      await waitFor(() => expect(c.getByTestId("access-deny")).toHaveFocus());
    });
  }

  it("a refused Deny keeps focus on Deny, which stays focusable while busy and runs once", async () => {
    let refuse!: (e: unknown) => void;
    const denyAccess = vi.fn(() => new Promise((_, rej) => { refuse = rej; }));
    mount({ accessRequests: vi.fn(async () => ({ requests: [row("p_ann", "Ann Lee")], full: false })), denyAccess });
    const c = within(await screen.findByTestId("access-card"));
    fireEvent.click(c.getByTestId("access-deny"));
    const deny = c.getByTestId("access-deny-confirm");
    deny.focus();
    fireEvent.click(deny);
    expect(deny).toHaveAttribute("aria-disabled", "true");
    expect(deny).not.toBeDisabled();
    fireEvent.click(deny);
    expect(denyAccess).toHaveBeenCalledTimes(1);
    await act(async () => refuse(new ApiError(409, "answered")));
    expect(await c.findByTestId("access-card-error")).toBeInTheDocument();
    expect(deny).toHaveFocus();
  });

  it("an answered card hands focus to the next card, then to the Needs you panel", async () => {
    let left = [row("p_ann", "Ann Lee"), row("p_bo", "Bo Chen")];
    const accessRequests = vi.fn(async () => ({ requests: left, full: false }));
    const denyAccess = vi.fn(async (id: string) => { left = left.filter((r) => r.id !== id); });
    mount({ accessRequests, denyAccess });
    await screen.findAllByTestId("access-card");
    fireEvent.click(within(card("p_ann")).getByTestId("access-deny"));
    fireEvent.click(within(card("p_ann")).getByTestId("access-deny-confirm"));
    await waitFor(() => expect(within(card("p_bo")).getByTestId("access-approve")).toHaveFocus());
    fireEvent.click(within(card("p_bo")).getByTestId("access-deny"));
    fireEvent.click(within(card("p_bo")).getByTestId("access-deny-confirm"));
    await waitFor(() => expect(screen.queryByTestId("access-card")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("needs-panel")).toHaveFocus());
  });
});

describe("host agent bar", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    it(`${locale}: Restart and Unlink hand focus to the bar, named by its folder line, once their button goes`, async () => {
      act(() => setLocale(locale));
      function Host() {
        const [host, setHost] = useState<HostAgentView>({ folder: "/srv/site", state: "crashed", tmuxSession: "work" } as HostAgentView);
        return <HostAgentBar host={host} onSignedOut={() => undefined}
          onRestart={async () => { setHost((h) => ({ ...h, state: "running" })); }}
          onUnlink={async () => { setHost((h) => ({ ...h, tmuxSession: undefined })); }} />;
      }
      render(<Host />);
      const bar = screen.getByTestId("host-agent-bar");
      expect(bar).toHaveAccessibleName(screen.getByTestId("host-agent-folder").textContent!);
      const restart = screen.getByTestId("host-agent-restart");
      restart.focus();
      fireEvent.click(restart);
      await waitFor(() => expect(screen.queryByTestId("host-agent-restart")).toBeNull());
      await waitFor(() => expect(bar).toHaveFocus());
      screen.getByTestId("host-agent-unlink").focus();
      fireEvent.click(screen.getByTestId("host-agent-unlink"));
      await waitFor(() => expect(screen.queryByTestId("host-agent-unlink")).toBeNull());
      await waitFor(() => expect(bar).toHaveFocus());
    });
  }

  it("a failed Unlink keeps focus on Unlink, focusable while busy, and runs once", async () => {
    let refuse!: (e: unknown) => void;
    const onUnlink = vi.fn(() => new Promise<void>((_, rej) => { refuse = rej; }));
    render(<HostAgentBar host={{ folder: "/srv/site", state: "running", tmuxSession: "work" } as HostAgentView} onUnlink={onUnlink} onSignedOut={() => undefined} />);
    const unlink = screen.getByTestId("host-agent-unlink");
    unlink.focus();
    fireEvent.click(unlink);
    expect(unlink).toHaveAttribute("aria-disabled", "true");
    expect(unlink).not.toBeDisabled();
    fireEvent.click(unlink);
    expect(onUnlink).toHaveBeenCalledTimes(1);
    await act(async () => refuse(new ApiError(500, "x")));
    expect(await screen.findByTestId("host-agent-error")).toBeInTheDocument();
    expect(unlink).toHaveFocus();
  });
});
