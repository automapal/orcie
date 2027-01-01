// [automapal-orcie-frontend] #642: Settings → Skills lists the owner's existing Claude Code skills and MCP servers, and which
// agents use each. Read only; never an env or header value.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { Api } from "../../src/api";
import { SkillsSettingsSection } from "../../src/SkillsSettingsSection";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const skill = (name: string, extra: object = {}) => ({ name, source: { kind: "user" }, description: `${name} helps`, files: 2, bytes: 2048, ...extra });
const server = (name: string, extra: object = {}) => ({ name, transport: "http", host: `${name}.example.com`, envNames: [], headerNames: [], source: { kind: "user" }, ...extra });
const conn = (name: string) => ({ name, host: `${name}.example.com`, headers: {}, tools: [{ name: "t", description: "" }], refreshedAt: "2026-12-22T10:00:00Z" });
const agents = { agents: [
  { id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} },
  { id: "a2", name: "Bo", kind: "container", providerId: "claude", dmId: "dm-a2", profile: {}, org: {} },
] };

function fakeApi(handler: (url: string) => Response | undefined) {
  const urls: string[] = [];
  const api = new Api({ fetch: (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
    urls.push(u);
    return handler(u) ?? json({ error: "missing" }, 404);
  }) as unknown as typeof fetch });
  return { api, urls };
}
const happy = (u: string) => {
  if (u === "/api/agents") return json(agents);
  if (u === "/api/local/skills?agentId=a1") return json({ skills: [skill("review"), skill("deploy", { source: { kind: "plugin", plugin: "ops" } })], picked: ["review", "old-one"], folders: [] });
  if (u === "/api/local/skills?agentId=a2") return json({ skills: [skill("review"), skill("deploy", { source: { kind: "plugin", plugin: "ops" } })], picked: ["review"], folders: [] });
  if (u === "/api/local/mcp") return json({ servers: [server("linear", { headerNames: ["Authorization"] }), server("fs", { transport: "stdio", host: undefined, command: "npx", args: ["fs-mcp"], envNames: ["FS_TOKEN"] })], connectors: [conn("linear")] });
  if (u === "/api/local/mcp?agentId=a1") return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: ["t"] }] });
  if (u === "/api/local/mcp?agentId=a2") return json({ servers: [], connectors: [], picked: [{ server: "linear", tools: [] }] });
  return undefined;
};
async function mount(api: Api, extra: object = {}) {
  await api.session();
  return render(<SkillsSettingsSection api={api} onSignedOut={() => undefined} {...extra} />);
}
const rowOf = async (testid: string, name: string) => (await screen.findAllByTestId(testid)).find((r) => r.getAttribute("data-name") === name)!;
afterEach(() => { act(() => setLocale("en")); });

