// #297 [automapal-orcie-fe-2]: Settings → Safety and Account a11y. The turn-on confirms (relaxed mode, host agents) take focus
// on Cancel, name the risk on both buttons, close on Escape with focus back on the switch, and keep Cancel focusable while
// saving; loading lines are statuses; Account's Unlink keeps focus while saving and hands it to Link once it is gone.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { SafetySection } from "../../src/SafetySection";
import { HostAgentsSection } from "../../src/HostAgentsSection";
import { SettingsPage } from "../../src/SettingsPage";

const pending = <T,>() => { let done!: (v: T) => void; const p = new Promise<T>((r) => { done = r; }); return { p, done }; };

const CASES = [
  {
    name: "relaxed mode", sw: "safety-relaxed", confirm: "safety-confirm", risk: "Web pages and files",
    mount: (set: (on: boolean) => Promise<unknown>, get: () => Promise<unknown> = async () => ({ relaxed: false })) =>
      render(<SafetySection api={{ safety: vi.fn(get), setSafety: vi.fn(set), hostAgents: vi.fn(async () => undefined) } as unknown as Api} onSignedOut={() => undefined} />),
  },
  {
    name: "host agents", sw: "host-agents-switch", confirm: "host-agents-confirm", risk: "runs as you",
    mount: (set: (on: boolean) => Promise<unknown>, get: () => Promise<unknown> = async () => ({ on: false })) =>
      render(<HostAgentsSection api={{ hostAgents: vi.fn(get), setHostAgents: vi.fn(set) } as never} onSignedOut={() => undefined} />),
  },
] as const;

describe("Settings → Safety confirms (#297)", () => {
  for (const c of CASES) {
    it(`${c.name}: opening the confirm moves focus to Cancel, and both buttons are described by the risk line`, async () => {
      c.mount(async () => ({}));
      fireEvent.click(await screen.findByTestId(c.sw));
      const no = screen.getByTestId(`${c.confirm}-no`), yes = screen.getByTestId(`${c.confirm}-yes`);
      await waitFor(() => expect(document.activeElement).toBe(no));
      for (const b of [no, yes]) {
        const id = b.getAttribute("aria-describedby");
        expect(id).toBeTruthy();
        expect(document.getElementById(id!)).toHaveTextContent(c.risk);
      }
    });
    it(`${c.name}: Escape closes the confirm and gives focus back to the switch`, async () => {
      const set = vi.fn(async () => ({}));
      c.mount(set);
      const sw = await screen.findByTestId(c.sw);
      fireEvent.click(sw);
      fireEvent.keyDown(screen.getByTestId(`${c.confirm}-no`), { key: "Escape" });
      expect(screen.queryByTestId(c.confirm)).toBeNull();
      expect(document.activeElement).toBe(sw);
      expect(set).not.toHaveBeenCalled();
    });
    it(`${c.name}: while Turn on saves, Cancel stays focusable (aria-disabled) and does nothing`, async () => {
      const save = pending<unknown>();
      c.mount(() => save.p);
      fireEvent.click(await screen.findByTestId(c.sw));
      fireEvent.click(screen.getByTestId(`${c.confirm}-yes`));
      const no = screen.getByTestId(`${c.confirm}-no`);
      await waitFor(() => expect(no).toHaveAttribute("aria-disabled", "true"));
      expect(no).not.toBeDisabled();
      no.focus();
      fireEvent.click(no);
      fireEvent.keyDown(no, { key: "Escape" });
      expect(screen.getByTestId(c.confirm)).toBeInTheDocument();
      expect(document.activeElement).toBe(no);
      save.done(c.name === "relaxed mode" ? { relaxed: true } : { on: true });
      await waitFor(() => expect(screen.queryByTestId(c.confirm)).toBeNull());
    });
    it(`${c.name}: the loading line is a status`, async () => {
      const load = pending<unknown>();
      c.mount(async () => ({}), () => load.p);
      expect(await screen.findByRole("status")).toHaveTextContent("Loading");
    });
  }
});

describe("Settings → Account: Google unlink (#297)", () => {
  const people = (linked: () => boolean) => vi.fn(async () => [{ id: "owner", role: "owner", name: "Owner", googleLinked: linked() }]);
  it("Unlink keeps focus while it saves, then focus moves to Link", async () => {
    let linked = true;
    const done = pending<void>();
    const api = { authMethods: vi.fn(async () => ({ google: true })), people: people(() => linked), unlinkGoogle: vi.fn(() => done.p.then(() => { linked = false; })) } as unknown as Api;
    render(<SettingsPage api={api} onSignedOut={() => undefined} linkPending={false} />);
    const unlink = await screen.findByTestId("google-unlink");
    unlink.focus();
    fireEvent.click(unlink);
    await waitFor(() => expect(unlink).toHaveAttribute("aria-disabled", "true"));
    expect(unlink).not.toBeDisabled();
    expect(document.activeElement).toBe(unlink);
    fireEvent.click(unlink); // a second press while saving is ignored
    done.done();
    const link = await screen.findByTestId("google-link");
    await waitFor(() => expect(document.activeElement).toBe(link));
    expect(api.unlinkGoogle).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("settings-note").closest("[role=status]")).not.toBeNull(); // [automapal-orcie-fe-3] inside the always-present status
  });
  it("the Google loading line is a status", async () => {
    const api = { authMethods: vi.fn(() => new Promise(() => undefined)), people: vi.fn(() => new Promise(() => undefined)) } as unknown as Api;
    render(<SettingsPage api={api} onSignedOut={() => undefined} linkPending={false} />);
    // #191: the language picker's status is beside it (empty until a change), so pick the loading one by its text.
    expect((await screen.findAllByRole("status")).filter((s) => /Loading/.test(s.textContent ?? ""))).toHaveLength(1);
  });
});
