// QA-1 of PR 1418 (#1364 slice 6): 1414's save answers 409 `person_unknown` when a who names someone no longer in the
// workspace. The store keeps a saved `{people}` who as is, so every re-save fails until the owner picks another who;
// "Try again" can't fix that, so the web must say what to change.
// [automapal-orcie-frontend]
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Api } from "../../src/api";
import { ConnectorsSection } from "../../src/ConnectorsSection";
import { t } from "../../src/i18n";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = { name: "linear", transport: "http", host: "linear.example.com", envNames: [], headerNames: ["Authorization"], source: { kind: "user" } };
const tools = [{ name: "list_issues", label: "read", labelSource: "annotation" }, { name: "create_issue", label: "write", labelSource: "annotation" }];
const conn = { name: "linear", host: "linear.example.com", headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools, refreshedAt: "2026-12-22T10:00:00Z" };
const picked = [{ server: "linear", tools: ["create_issue"], who: { create_issue: { people: ["p_gone"] } } }];

describe("QA-1 1418: a who naming a removed person", () => {
  it("a 409 person_unknown on save says to choose another who, not Try again", async () => {
    const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), method = init?.method ?? "GET";
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "x" });
      if (u === "/api/vault") return json({ entries: [] });
      if (u.startsWith("/api/local/mcp")) return json({ servers: [server], connectors: [conn], picked });
      if (method === "PUT" && u === "/api/agents/a1/mcp-connectors") return json({ error: "a person in who is not in this workspace", code: "person_unknown" }, 409);
      return json({ error: "missing" }, 404);
    }) as unknown as typeof fetch });
    await api.session();
    render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
    await screen.findByTestId("connector-tools");
    const row = screen.getAllByTestId("connector-tool").find((li) => li.dataset["name"] === "list_issues")!;
    fireEvent.click(within(row).getByTestId("connector-tool-pick"));
    fireEvent.click(screen.getByTestId("connectors-save"));
    const err = await screen.findByTestId("connectors-error");
    expect(err.textContent).not.toBe(t("common.tryAgain"));
    expect(err.textContent).toMatch(/no longer|not in this workspace/i);
  });
});
