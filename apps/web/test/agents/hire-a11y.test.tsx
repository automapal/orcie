// [automapal-orcie-fe] Hire dialog keyboard focus: a refused host hire puts focus on the error (the submit button was
// disabled under it, so focus fell to the page body), and Retry on the session list puts it on what loads in its place
// (the button itself goes away while loading).
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HireForm } from "../../src/HireForm";
import { ApiError } from "../../src/api";

const providers = async () => [
  { id: "claude", name: "Claude", signedIn: true, models: ["claude-opus-5-5"], defaultModel: "claude-opus-5-5" },
];
const base = { agents: [], takenNames: [], loadProviders: providers, onDone: vi.fn(), onSkip: vi.fn(), onCancel: vi.fn() };

describe("Hire dialog focus", () => {
  // #218 [automapal-orcie-fe]: Hire is aria-disabled while busy now, so focus never falls off it; a refusal leaves it there
  // and the button names the error (the alert also announces it).
  it("keeps focus on Hire when a host hire is refused", async () => {
    render(<HireForm {...base} side onHireHost={vi.fn(async () => { throw new ApiError(400, "folder_outside_home"); })} />);
    await screen.findByTestId("hire-provider");
    fireEvent.click(screen.getByTestId("hire-where-host").querySelector("input")!);
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Site" } });
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Dev" } });
    fireEvent.change(screen.getByTestId("hire-host-folder"), { target: { value: "/etc/site" } });
    screen.getByTestId("hire-submit").focus();
    fireEvent.click(screen.getByTestId("hire-submit"));
    const err = await screen.findByTestId("hire-host-error");
    await waitFor(() => expect(screen.getByTestId("hire-submit")).toHaveFocus());
    expect(screen.getByTestId("hire-submit").getAttribute("aria-describedby")).toContain(err.id);
  });
  it("moves focus to the session list after Retry, or to the message shown instead", async () => {
    let calls = 0;
    const load = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("down");
      if (calls === 2) return [];
      return [{ name: "work", windows: 1, attached: false, folder: "~/work", command: "claude" }];
    });
    render(<HireForm {...base} side onHireHost={vi.fn(async () => undefined)} onLinkHost={vi.fn(async () => undefined)} loadTmuxSessions={load} />);
    await screen.findByTestId("hire-provider");
    fireEvent.click(screen.getByTestId("hire-where-link").querySelector("input")!);
    screen.getByTestId("hire-where-link").querySelector("input")!.focus();
    fireEvent.click(await screen.findByTestId("hire-host-sessions-retry"));
    const empty = await screen.findByTestId("hire-host-sessions-empty");
    await waitFor(() => expect(empty).toHaveFocus());
    // Loading the first time (choosing "link") leaves focus where the owner is.
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("leaves focus alone when the sessions load without a Retry", async () => {
    const load = vi.fn(async () => [{ name: "work", windows: 1, attached: false, folder: "~/work", command: "claude" }]);
    render(<HireForm {...base} side onHireHost={vi.fn(async () => undefined)} onLinkHost={vi.fn(async () => undefined)} loadTmuxSessions={load} />);
    await screen.findByTestId("hire-provider");
    const radio = screen.getByTestId("hire-where-link").querySelector("input")!;
    radio.focus();
    fireEvent.click(radio);
    await screen.findByTestId("hire-host-session");
    expect(radio).toHaveFocus();
  });
});
