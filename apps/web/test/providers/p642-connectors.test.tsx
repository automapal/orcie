// #642 slice 2 (web): the agent's connectors (MCP servers through the Orcie bridge) and Settings → Connectors.
// [automapal-orcie-fe-4]
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api, ApiError, localMcpOf } from "../../src/api";
import { ConnectorsSection, connectorsLoadFor, picksOf } from "../../src/ConnectorsSection";
import { ConnectorsSettingsSection } from "../../src/ConnectorsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const server = (name: string, extra: object = {}) => ({ name, transport: "http", host: `${name}.example.com`, envNames: [], headerNames: ["Authorization"], source: { kind: "user" }, ...extra });
const tool = (name: string, extra: object = {}) => ({ name, description: `${name} does things`, ...extra });
const conn = (name: string, tools: object[], extra: object = {}) => ({ name, host: `${name}.example.com`, headers: { Authorization: { entry: "v_entry00001", bearer: true } }, tools, refreshedAt: "2026-12-22T10:00:00Z", ...extra });
const vault = { entries: [{ id: "v_entry00001", service: "linear", account: "me@x", grantedTo: [], kind: "login" }, { id: "v_entry00002", service: "github", account: "bot", grantedTo: [], kind: "login" }] };

type Call = { method: string; url: string; body?: string };
function fakeApi(handler: (method: string, url: string, body?: string) => Response | undefined) {
  const calls: Call[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? "GET";
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    if (u === "/api/vault") return json(vault);
    calls.push({ method, url: u, ...(init?.body ? { body: String(init.body) } : {}) });
    return handler(method, u, init?.body ? String(init.body) : undefined) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, calls };
}
afterEach(() => { act(() => setLocale("en")); });

async function mount(api: Api, extra: object = {}) {
  await api.session();
  const r = render(<ConnectorsSection api={api} agentId="a1" name="Ada" {...extra} />);
  return r;
}

describe("#642 connectors: api", () => {
  it("GET builds the query and drops malformed servers, connectors and annotations", async () => {
    const { api, calls } = fakeApi(() => json({ servers: [server("linear"), { name: "x", transport: "ftp" }], connectors: [conn("linear", [tool("a", { annotations: { readOnlyHint: true, title: "no" } })]), { name: 3 }], picked: [{ server: "linear", tools: ["a", "a"] }, { server: "linear", tools: [] }] }));
    await api.session();
    const v = await api.localMcp("a1");
    expect(calls[0]).toEqual({ method: "GET", url: "/api/local/mcp?agentId=a1" });
    expect(v.servers.map((s) => s.name)).toEqual(["linear"]);
    expect(v.connectors[0]!.tools[0]!.annotations).toEqual({ readOnlyHint: true });
    expect(v.picked).toEqual([{ server: "linear", tools: ["a"] }]);
    expect(() => localMcpOf({ servers: [] })).toThrow();
  });

  it("refresh posts the secrets (or nothing) and reads header_unmapped; a bad name never leaves", async () => {
    const { api, calls } = fakeApi((m, u) => u.endsWith("/gh/refresh") ? json({ error: "x", code: "header_unmapped", headers: ["X-Key", 4] }, 409) : m === "POST" ? json({ ...conn("linear", []), dropped: ["old"] }) : undefined);
    await api.session();
    const ok = await api.refreshMcpConnector("linear", { Authorization: { entry: "v_entry00001", bearer: true } });
    expect(calls[0]).toMatchObject({ method: "POST", url: "/api/mcp-connectors/linear/refresh", body: JSON.stringify({ secrets: { Authorization: { entry: "v_entry00001", bearer: true } } }) });
    expect(ok.dropped).toEqual(["old"]);
    const err = await api.refreshMcpConnector("gh").catch((e: unknown) => e);
    expect(calls[1]!.body).toBe("{}");
    expect((err as ApiError).extra?.headers).toEqual(["X-Key"]);
    await expect(api.refreshMcpConnector("../x")).rejects.toMatchObject({ code: "bad_name" });
    expect(calls).toHaveLength(2);
  });

  it("PUT sends the picks; picksOf leaves out servers with nothing ticked", async () => {
    const { api, calls } = fakeApi((m) => m === "PUT" ? json({ connectors: [{ server: "linear", tools: ["a"] }] }) : undefined);
    await api.session();
    expect(await api.setAgentMcp("a1", [{ server: "linear", tools: ["a"] }])).toEqual([{ server: "linear", tools: ["a"] }]);
    expect(calls[0]).toMatchObject({ method: "PUT", url: "/api/agents/a1/mcp-connectors", body: JSON.stringify({ connectors: [{ server: "linear", tools: ["a"] }] }) });
    expect(picksOf(new Map([["b", new Set(["z", "y"])], ["a", new Set<string>()]]))).toEqual([{ server: "b", tools: ["y", "z"] }]);
    expect(connectorsLoadFor({ kind: "container", providerId: "claude" })).toBe(true);
    expect(connectorsLoadFor({ kind: "container", providerId: "openrouter" })).toBe(false);
    expect(connectorsLoadFor({ kind: "container", providerId: "openai" })).toBe(true);
    expect(connectorsLoadFor({ kind: "container", providerId: "gemini" })).toBe(true);
    expect(connectorsLoadFor({ kind: "host", providerId: "host" })).toBe(true);
    expect(connectorsLoadFor({ kind: "container", providerId: "local" })).toBe(false);
  });
});

