// #856 acceptance audit, web: Settings → Connectors while the agents' picks are still loading says neither "No agent uses it."
// nor offers Forget alone; once they load it shows "Used by" and "Remove from all agents". One test per acceptance criterion;
// a met criterion is a plain `it`, a gap would be `it.fails` with its reason. Test only. Strings are literal so a changed text
// fails here. Lives in test/settings because test-groups.test.ts forbids loose files at the test root.
// Author: [automapal-orcie-fe]
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Api } from "../../src/api";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const conn = (name: string) => ({ name, host: `${name}.example.com`, headers: {}, tools: [{ name: "a", description: "a" }], refreshedAt: "2026-12-22T10:00:00Z" });
const AGENTS = { agents: [{ id: "a1", name: "echo", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} }] };

/** The section with two connectors; echo picked "linear". GET /api/local/mcp?agentId=a1 (echo's picks) waits for `release()`. */
async function slowPicks() {
  let release!: () => void;
  const picks = new Promise<void>((r) => { release = r; });
  const api = new Api({ fetch: (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/agents") return json(AGENTS);
    if (u === "/api/local/mcp") return json({ servers: [], connectors: [conn("linear"), conn("gh")] });
    if (u === "/api/local/mcp?agentId=a1") { await picks; return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["a"] }] }); }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  await api.session();
  render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
  const rows = await screen.findAllByTestId("connectors-settings-row");
  const row = (name: string) => screen.getAllByTestId("connectors-settings-row").find((r) => r.getAttribute("data-name") === name)!;
  return { rows, row, release: async () => { await act(async () => { release(); await picks; }); } };
}

describe("#856 acceptance audit (web): connector rows before and after the agents' picks load", () => {
  it("criterion 1: while picks load, no row says 'No agent uses it.'; 'Used by' is replaced by a loading line", async () => {
    const { rows } = await slowPicks();
    expect(rows).toHaveLength(2);
    expect(screen.queryByText("No agent uses it.")).toBeNull();
    for (const r of rows) {
      const users = within(r).getByTestId("connectors-settings-users");
      expect(users.textContent).toBe("Loading…");
      expect(users).toHaveAttribute("role", "status");
    }
  });

  it("criterion 2: while picks load, Forget is not offered (nor Remove), so a row never shows Forget alone", async () => {
    const { rows } = await slowPicks();
    for (const r of rows) {
      expect(within(r).queryByTestId("connectors-settings-forget")).toBeNull();
      expect(within(r).queryByText("Forget plugin")).toBeNull();
      expect(within(r).queryByTestId("connectors-settings-remove")).toBeNull();
    }
  });

  it("criterion 3: once picks load, a used connector shows 'Used by: echo' and 'Remove from all agents'", async () => {
    const { row, release } = await slowPicks();
    await release();
    await waitFor(() => expect(within(row("linear")).getByTestId("connectors-settings-users").textContent).toBe("Used by: echo"));
    expect(within(row("linear")).getByTestId("connectors-settings-remove")).toHaveTextContent("Remove from all agents");
    expect(within(row("linear")).getByTestId("connectors-settings-forget")).toHaveTextContent("Forget plugin");
    // The unused one now, and only now, says so.
    expect(within(row("gh")).getByTestId("connectors-settings-users").textContent).toBe("No agent uses it.");
    expect(within(row("gh")).queryByTestId("connectors-settings-remove")).toBeNull();
  });
});
