// #1364 QA-1 of PR 1418, the remove path [automapal-orcie-fe-2]: "Remove from all agents" re-saves each agent's other ticks.
// If one of them names someone no longer in the workspace, 1414 answers 409 person_unknown for that agent on every retry.
// So the note names that agent and says what to change, separately from failures a plain retry may fix.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Api } from "../../src/api";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const tools = [{ name: "list_issues", label: "read", labelSource: "annotation" }];
const conn = (name: string) => ({ name, host: `${name}.example.com`, headers: {}, tools, refreshedAt: "2026-12-22T10:00:00Z" });
const agents = { agents: ["Ada", "Bo", "Cy"].map((name, i) => ({ id: `a${i + 1}`, name, kind: "container", providerId: "claude", dmId: `dm-a${i + 1}`, profile: {}, org: {} })) };
const picked = [{ server: "gh", tools: ["list_issues"] }, { server: "linear", tools: ["list_issues"], who: { list_issues: { people: ["p_gone"] } } }];

describe("#1364 remove from all agents with a who naming a removed person", () => {
  it("names the blocked agent with what to change, apart from plain failures", async () => {
    const puts: string[] = [];
    const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), method = init?.method ?? "GET";
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "x" });
      if (u === "/api/agents") return json(agents);
      if (u === "/api/local/mcp") return json({ servers: [], connectors: [conn("gh"), conn("linear")] });
      if (u.startsWith("/api/local/mcp?agentId=")) return json({ servers: [], connectors: [], picked });
      if (method === "PUT") {
        puts.push(String(init?.body));
        if (u.includes("/a1/")) return json({ error: "a person in who is not in this workspace", code: "person_unknown" }, 409);
        if (u.includes("/a2/")) return json({ error: "boom" }, 500);
        return json({ connectors: [picked[1]] });
      }
      return json({ error: "missing" }, 404);
    }) as unknown as typeof fetch });
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    const row = (await screen.findAllByTestId("connectors-settings-row")).find((r) => r.getAttribute("data-name") === "gh")!;
    await waitFor(() => expect(within(row).getByTestId("connectors-settings-users").textContent).toContain("Ada, Bo, Cy"));
    fireEvent.click(within(row).getByTestId("connectors-settings-remove"));
    fireEvent.click(within(row).getByTestId("connectors-settings-confirm-yes"));
    const note = (await screen.findByTestId("connectors-settings-note")).textContent!;
    expect(note).toBe("gh couldn't be removed from: Bo. Try again. gh couldn't be removed from: Ada. Another tool there names someone no longer in this workspace; choose another who on that agent's Connectors, then remove again.");
    // The kept tick's who goes back as saved: the web doesn't drop it on the owner's behalf.
    expect(JSON.parse(puts[0]!)).toEqual({ connectors: [{ server: "linear", tools: [{ name: "list_issues", who: { people: ["p_gone"] } }] }] });
  });
});