describe("#642 connectors: agent section", () => {
  it("renders nothing on a 404", async () => {
    const { api } = fakeApi(() => undefined);
    const { container } = await mount(api);
    await waitFor(() => expect(container.innerHTML).toBe(""));
  });

  it("connect needs every header mapped, lists tools all unticked, ticks per tool and saves", async () => {
    const { api, calls } = fakeApi((m) => {
      if (m === "GET") return json({ servers: [server("linear", { headerNames: ["Authorization", "X-Team"], envNames: ["LINEAR_ORG"] })], connectors: [] });
      if (m === "POST") return json({ ...conn("linear", [tool("create_issue", { annotations: { destructiveHint: true } }), tool("search", { annotations: { readOnlyHint: true } })]), dropped: [] });
      if (m === "PUT") return json({ connectors: [{ server: "linear", tools: ["search"] }] });
      return undefined;
    });
    await mount(api);
    const row = await screen.findByTestId("connector");
    expect(within(row).getByTestId("connector-meta").textContent).toContain("linear.example.com");
    expect(within(row).getByTestId("connector-env").textContent).toContain("LINEAR_ORG");
    expect(screen.getByTestId("connectors-claudeai")).toBeTruthy();
    const connect = within(row).getByTestId("connector-connect") as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    const [first, second] = within(row).getAllByTestId("connector-entry") as HTMLSelectElement[];
    fireEvent.change(first!, { target: { value: "v_entry00001" } });
    fireEvent.click(within(row).getAllByTestId("connector-bearer")[0]!);
    expect(connect.disabled).toBe(true);
    expect(within(row).getByTestId("connector-unmapped")).toBeTruthy();
    fireEvent.change(second!, { target: { value: "v_entry00002" } });
    expect(connect.disabled).toBe(false);
    fireEvent.click(connect);
    const picks = await within(row).findAllByTestId("connector-tool-pick") as HTMLInputElement[];
    expect(JSON.parse(calls.find((c) => c.method === "POST")!.body!)).toEqual({ secrets: { Authorization: { entry: "v_entry00001", bearer: true }, "X-Team": { entry: "v_entry00002" } } });
    expect(picks.map((p) => p.checked)).toEqual([false, false]);
    expect(screen.queryByTestId("connectors-save")).toBeNull();
    expect(within(row).getAllByTestId("connector-tool-hints").map((h) => h.textContent?.trim())).toEqual(["can change or delete things", "read only"]);
    expect(within(row).getByTestId("connector-secrets").textContent).toContain("linear (me@x)");
    fireEvent.click(picks[1]!);
    fireEvent.click(screen.getByTestId("connectors-save"));
    await screen.findByTestId("connectors-saved");
    expect(JSON.parse(calls.find((c) => c.method === "PUT")!.body!)).toEqual({ connectors: [{ server: "linear", tools: ["search"] }] });
  });

  it("shows saved picks ticked, refreshes without secrets, and unticks dropped tools", async () => {
    const { api, calls } = fakeApi((m) => {
      if (m === "GET") return json({ servers: [server("linear")], connectors: [conn("linear", [tool("a"), tool("b")])], picked: [{ server: "linear", tools: ["a", "b"] }] });
      if (m === "POST") return json({ ...conn("linear", [tool("a")]), dropped: ["b"] });
      return undefined;
    });
    await mount(api);
    const picks = await screen.findAllByTestId("connector-tool-pick") as HTMLInputElement[];
    expect(picks.map((p) => p.checked)).toEqual([true, true]);
    fireEvent.click(screen.getByTestId("connector-refresh"));
    await screen.findByTestId("connector-dropped");
    expect(calls.find((c) => c.method === "POST")!.body).toBe("{}");
    expect((screen.getAllByTestId("connector-tool-pick") as HTMLInputElement[]).map((p) => p.checked)).toEqual([true]);
    expect(screen.getByTestId("connectors-save")).toBeTruthy();
  });

  it("a refused server can't be connected; a header_unmapped answer opens the mapping", async () => {
    const { api } = fakeApi((m) => {
      if (m === "GET") return json({ servers: [server("bad", { refused: "it runs a command", transport: "stdio", headerNames: [] }), server("linear")], connectors: [conn("linear", [tool("a")])] });
      if (m === "POST") return json({ error: "x", code: "header_unmapped", headers: ["X-New"] }, 409);
      return undefined;
    });
    await mount(api);
    const rows = await screen.findAllByTestId("connector");
    expect(within(rows[0]!).getByTestId("connector-refused").textContent).toContain("it runs a command");
    expect(within(rows[0]!).queryByTestId("connector-connect")).toBeNull();
    fireEvent.click(within(rows[1]!).getByTestId("connector-refresh"));
    expect((await within(rows[1]!).findByTestId("connector-error")).textContent).toContain("X-New");
    expect(within(rows[1]!).getByTestId("connector-map")).toBeTruthy();
  });

  it("without two-step it says so and offers set-up; a 401 signs out", async () => {
    const setUp = vi.fn();
    const { api } = fakeApi(() => json({ error: "x", code: "2fa_setup_required" }, 403));
    await mount(api, { onSetUpTwoFactor: setUp });
    fireEvent.click(await screen.findByTestId("connectors-setup-2fa"));
    expect(setUp).toHaveBeenCalled();
    const out = vi.fn();
    const b = fakeApi(() => json({ error: "x", code: "session_expired" }, 401));
    await b.api.session();
    render(<ConnectorsSection api={b.api} agentId="a1" name="Ada" onSignedOut={out} />);
    await waitFor(() => expect(out).toHaveBeenCalled());
  });
});

