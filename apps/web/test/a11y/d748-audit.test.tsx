// #748 acceptance audit, web: connector buttons that hide themselves move keyboard focus to the new control (and back on cancel),
// never to <body>; repeated button names carry their row's name. One test per acceptance criterion; a met criterion is a plain
// `it`, a gap would be `it.fails` with its reason. Test only. Strings are literal so a changed text fails here.
// Lives in test/a11y because test-groups.test.ts forbids loose files at the test root.
// Author: [automapal-orcie-fe]
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Api } from "../../src/api";
import { ConnectorsSection } from "../../src/ConnectorsSection";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const NAMES = ["linear", "gh", "notion"];
const server = (name: string) => ({ name, transport: "http", host: `${name}.example.com`, envNames: [], headerNames: ["Authorization"], source: { kind: "user" } });
const tool = (name: string) => ({ name, description: `${name} does things` });
const conn = (name: string) => ({ name, host: `${name}.example.com`, headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools: [tool(`${name}-t`)], refreshedAt: "2026-12-22T10:00:00Z" });
const VAULT = { entries: [{ id: "v_entry00001", service: "linear", account: "me@x", grantedTo: [], kind: "login" }] };
const AGENTS = { agents: [{ id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} }] };

function fakeApi(handler: (method: string, url: string, body?: string) => Response | undefined) {
  return new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json(VAULT);
    return handler(method, u, init?.body ? String(init.body) : undefined) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
}
/** A keyboard press: the button has focus, then activates. */
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const rowOf = (testid: string, name: string) => screen.getAllByTestId(testid).find((r) => r.getAttribute("data-name") === name)!;
const focusIs = async (el: () => HTMLElement) => waitFor(() => { expect(document.activeElement).not.toBe(document.body); expect(document.activeElement).toBe(el()); });

async function profile() {
  const api = fakeApi((m) => {
    if (m === "GET") return json({ servers: NAMES.map(server), connectors: NAMES.map(conn) });
    if (m === "POST") return json({ ...conn("linear"), dropped: [] });
    if (m === "PUT") return json({ connectors: [{ server: "linear", tools: ["linear-t"] }] });
    return undefined;
  });
  await api.session();
  render(<ConnectorsSection api={api} agentId="a1" name="Ada" />);
  await waitFor(() => expect(screen.getAllByTestId("connector")).toHaveLength(3));
}

async function settings() {
  const api = fakeApi((m, u) => {
    if (u === "/api/agents") return json(AGENTS);
    if (u === "/api/local/mcp") return json({ servers: [], connectors: NAMES.slice(0, 2).map(conn) });
    if (u === "/api/local/mcp?agentId=a1") return json({ servers: [], connectors: [], picked: NAMES.slice(0, 2).map((n) => ({ server: n, tools: [`${n}-t`] })) });
    return undefined;
  });
  await api.session();
  render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
  await waitFor(() => expect(screen.getAllByTestId("connectors-settings-remove")).toHaveLength(2));
}

describe("#748 acceptance audit (web): connector focus and repeated button names", () => {
  it("criterion 1: Profile → Connectors: Change secrets focuses the first secret select, Cancel returns to Change secrets, Save lands on the saved line", async () => {
    await profile();
    const row = () => rowOf("connector", "linear");
    press(within(row()).getByTestId("connector-remap"));
    await focusIs(() => within(row()).getAllByTestId("connector-entry")[0]);
    press(within(row()).getByTestId("connector-remap-cancel"));
    await focusIs(() => within(row()).getByRole("button", { name: "Change secrets" }));

    fireEvent.click(within(row()).getByTestId("connector-tool-pick"));
    press(screen.getByRole("button", { name: "Save plugins" }));
    await focusIs(() => screen.getByTestId("connectors-saved"));
    expect(screen.getByTestId("connectors-saved")).toHaveTextContent("Saved. Ada gets these tools at its next turn, with no restart.");
    expect(screen.queryByTestId("connectors-save")).toBeNull(); // the Save button is gone, focus did not go with it
  });

  it("criterion 2: Settings → Connectors: Remove from all agents focuses the confirm's Cancel, and Cancel returns to Remove", async () => {
    await settings();
    const row = () => rowOf("connectors-settings-row", "linear");
    press(within(row()).getByRole("button", { name: "Remove from all agents" }));
    await focusIs(() => within(row()).getByTestId("connectors-settings-confirm-no"));
    expect(within(row()).queryByTestId("connectors-settings-remove")).toBeNull(); // hidden while confirming
    press(within(row()).getByTestId("connectors-settings-confirm-no"));
    await focusIs(() => within(row()).getByRole("button", { name: "Remove from all agents" }));
  });

  it("criterion 3: repeated buttons (Refresh tools ×3, Change secrets ×3, Remove from all agents ×2) each carry their row name", async () => {
    await profile();
    const refresh = screen.getAllByRole("button", { name: "Refresh tools" });
    const remap = screen.getAllByRole("button", { name: "Change secrets" });
    expect(refresh).toHaveLength(3);
    expect(remap).toHaveLength(3);
    refresh.forEach((b, i) => expect(b).toHaveAccessibleDescription(NAMES[i]));
    remap.forEach((b, i) => expect(b).toHaveAccessibleDescription(NAMES[i]));
    cleanup();

    await settings();
    const remove = screen.getAllByRole("button", { name: "Remove from all agents" });
    expect(remove).toHaveLength(2);
    remove.forEach((b, i) => expect(b).toHaveAccessibleDescription(NAMES[i]));
  });
});
