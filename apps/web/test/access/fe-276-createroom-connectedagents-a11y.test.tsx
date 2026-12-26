// #276 [automapal-orcie-frontend]: Create a room and Connected agents, read by a screen reader, in English and Chinese.
// Create a room: every field has a name; Create is aria-disabled (and keeps focus) while it works; a failed Create is an alert
// tied to the name field and to Create, and focus goes to the name field, which reads it. Connected agents: each card is named
// by its agent's name, service and state together, and each card's buttons name the agent they act on.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CreateRoomForm } from "../../src/CreateRoomForm";
import { ConnectedAgentsSection } from "../../src/ConnectedAgents";
import { setLocale, t as tr, type TKey } from "../../src/i18n";
import type { AgentView } from "../../src/contract";

afterEach(() => { act(() => setLocale("en")); document.body.innerHTML = ""; });
const described = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const agent = (id: string, name: string) => ({ id, name, kind: "container", status: "idle" }) as unknown as AgentView;
const linked = (id: string, name: string, status: "connected" | "login expired") =>
  ({ id, name, kind: "connected", status: "idle", connector: { service: "Acme Cloud", status } }) as unknown as AgentView;

describe.each(["en", "zh-CN"] as const)("%s", (lang) => {
  const t = (k: string, v?: Record<string, string>) => tr(k as TKey, v, lang);

  describe("Create a room", () => {
    it("names every field, keeps focus on an aria-disabled Create while busy, and on a failure focuses the name, which reads the error", async () => {
      act(() => setLocale(lang));
      let fail!: (e: Error) => void;
      const onCreate = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
      render(<CreateRoomForm agents={[agent("a1", "Ada"), agent("a2", "Bo")]} onCreate={onCreate} onCancel={() => undefined} />);
      const name = screen.getByTestId("room-title");
      expect(name).toHaveAccessibleName(t("room.create.name"));
      expect(screen.getByRole("group", { name: t("room.create.agents") })).toBeInTheDocument();
      expect(screen.getByRole("checkbox", { name: /Ada/ })).toBeInTheDocument();
      expect(screen.getByRole("checkbox", { name: /Bo/ })).toBeInTheDocument();

      fireEvent.change(name, { target: { value: "launch" } });
      const create = screen.getByTestId("room-create");
      create.focus();
      fireEvent.click(create);
      await waitFor(() => expect(create).toHaveAttribute("aria-disabled", "true"));
      expect(create).not.toBeDisabled(); // disabled would drop focus to the page
      expect(create).toHaveFocus();
      expect(create).toHaveTextContent(t("room.create.creating"));
      fireEvent.click(create);
      expect(onCreate).toHaveBeenCalledTimes(1);

      await act(async () => { fail(new Error("boom")); });
      const error = await screen.findByRole("alert");
      expect(error.textContent).not.toBe("");
      expect(name).toHaveAttribute("aria-invalid", "true");
      expect(described(name)).toContain(error.textContent);
      expect(described(create)).toContain(error.textContent);
      await waitFor(() => expect(name).toHaveFocus());
      expect(create).not.toHaveAttribute("aria-disabled");
    });
  });

  describe("Connected agents", () => {
    it("reads each card's name, service and state together, and each button names its agent", async () => {
      act(() => setLocale(lang));
      const api = {
        agents: vi.fn(async () => [linked("c1", "Ada", "connected"), linked("c2", "Bo", "login expired")]),
        connectAgent: vi.fn(), signInConnector: vi.fn(), probeConnector: vi.fn(), removeConnector: vi.fn(),
      };
      render(<ConnectedAgentsSection api={api as never} onSignedOut={() => undefined} />);
      await screen.findAllByTestId("connector-card");
      const list = screen.getByTestId("connector-list");
      for (const [who, state] of [["Ada", "connected.status.ok"], ["Bo", "connected.status.expired"]] as const) {
        const card = within(list).getByRole("listitem", { name: new RegExp(`${who}.*Acme Cloud.*${t(state)}`) });
        expect(within(card).getByTestId("connector-check")).toHaveAccessibleName(t("connected.check.for", { name: who }));
        expect(within(card).getByTestId("connector-remove")).toHaveAccessibleName(t("connected.remove.for", { name: who }));
        // Label in name (WCAG 2.5.3): what a button shows starts what it is called.
        expect(t("connected.check.for", { name: who }).startsWith(t("connected.check"))).toBe(true);
        expect(t("connected.remove.for", { name: who }).startsWith(t("connected.remove"))).toBe(true);
      }
      const bo = within(list).getByRole("listitem", { name: /Bo/ });
      expect(within(bo).getByTestId("connector-signin-submit")).toHaveAccessibleName(t("connected.signin.for", { name: "Bo" }));
      fireEvent.click(within(bo).getByTestId("connector-remove"));
      expect(within(bo).getByTestId("connector-remove-yes")).toHaveAccessibleName(t("connected.remove.for", { name: "Bo" }));
    });
  });
});
