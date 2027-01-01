// #1605 acceptance audit (Q50) [automapal-orcie-be-3]: approval per write tick and the MCP approval card (agent-skills-mcp.md
// §10.2 slice 6), as built by PR #1614 on the server half of #1604. One test per "Done when" box, against main as it is. A plain
// `it` is a box main meets; a gap would be an `it.fails` with the reason on the line above it. There are none: all three boxes hold.
// Box 1 drives Settings → Connectors through a fake server and checks the server's own rule for a tick with no approval;
// box 2 builds the ask's facts the way the server does (server.ts mcpApprove) and shows them in Needs you; box 3 reads the
// tests the fix added.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, normalizeRequests } from "../../src/api";
import { ConnectorsSection } from "../../src/ConnectorsSection";
import { setLocale } from "../../src/i18n";
import { NeedsPage } from "../../src/NeedsPage";
import { needsApproval } from "../../../../packages/server/src/domain/mcp-permissions";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const web = (p: string) => readFileSync(resolve(import.meta.dirname, "../..", p), "utf8");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const TOOLS = [
  { name: "list_issues", label: "read", labelSource: "annotation" },
  { name: "create_issue", label: "write", labelSource: "annotation" },
  { name: "close_issue", label: "write", labelSource: "owner" },
];
function connectors() {
  const puts: unknown[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "x" });
    if (u === "/api/vault") return json({ entries: [] });
    if (u.startsWith("/api/local/mcp")) return json({
      servers: [{ name: "linear", transport: "http", host: "linear.example.com", envNames: [], headerNames: [], source: { kind: "user" } }],
      connectors: [{ name: "linear", host: "linear.example.com", headers: {}, tools: TOOLS, refreshedAt: "2026-12-30T10:00:00Z" }], picked: [] });
    if (method === "PUT" && u === "/api/agents/a1/mcp-connectors") {
      const b = JSON.parse(String(init!.body)) as { connectors: { server: string; tools: (string | { name: string; approval?: string })[] }[] };
      puts.push(b);
      return json({ connectors: b.connectors.map((c) => ({ server: c.server, tools: c.tools.map((t) => (typeof t === "string" ? t : t.name)),
        approval: Object.fromEntries(c.tools.flatMap((t) => (typeof t === "string" || !t.approval ? [] : [[t.name, t.approval]]))) })) });
    }
    return json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, puts };
}
const tool = (name: string) => screen.getAllByTestId("connector-tool").find((li) => li.dataset["name"] === name)!;
const tick = (name: string) => fireEvent.click(within(tool(name)).getByTestId("connector-tool-pick"));
const choice = (name: string) => within(tool(name)).queryByTestId<HTMLSelectElement>("connector-tool-approval");

describe("#1605 audit: approval per write tick and the MCP approval card", () => {
  it("1. each ticked write tool has always/never, at always; a read tick has none; a tick left at the default asks before each call", async () => {
    const { api, puts } = connectors();
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    await screen.findByTestId("connector-tools");
    for (const t of ["list_issues", "create_issue", "close_issue"]) tick(t);
    expect(choice("list_issues")).toBeNull();
    for (const t of ["create_issue", "close_issue"]) {
      expect(choice(t)!.value).toBe("always");
      expect([...choice(t)!.options].map((o) => [o.value, o.textContent])).toEqual([
        ["always", "Ask an owner in Needs you each time"], ["never", "Don't ask (it still asks after the agent reads untrusted content)"]]);
    }
    fireEvent.change(choice("close_issue")!, { target: { value: "never" } });
    await act(async () => { fireEvent.click(screen.getByTestId("connectors-save")); });
    await screen.findByTestId("connectors-saved");
    // The default tick goes as a plain name; the server reads no approval as always (and never as never, a read tool never asks).
    expect(puts).toEqual([{ connectors: [{ server: "linear", tools: [{ name: "close_issue", approval: "never" }, "create_issue", "list_issues"] }] }]);
    expect([needsApproval("write", undefined, false), needsApproval("write", "never", false), needsApproval("read", undefined, false), needsApproval("read", "always", false)])
      .toEqual([true, false, false, false]);
    expect(choice("close_issue")!.value).toBe("never");
    // The endpoint form's "approval come later" note is gone.
    expect(web("src/McpEndpointForm.tsx")).not.toMatch(/approval come later/i);
  });

  it("2. Needs you shows an MCP approval card with the server, the tool, the label and the arguments, cut as the server sent them", async () => {
    // As server.ts mcpApprove builds RequestView.mcp: JSON.stringify of the arguments, cut at 4096 with argsTruncated.
    const full = JSON.stringify({ team: "ENG", title: "Fix login", body: "y".repeat(5000) });
    const mcp = { server: "linear", tool: "create_issue", label: "write", args: full.slice(0, 4096), argsTruncated: true, argsHash: "b".repeat(64) };
    const r = { id: 7, agentId: "cy", conversationId: "dm-cy", kind: "approval", state: "open", urgency: "normal", title: "Run linear.create_issue [bbbbbbbb]?",
      body: "Cy wants to call the write tool create_issue on the connector linear.", action: `mcp linear.create_issue ${"b".repeat(64)}`, createdAt: "2026-12-30T10:00:00Z", mcp };
    const requests = vi.fn(async () => ({ requests: normalizeRequests([r]), openCount: 1 }));
    render(<NeedsPage api={{ promises: async () => [], requests } as unknown as Api} agents={[{ id: "cy", name: "Cy" }]} changes={0}
      onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} />);
    const card = await screen.findByTestId("request-mcp");
    const text = (id: string) => within(card).getByTestId(id).textContent;
    expect([text("request-mcp-server"), text("request-mcp-tool"), text("request-mcp-label")]).toEqual(["linear", "create_issue", "write"]);
    expect(text("request-mcp-args")).toBe(full.slice(0, 4096));
    expect(text("request-mcp-truncated")).toBe("Cut at 4 KB; the call is bound to the full arguments.");
    expect(screen.getAllByTestId("request-option").map((o) => o.textContent)).toEqual(["Approve", "Deny"]);
    // The web reads an uncut body the same way: the same 4096 cut, marked truncated, so the card never shows more than was sent.
    expect(normalizeRequests([{ ...r, mcp: { ...mcp, args: full, argsTruncated: undefined } }])[0]!.mcp).toEqual(mcp);
    expect(readFileSync(resolve(import.meta.dirname, "../../../../packages/server/src/adapters/http/server.ts"), "utf8"))
      .toContain("const cut = json.length > 4096;");
  });

  it("3. tests for both: the fix added one for the ticks and one for the card, each on what main lacked", () => {
    const ticks = web("test/connectors/fe-1605-approval-per-tick.test.tsx"), card = web("test/i18n/fe-1605-mcp-approval-card.test.tsx");
    expect(ticks).toMatch(/getByTestId<HTMLSelectElement>\("connector-tool-approval"\)/);
    expect(ticks).toMatch(/approval: "never"/);
    for (const id of ["request-mcp-server", "request-mcp-tool", "request-mcp-label", "request-mcp-args", "request-mcp-truncated"]) expect(card).toContain(`"${id}"`);
  });
});