// #642 slice 3 (web): local (stdio) connectors, probed in the agent's connector sidecar, env names mapped to vault entries.
const local = (name: string, extra: object = {}) => ({ name, transport: "stdio", envNames: ["API_KEY", "REGION"], headerNames: [], source: { kind: "user" }, command: "npx", args: ["-y", "@acme/mcp", "--label", "my notes"], ...extra });
const localConn = (name: string, tools: object[], extra: object = {}) => ({ name, host: "", transport: "stdio", command: "npx", args: ["-y", "@acme/mcp", "--label", "my notes"], headers: {}, env: { API_KEY: { entry: "v_entry00001" }, REGION: { entry: "v_entry00002" } }, tools, refreshedAt: "2026-12-22T10:00:00Z", ...extra });

describe("#642 slice 3: local (stdio) connectors", () => {
  it("api keeps the pin, env mapping and changed flag; refresh names the agent and reads env_unmapped", async () => {
    const { api, calls } = fakeApi((m, u) => {
      if (m === "GET") return json({ servers: [local("acme", { command: 5 })], connectors: [localConn("acme", [], { changed: true, env: { API_KEY: { entry: "v_entry00001" }, BAD: { value: "s3cret" } } })] });
      if (u.endsWith("/gone/refresh")) return json({ error: "x", code: "env_unmapped", env: ["REGION", 7] }, 409);
      return json({ ...localConn("acme", [tool("a")]), dropped: [] });
    });
    await api.session();
    const v = await api.localMcp("a1");
    expect(v.servers[0]!.command).toBeUndefined();
    expect(v.connectors[0]).toMatchObject({ transport: "stdio", command: "npx", args: ["-y", "@acme/mcp", "--label", "my notes"], env: { API_KEY: { entry: "v_entry00001" } }, changed: true });
    expect(JSON.stringify(v.connectors[0])).not.toContain("s3cret");
    const ok = await api.refreshMcpConnector("acme", { API_KEY: { entry: "v_entry00001" } }, "a1");
    expect(JSON.parse(calls[1]!.body!)).toEqual({ secrets: { API_KEY: { entry: "v_entry00001" } }, agentId: "a1" });
    expect(ok.transport).toBe("stdio");
    const err = await api.refreshMcpConnector("gone", undefined, "a1").catch((e: unknown) => e);
    expect(calls[2]!.body).toBe(JSON.stringify({ agentId: "a1" }));
    expect((err as ApiError).extra?.env).toEqual(["REGION"]);
  });

  it("shows the command, maps every env name (no bearer), and connects through the agent's sidecar", async () => {
    const { api, calls } = fakeApi((m) => {
      if (m === "GET") return json({ servers: [local("acme")], connectors: [] });
      if (m === "POST") return json({ ...localConn("acme", [tool("note")]), dropped: [] });
      return undefined;
    });
    await mount(api);
    const row = await screen.findByTestId("connector");
    expect(within(row).getByTestId("connector-meta").textContent).toContain("Local command");
    expect(within(row).getByTestId("connector-command").textContent).toBe('Command: npx -y @acme/mcp --label "my notes"');
    expect(within(row).getByTestId("connector-local").textContent).toContain("Ada");
    expect(within(row).queryByTestId("connector-bearer")).toBeNull();
    expect(within(row).getAllByTestId("connector-header").map((h) => h.textContent)).toEqual([expect.stringContaining("Setting API_KEY"), expect.stringContaining("Setting REGION")]);
    const connect = within(row).getByTestId("connector-connect") as HTMLButtonElement;
    const [k, r] = within(row).getAllByTestId("connector-entry") as HTMLSelectElement[];
    fireEvent.change(k!, { target: { value: "v_entry00001" } });
    expect(connect.disabled).toBe(true);
    expect(within(row).getByTestId("connector-unmapped").textContent).toContain("every setting");
    fireEvent.change(r!, { target: { value: "v_entry00002" } });
    fireEvent.click(connect);
    await within(row).findByTestId("connector-tool-pick");
    expect(JSON.parse(calls.find((c) => c.method === "POST")!.body!)).toEqual({ secrets: { API_KEY: { entry: "v_entry00001" }, REGION: { entry: "v_entry00002" } }, agentId: "a1" });
    expect(within(row).getByTestId("connector-secrets").textContent).toBe("Secrets: API_KEY → linear (me@x), REGION → github (bot)");
    expect(within(row).queryByTestId("connector-local")).toBeNull();
  });

  it("a changed config keeps the approved command until Refresh; env_unmapped opens the mapping; a failed start says so", async () => {
    let answer: Response = json({ error: "x", code: "env_unmapped", env: ["TOKEN"] }, 409);
    const { api, calls } = fakeApi((m) => {
      if (m === "GET") return json({ servers: [local("acme", { args: ["-y", "@acme/mcp@2"], envNames: ["API_KEY", "REGION", "TOKEN"] })], connectors: [localConn("acme", [tool("note")], { changed: true })] });
      if (m === "POST") return answer;
      return undefined;
    });
    await mount(api);
    const row = await screen.findByTestId("connector");
    expect(within(row).getByTestId("connector-command").textContent).toContain('--label "my notes"');
    expect(within(row).getByTestId("connector-changed").textContent).toBe("Your Claude Code setup changed this server. Ada keeps using the approved command above until you Refresh tools. New command: npx -y @acme/mcp@2");
    fireEvent.click(within(row).getByTestId("connector-refresh"));
    expect((await within(row).findByTestId("connector-error")).textContent).toContain("TOKEN");
    expect(calls.find((c) => c.method === "POST")!.body).toBe(JSON.stringify({ agentId: "a1" }));
    expect(within(row).getAllByTestId("connector-header").map((h) => h.dataset["header"])).toEqual(["API_KEY", "REGION", "TOKEN"]);
    fireEvent.click(within(row).getByTestId("connector-remap-cancel"));
    answer = json({ error: "x", code: "connector_failed" }, 502);
    fireEvent.click(within(row).getByTestId("connector-refresh"));
    await waitFor(() => expect(within(row).getByTestId("connector-error").textContent).toContain("plugin container"));
  });

  it("change secrets starts from the env mapping; a pin whose server is gone says so", async () => {
    const { api } = fakeApi((m) => m === "GET" ? json({ servers: [], connectors: [localConn("acme", [tool("note")], { changed: true })] }) : undefined);
    await mount(api);
    const row = await screen.findByTestId("connector");
    expect(within(row).getByTestId("connector-changed").textContent).toContain("no longer in your Claude Code setup");
    fireEvent.click(within(row).getByTestId("connector-remap"));
    expect((within(row).getAllByTestId("connector-entry") as HTMLSelectElement[]).map((s) => s.value)).toEqual(["v_entry00001", "v_entry00002"]);
  });

  it("zh-CN labels a local connector", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi((m) => m === "GET" ? json({ servers: [local("acme")], connectors: [] }) : undefined);
    await mount(api);
    const row = await screen.findByTestId("connector");
    expect(within(row).getByTestId("connector-meta").textContent).toContain("本地命令");
    expect(within(row).getByTestId("connector-command").textContent).toContain("命令：");
    expect(within(row).getAllByTestId("connector-header")[0]!.textContent).toContain("设置 API_KEY");
  });
});

