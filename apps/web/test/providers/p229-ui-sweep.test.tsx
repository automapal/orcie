// #229 UI sweep fixes (Settings → Connected agents and the consent dialog). [automapal-orcie-frontend]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { ConnectedAgentsSection, ConnectorConsent } from "../../src/ConnectedAgents";
import type { AgentView } from "../../src/contract";

const view = (id: string, name: string, status: "connected" | "login expired") =>
  ({ id, name, kind: "connected", status: "idle", connector: { service: "Acme Cloud", status } }) as unknown as AgentView;
const mk = (list: readonly AgentView[]) => ({
  agents: vi.fn(async () => list),
  connectAgent: vi.fn(async () => view("c9", "New", "login expired")),
  signInConnector: vi.fn(async (id: string) => view(id, id === "c1" ? "Alpha" : "Beta", "connected")),
  probeConnector: vi.fn(async (id: string) => ({ probe: "ok" as const, agent: view(id, id === "c1" ? "Alpha" : "Beta", "connected") })),
  removeConnector: vi.fn(async (id: string) => view(id, "x", "connected")),
});
const names = () => screen.getAllByTestId("connector-card").map((c) => c.querySelector(".connector-name")?.textContent);

describe("#229 sweep: a card keeps its place", () => {
  it("Check connection on the first card leaves it first, with focus on its button", async () => {
    render(<ConnectedAgentsSection api={mk([view("c1", "Alpha", "connected"), view("c2", "Beta", "connected")])} onSignedOut={() => {}} />);
    await waitFor(() => expect(names()).toEqual(["Alpha", "Beta"]));
    const check = within(screen.getAllByTestId("connector-card")[0]!).getByTestId("connector-check");
    check.focus();
    fireEvent.click(check);
    await screen.findByTestId("connector-card-note");
    expect(names()).toEqual(["Alpha", "Beta"]);
    expect(document.activeElement).toBe(within(screen.getAllByTestId("connector-card")[0]!).getByTestId("connector-check"));
  });
  it("signing in again on an expired card leaves it in place", async () => {
    render(<ConnectedAgentsSection api={mk([view("c1", "Alpha", "login expired"), view("c2", "Beta", "connected")])} onSignedOut={() => {}} />);
    fireEvent.change(await screen.findByTestId("connector-signin-token"), { target: { value: "tok" } });
    fireEvent.click(screen.getByTestId("connector-signin-submit"));
    await waitFor(() => expect(screen.queryByTestId("connector-signin")).toBeNull());
    expect(names()).toEqual(["Alpha", "Beta"]);
  });
});

describe("#229 sweep: consent buttons are 44px tall at every width", () => {
  it("the dialog carries the class the tap-size rule targets, and the rule sets 44px", () => {
    render(<ConnectorConsent agentName="Alpha" service="Acme Cloud" where={{ kind: "dm" }} onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.getByTestId("connector-consent").classList.contains("connector-consent")).toBe(true);
    const css = readFileSync(join(__dirname, "../..", "src", "styles.css"), "utf8");
    // Not inside a media query: the 40px buttons were at desktop widths.
    const rule = /(^|\n)\.connector-consent \.modal-actions button \{([^}]*)\}/.exec(css);
    expect(rule?.[2]).toMatch(/min-height: 44px/);
  });
});
