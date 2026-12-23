// #856: Settings → Connectors says it is loading, and offers neither Remove nor Forget, until each agent's picks are read (en + zh-CN).
// [automapal-orcie-fe-4]
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { Api } from "../../src/api";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const conn = (name: string) => ({ name, host: `${name}.example.com`, headers: {}, tools: [{ name: "a", description: "a" }], refreshedAt: "2026-12-22T10:00:00Z" });
const agents = { agents: [{ id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} }] };
afterEach(() => { act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#856 connectors settings before the picks load (%s)", (locale) => {
  it("shows loading and no Remove or Forget until the picks are read, then the users and both buttons", async () => {
    act(() => setLocale(locale));
    let release!: () => void;
    const picks = new Promise<void>((r) => { release = r; });
    const api = new Api({ fetch: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
      if (u === "/api/agents") return json(agents);
      if (u === "/api/local/mcp") return json({ servers: [], connectors: [conn("linear"), conn("gh")] });
      if (u === "/api/local/mcp?agentId=a1") { await picks; return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["a"] }] }); }
      return json({ error: "missing" }, 404);
    }) as unknown as typeof fetch });
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);

    const rows = await screen.findAllByTestId("connectors-settings-row");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(within(row).getByTestId("connectors-settings-users").textContent).toBe(t("common.loading"));
      expect(within(row).queryByTestId("connectors-settings-remove")).toBeNull();
      expect(within(row).queryByTestId("connectors-settings-forget")).toBeNull();
    }
    expect(screen.queryByText(t("connectors.settings.unused"))).toBeNull();

    await act(async () => { release(); await picks; });
    const row = (name: string) => screen.getAllByTestId("connectors-settings-row").find((r) => r.getAttribute("data-name") === name)!;
    await waitFor(() => expect(within(row("linear")).getByTestId("connectors-settings-users").textContent).toBe(t("connectors.settings.usedBy", { names: "Ada" })));
    expect(within(row("linear")).getByTestId("connectors-settings-remove")).toBeTruthy();
    expect(within(row("linear")).getByTestId("connectors-settings-forget")).toBeTruthy();
    expect(within(row("gh")).getByTestId("connectors-settings-users").textContent).toBe(t("connectors.settings.unused"));
    expect(within(row("gh")).queryByTestId("connectors-settings-remove")).toBeNull();
    expect(within(row("gh")).getByTestId("connectors-settings-forget")).toBeTruthy();
  });
});