describe("#642 connectors: Settings page", () => {
  const agents = { agents: [
    { id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} },
    { id: "a2", name: "Bo", kind: "container", providerId: "claude", dmId: "dm-a2", profile: {}, org: {} },
    { id: "a3", name: "Cy", kind: "container", providerId: "openrouter", dmId: "dm-a3", profile: {}, org: {} },
  ] };
  it("lists who uses each connector and removes one from all of them, keeping their other picks", async () => {
    const { api, calls } = fakeApi((m, u, body) => {
      if (u === "/api/agents") return json(agents);
      if (u === "/api/local/mcp") return json({ servers: [], connectors: [conn("linear", [tool("a")]), conn("gh", [tool("pr")])] });
      if (u === "/api/local/mcp?agentId=a1") return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["a"] }, { server: "gh", tools: ["pr"] }] });
      if (u === "/api/local/mcp?agentId=a2") return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["a"] }] });
      if (m === "PUT") return json(JSON.parse(body!));
      return undefined;
    });
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    const rows = await screen.findAllByTestId("connectors-settings-row");
    await waitFor(() => expect(within(rows[0]!).getByTestId("connectors-settings-users").textContent).toContain("Ada, Bo"));
    expect(within(rows[1]!).getByTestId("connectors-settings-users").textContent).toContain("Ada");
    expect(calls.some((c) => c.url.includes("a3"))).toBe(false);
    fireEvent.click(within(rows[0]!).getByTestId("connectors-settings-remove"));
    expect(within(rows[0]!).getByTestId("connectors-settings-confirm").textContent).toContain("Ada, Bo");
    fireEvent.click(within(rows[0]!).getByTestId("connectors-settings-confirm-yes"));
    expect((await screen.findByTestId("connectors-settings-note")).textContent).toContain("linear");
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => [c.url, JSON.parse(c.body!)])).toEqual([
      ["/api/agents/a1/mcp-connectors", { connectors: [{ server: "gh", tools: ["pr"] }] }],
      ["/api/agents/a2/mcp-connectors", { connectors: [] }],
    ]);
    expect(within(rows[0]!).getByTestId("connectors-settings-users").textContent).toContain("No agent");
  });

  // [automapal-orcie-fe-2] #642 "Forget connector": DELETE /api/local/mcp/:server (be-3, PR #725), stubbed here.
  const forgetting = (onDelete: (server: string) => Response) => {
    let gone = false;
    return fakeApi((m, u) => {
      if (u === "/api/agents") return json(agents);
      if (m === "DELETE" && u.startsWith("/api/local/mcp/")) { const r = onDelete(decodeURIComponent(u.slice("/api/local/mcp/".length))); gone = r.status === 204; return r; }
      if (u === "/api/local/mcp") return json({ servers: [], connectors: gone ? [conn("gh", [tool("pr")])] : [conn("linear", [tool("a")]), conn("gh", [tool("pr")])] });
      if (u === "/api/local/mcp?agentId=a1") return json({ servers: [], connectors: [], picked: gone ? [] : [{ server: "linear", tools: ["a"] }] });
      if (u === "/api/local/mcp?agentId=a2") return json({ servers: [], connectors: [], picked: [] });
      return undefined;
    });
  };
  const rowOf = async (name: string) => (await screen.findAllByTestId("connectors-settings-row")).find((r) => r.getAttribute("data-name") === name)!;

  it("forget asks first, then sends DELETE and reloads the list", async () => {
    const { api, calls } = forgetting(() => new Response(null, { status: 204 }));
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    const row = await rowOf("linear");
    await waitFor(() => expect(within(row).getByTestId("connectors-settings-users").textContent).toContain("Ada"));
    fireEvent.click(within(row).getByTestId("connectors-settings-forget"));
    expect(within(row).getByTestId("connectors-settings-forget-confirm").textContent).toContain("Ada");
    expect(within(row).queryByTestId("connectors-settings-remove")).toBeNull();
    // Cancel sends nothing.
    fireEvent.click(within(row).getByTestId("connectors-settings-forget-no"));
    expect(within(row).queryByTestId("connectors-settings-forget-confirm")).toBeNull();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(within(row).getByTestId("connectors-settings-forget"));
    fireEvent.click(within(row).getByTestId("connectors-settings-forget-yes"));
    expect((await screen.findByTestId("connectors-settings-note")).textContent).toBe("linear is forgotten.");
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["/api/local/mcp/linear"]);
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
    const rows = screen.getAllByTestId("connectors-settings-row");
    expect(rows.map((r) => r.getAttribute("data-name"))).toEqual(["gh"]);
    expect(within(rows[0]!).getByTestId("connectors-settings-forget")).toBeTruthy();
  });

  it("a 404 (already gone, stale list) reloads and says so, Forget stays on the other rows; another failure says so and keeps the connector", async () => {
    let gets = 0;
    const { api, calls } = forgetting(() => json({ error: "missing" }, 404));
    const call = api.localMcp.bind(api);
    api.localMcp = (id?: string) => { if (id === undefined) gets++; return call(id); };
    await api.session();
    const r = render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(within(await rowOf("gh")).getByTestId("connectors-settings-forget"));
    fireEvent.click(screen.getByTestId("connectors-settings-forget-yes"));
    expect((await screen.findByTestId("connectors-settings-note")).textContent).toBe("gh was already forgotten. The list is up to date now.");
    expect(gets).toBe(2);
    expect(screen.queryByTestId("connectors-settings-unserved")).toBeNull();
    expect(screen.getAllByTestId("connectors-settings-row")).toHaveLength(2);
    expect(screen.getAllByTestId("connectors-settings-forget")).toHaveLength(2);
    expect(calls.filter((c) => c.method === "DELETE")).toHaveLength(1);
    r.unmount();

    const failing = forgetting(() => json({ error: "boom" }, 500));
    await failing.api.session();
    render(<ConnectorsSettingsSection api={failing.api} onSignedOut={() => undefined} />);
    fireEvent.click(within(await rowOf("linear")).getByTestId("connectors-settings-forget"));
    fireEvent.click(screen.getByTestId("connectors-settings-forget-yes"));
    expect((await screen.findByTestId("connectors-settings-note")).textContent).toBe("linear couldn't be forgotten. Try again.");
    expect(screen.getAllByTestId("connectors-settings-row")).toHaveLength(2);
    expect(screen.getAllByTestId("connectors-settings-forget")).toHaveLength(2);
  });

  it("forget signs out on a 401, and a bad name never leaves", async () => {
    const { api, calls } = forgetting(() => json({ error: "signed out", code: "session_expired" }, 401));
    await api.session();
    const out = vi.fn();
    render(<ConnectorsSettingsSection api={api} onSignedOut={out} />);
    fireEvent.click(within(await rowOf("gh")).getByTestId("connectors-settings-forget"));
    fireEvent.click(screen.getByTestId("connectors-settings-forget-yes"));
    await waitFor(() => expect(out).toHaveBeenCalled());
    const before = calls.length;
    await expect(api.forgetMcpConnector("../x")).rejects.toMatchObject({ code: "bad_name" });
    expect(calls).toHaveLength(before);
  });

  it("shows a local connector as Local, not an empty host", async () => {
    const { api } = fakeApi((m, u) => u === "/api/agents" ? json(agents) : u.startsWith("/api/local/mcp") ? json({ servers: [], connectors: [localConn("acme", [tool("note")])], picked: [] }) : undefined);
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    const row = await screen.findByTestId("connectors-settings-row");
    expect(row.textContent).toContain("· Local ·");
  });

  it("zh-CN joins names with 、 (common.listSep)", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi((_m, u) => {
      if (u === "/api/agents") return json(agents);
      if (u === "/api/local/mcp") return json({ servers: [], connectors: [conn("linear", [tool("a")])] });
      if (u.startsWith("/api/local/mcp?agentId=a")) return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["a"] }] });
      return undefined;
    });
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    const [row] = await screen.findAllByTestId("connectors-settings-row");
    await waitFor(() => expect(within(row!).getByTestId("connectors-settings-users").textContent).toContain("Ada、Bo"));
    expect(within(row!).getByTestId("connectors-settings-users").textContent).not.toContain(", ");
  });

  it("says so on a 404", async () => {
    const { api } = fakeApi((_m, u) => u === "/api/agents" ? json(agents) : undefined);
    await api.session();
    render(<ConnectorsSettingsSection api={api} onSignedOut={() => undefined} />);
    await screen.findByTestId("connectors-settings-unserved");
  });
});