describe("#642 Settings → Skills", () => {
  it("lists each skill with its source, size and the agents that use it", async () => {
    const { api } = fakeApi(happy);
    await mount(api);
    const review = await rowOf("skills-settings-row", "review");
    expect(within(review).getByTestId("skills-settings-meta").textContent).toContain("Your skills");
    expect(within(review).getByTestId("skills-settings-users").textContent).toBe("Used by: Ada, Bo");
    const deploy = await rowOf("skills-settings-row", "deploy");
    expect(within(deploy).getByTestId("skills-settings-meta").textContent).toContain("ops");
    expect(within(deploy).getByTestId("skills-settings-users").textContent).toBe("No agent uses it.");
    expect(within(deploy).getByTestId("skills-settings-desc").textContent).toContain("deploy helps");
    // A pick whose skill is no longer found stays visible, so the owner can tell why the agent lost it.
    const gone = await rowOf("skills-settings-gone", "old-one");
    expect(within(gone).getByTestId("skills-settings-users").textContent).toBe("Used by: Ada");
  });

  it("lists MCP servers with names only, connected or not, and who uses each", async () => {
    const { api } = fakeApi(happy);
    const { container } = await mount(api);
    const linear = await rowOf("skills-settings-mcp-row", "linear");
    expect(within(linear).getByTestId("skills-settings-mcp-meta").textContent).toContain("linear.example.com");
    expect(within(linear).getByTestId("skills-settings-mcp-secrets").textContent).toBe("Asks for: Authorization");
    // Bo has linear ticked with no tools: that's not a use.
    expect(within(linear).getByTestId("skills-settings-mcp-users").textContent).toBe("Used by: Ada");
    const fs = await rowOf("skills-settings-mcp-row", "fs");
    expect(within(fs).getByTestId("skills-settings-mcp-meta").textContent).toContain("npx fs-mcp");
    expect(within(fs).getByTestId("skills-settings-mcp-secrets").textContent).toBe("Asks for: FS_TOKEN");
    expect(within(fs).getByTestId("skills-settings-mcp-users").textContent).toContain("Not connected");
    expect(container.querySelectorAll("input, select, textarea")).toHaveLength(0); // read only
  });

  it("quotes a stdio server's args that have spaces, as the agent's profile does", async () => {
    // [automapal-orcie-frontend] #642 follow-up: the command is shown by commandLine(), not a plain join.
    const { api } = fakeApi((u) => u === "/api/local/mcp" ? json({ servers: [server("files", { transport: "stdio", host: undefined, command: "node", args: ["server.js", "--root", "My Files", ""] })], connectors: [] }) : happy(u));
    await mount(api);
    const files = await rowOf("skills-settings-mcp-row", "files");
    expect(within(files).getByTestId("skills-settings-mcp-meta").querySelector("code")!.textContent).toBe('node server.js --root "My Files" ""');
  });

  it("hides a URL's login and query and a token flag's value in a stdio server's command line", async () => {
    // #191 [automapal-orcie-be-3]: the server hides them too; commandLine() hides them again so the screen never shows one.
    const { api } = fakeApi((u) => u === "/api/local/mcp" ? json({ servers: [server("db", { transport: "stdio", host: undefined, command: "npx", args: ["db-mcp", "postgresql://app:hunter2@db.example/app?sslmode=require", "--api-key=BSAsecret123", "--token", "tok-9"] })], connectors: [] }) : happy(u));
    await mount(api);
    const db = await rowOf("skills-settings-mcp-row", "db");
    const shown = within(db).getByTestId("skills-settings-mcp-meta").querySelector("code")!.textContent;
    expect(shown).toBe("npx db-mcp postgresql://***@db.example/app?*** --api-key=*** --token ***");
    for (const l of ["hunter2", "sslmode", "BSAsecret123", "tok-9"]) expect(document.body.textContent).not.toContain(l);
  });

  it("hides -k's value in a stdio server's command line and keeps -p 5432", async () => {
    // #885 1c [automapal-orcie-fe-3]: commandLine() passes VIEW_SECRET_SHORT_FLAGS, as the server's views do.
    const { api } = fakeApi((u) => u === "/api/local/mcp" ? json({ servers: [server("pay", { transport: "stdio", host: undefined, command: "npx", args: ["pay-mcp", "-p", "5432", "-k", "sk-live-xxx", "-k=sk-live-yyy"] })], connectors: [] }) : happy(u));
    await mount(api);
    const pay = await rowOf("skills-settings-mcp-row", "pay");
    expect(within(pay).getByTestId("skills-settings-mcp-meta").querySelector("code")!.textContent).toBe("npx pay-mcp -p 5432 -k *** -k=***");
    for (const l of ["sk-live-xxx", "sk-live-yyy"]) expect(document.body.textContent).not.toContain(l);
  });

  it("says so when no agent can load skills, and doesn't ask the server for them", async () => {
    const { api, urls } = fakeApi((u) => {
      if (u === "/api/agents") return json({ agents: [{ id: "h1", name: "Hal", kind: "container", providerId: "openai", dmId: "dm-h1", profile: {}, org: {} }] });
      if (u === "/api/local/mcp") return json({ servers: [], connectors: [] });
      return undefined;
    });
    await mount(api);
    expect((await screen.findByTestId("skills-settings-noagent")).textContent).toContain("No agent here can load skills");
    expect(screen.getByTestId("skills-settings-mcp-none")).toBeTruthy();
    expect(urls.some((u) => u.startsWith("/api/local/skills"))).toBe(false);
  });

  it("says when there are no skills", async () => {
    const { api } = fakeApi((u) => u === "/api/agents" ? json(agents) : u.startsWith("/api/local/skills") ? json({ skills: [], picked: [], folders: [] }) : u.startsWith("/api/local/mcp") ? json({ servers: [], connectors: [], picked: [] }) : undefined);
    await mount(api);
    expect(await screen.findByTestId("skills-settings-none")).toBeTruthy();
  });

  it("keeps the list when one agent's read fails, leaving that agent out of Used by", async () => {
    const { api } = fakeApi((u) => u === "/api/local/skills?agentId=a1" ? json({ error: "boom" }, 500) : happy(u));
    await mount(api);
    const review = await rowOf("skills-settings-row", "review");
    expect(within(review).getByTestId("skills-settings-users").textContent).toBe("Used by: Bo");
  });

  it("asks for two-step sign-in and offers to set it up", async () => {
    const setUp = vi.fn();
    const { api } = fakeApi((u) => u === "/api/agents" ? json(agents) : json({ error: "2fa", code: "2fa_setup_required" }, 403));
    await mount(api, { onSetUpTwoFactor: setUp });
    expect(await screen.findByTestId("skills-settings-needs2fa")).toBeTruthy();
    fireEvent.click(screen.getByTestId("skills-settings-setup-2fa"));
    expect(setUp).toHaveBeenCalled();
  });

  it("signs out on 401", async () => {
    const onSignedOut = vi.fn();
    const { api } = fakeApi((u) => u === "/api/agents" ? json(agents) : json({ error: "who", code: "session_expired" }, 401));
    await api.session();
    render(<SkillsSettingsSection api={api} onSignedOut={onSignedOut} />);
    await waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  });

  it("says when the server can't list skills, and hides the MCP part it can't list either", async () => {
    const { api } = fakeApi((u) => u === "/api/agents" ? json(agents) : undefined);
    await mount(api);
    expect(await screen.findByTestId("skills-settings-unserved")).toBeTruthy();
    expect(screen.queryByTestId("skills-settings-mcp-none")).toBeNull();
  });

  it("shows an error with a retry that loads again", async () => {
    let fail = true;
    const { api } = fakeApi((u) => fail && u === "/api/agents" ? json({ error: "boom" }, 500) : happy(u));
    await mount(api);
    expect(await screen.findByTestId("skills-settings-error")).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByTestId("skills-settings-retry"));
    expect(await rowOf("skills-settings-row", "review")).toBeTruthy();
  });

  // [automapal-orcie-fe-4] #396: Try again goes away while the page loads, so "Loading" is a status a screen reader hears.
  it("says Loading as a status while the page loads", async () => {
    let release = () => undefined as void;
    const gate = new Promise<void>((r) => { release = r; });
    const { api } = fakeApi(happy);
    await api.session();
    const slow = Object.assign(Object.create(Object.getPrototypeOf(api) as object) as Api, api, { agents: async () => { await gate; return api.agents(); } });
    render(<SkillsSettingsSection api={slow} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("skills-settings-loading")).toHaveTextContent("Loading…");
    // [automapal-orcie-fe-3] #350: the status that says it is one that is always there, not the Loading line itself.
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Loading…"));
    release();
    expect(await rowOf("skills-settings-row", "review")).toBeTruthy();
    expect(screen.queryByTestId("skills-settings-loading")).toBeNull();
  });

  // [automapal-orcie-fe-3] #822: Try again goes away while the page loads; focus lands on what shows next, never the page.
  it("after Try again, focus goes to the heading once the list is back, or back to Try again when it fails again", async () => {
    let fail = 2;
    const { api } = fakeApi((u) => fail > 0 && u === "/api/agents" ? json({ error: "boom" }, 500) : happy(u));
    await mount(api);
    const retry = await screen.findByTestId("skills-settings-retry");
    retry.focus();
    fail = 1; // fails once more
    fireEvent.click(retry);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("skills-settings-retry")));
    fail = 0;
    fireEvent.click(screen.getByTestId("skills-settings-retry"));
    await rowOf("skills-settings-row", "review");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("skills-settings-heading")));
  });

  it("says what failed and Try again once, in English and zh-CN (no space before 重试)", async () => {
    const fails = (u: string) => u === "/api/agents" ? json({ error: "boom" }, 500) : happy(u);
    const en = await mount(fakeApi(fails).api);
    const enText = (await screen.findByTestId("skills-settings-error")).textContent!;
    expect(enText).toBe("Couldn't read your skills and MCP servers. Try again");
    expect(enText.match(/try again/gi)).toHaveLength(1);
    en.unmount();
    act(() => setLocale("zh-CN"));
    await mount(fakeApi(fails).api);
    expect((await screen.findByTestId("skills-settings-error")).textContent).toBe("没能读取你的技能和 MCP 服务器。重试");
  });

  it("speaks zh-CN", async () => {
    act(() => setLocale("zh-CN"));
    const { api } = fakeApi(happy);
    await mount(api);
    const review = await rowOf("skills-settings-row", "review");
    expect(within(review).getByTestId("skills-settings-users").textContent).toBe("使用者：Ada、Bo");
    expect((await rowOf("skills-settings-mcp-row", "fs")).textContent).toContain("未连接");
  });
});
