// D59 step 2: Claude sign-in from the page through `claude setup-token` in a short-lived, locked-down container. Only the checked
// authorize link goes out and the owner's code goes in once; the token is read with one strict pattern, saved, and never returned.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authorizeUrlIn, createClaudeSignIns, stripTerminal, tokenIn, type ClaudeSignInEvent } from "../src/adapters/claude-signin.js";
import { claudeProviderKeys } from "../src/adapters/claude-provider.js";
import { createDockerRuntime, SIGNIN_LABEL, WORKSPACE_LABEL, type Exec } from "../src/adapters/docker-runtime.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import type { CredentialStore, SignInProcess } from "../src/ports.js";
import { ownerSession } from "./browser-auth.js";

const ESC = "\u001b", BEL = "\u0007";
const URL_OK = "https://claude.ai/oauth/authorize?code=true&client_id=abc&response_type=code&state=xyz";
/** What 2.1.337 printed under a pty (measured), with a made-up link. */
const BANNER = (url: string) => `${ESC}[?25l${ESC}[?2004hWelcome${ESC}[9Gto${ESC}[12GClaude\r\r\n${ESC}[2GBrowser${ESC}[10Gdidn't${ESC}[17Gopen?\r\r\n${ESC}]8;id=1y2s6eh;${url}${BEL}${url}${ESC}]8;;${BEL}\r\r\n${ESC}[2GPaste${ESC}[8Gcode${ESC}[13Ghere${ESC}[18Gif${ESC}[21Gprompted\r\r\n${ESC}[2G>`;
const TOKEN = `sk-ant-oat01-CANARY${"r9".repeat(30)}`;
const CODE = "AbCdEf0123456789_-xyz#StAtE-123";

/** A fake sign-in container: records what was written, and prints what the test says when. */
function fakeTool(o: { banner?: string | undefined; onCode?: (code: string, p: ReturnType<typeof fakeTool>) => void } = {}) {
  const data: Array<(d: Buffer) => void> = [], exits: Array<() => void> = [];
  const t = {
    written: [] as string[], removed: 0, exited: false,
    print: (s: string) => { for (const f of data) f(Buffer.from(s)); },
    exit: () => { t.exited = true; for (const f of exits) f(); },
    proc: {
      write: (s: string) => { t.written.push(s); o.onCode?.(s, t); },
      onData: (fn: (d: Buffer) => void) => { data.push(fn); },
      onExit: (fn: () => void) => { exits.push(fn); },
      remove: async () => { t.removed++; },
    } as SignInProcess,
  };
  return t;
}
function flows(tool: ReturnType<typeof fakeTool>, o: { ttlMs?: number; tokenWaitMs?: number; linkWaitMs?: number; banner?: string | null } = {}) {
  const credentials = openFileCredentials(mkdtempSync(join(tmpdir(), "orcie-d59r-")), "default");
  const events: ClaudeSignInEvent[] = []; let checked = 0;
  const s = createClaudeSignIns({
    credentials, onEvent: (k) => events.push(k), afterSignIn: async () => { checked++; },
    launch: async () => { setTimeout(() => { if (o.banner !== null) tool.print(o.banner ?? BANNER(URL_OK)); }, 5); return tool.proc; },
    linkWaitMs: o.linkWaitMs ?? 300, tokenWaitMs: o.tokenWaitMs ?? 300, ...(o.ttlMs ? { ttlMs: o.ttlMs } : {}),
  });
  return { s, credentials, events, checked: () => checked };
}

describe("D59 step 2: reading the tool's output", () => {
  it("takes the link only from an OSC 8 hyperlink, only https://claude.ai/oauth/authorize", () => {
    expect(authorizeUrlIn(BANNER(URL_OK))).toBe(URL_OK);
    for (const bad of ["https://claude.ai.evil.example/oauth/authorize?x=1", "https://evil.example/oauth/authorize?x=1", "http://claude.ai/oauth/authorize?x=1",
      "https://user@claude.ai/oauth/authorize?x=1", "https://claude.ai:8443/oauth/authorize?x=1", "https://claude.ai/oauth/token?x=1", "https://claude.ai/oauth/authorize",
      "https://claude.ai/oauth/authorize?x=1#frag", "https://claude.ai/oauth/authorize?x=1 y", "javascript:alert(1)"]) expect(authorizeUrlIn(BANNER(bad)), bad).toBeUndefined();
    expect(authorizeUrlIn(`Use this: ${URL_OK}\n`)).toBeUndefined(); // plain text is not enough
    expect(authorizeUrlIn(`${BANNER("https://evil.example/x")}${BANNER(URL_OK)}`)).toBe(URL_OK); // a bad link is skipped, never shown
  });
  it("reads exactly one token after the escapes are out; two different ones, or an API key, read as none", () => {
    expect(stripTerminal(`${ESC}[2Ga${ESC}[7mb${ESC}]8;;x${BEL}c`)).toBe("abc");
    expect(tokenIn(`${ESC}[2GYour${ESC}[7Gtoken:\r\n${ESC}[2G${TOKEN}${ESC}[0m\r\n`)).toBe(TOKEN);
    expect(tokenIn(`${TOKEN}\n${TOKEN}`)).toBe(TOKEN);
    expect(tokenIn(`${TOKEN}\nsk-ant-oat01-${"z".repeat(40)}`)).toBeUndefined();
    expect(tokenIn(`sk-ant-api03-${"z".repeat(40)}`)).toBeUndefined();
    expect(tokenIn("nothing")).toBeUndefined();
  });
});

describe("D59 step 2: the sign-in flow", () => {
  it("shows the checked link, types the code once, saves the token it then prints, runs the check, and removes the container", async () => {
    const tool = fakeTool({ onCode: (_c, t) => setTimeout(() => t.print(`\r\n${ESC}[2G${TOKEN}\r\n`), 5) });
    const { s, credentials, events, checked } = flows(tool);
    const r = await s.start("sess");
    expect(r).toMatchObject({ ok: true, value: { authorizeUrl: URL_OK } });
    if (!r.ok) return;
    expect(new Date(r.value.expiresAt).getTime() - Date.now()).toBeGreaterThan(9 * 60_000); // 10 minutes
    expect(await s.start("sess")).toEqual({ ok: false, code: "signin_in_progress" }); // one at a time, even the same session
    expect(await s.start("other")).toEqual({ ok: false, code: "signin_in_progress" });
    expect(await s.code(r.value.id, "sess", CODE)).toEqual({ ok: true });
    expect(tool.written).toEqual([`${CODE}\r`]);
    expect(credentials.get("provider", "claude")).toBe(TOKEN);
    expect(checked()).toBe(1);
    expect(tool.removed).toBe(1);
    expect(s.status(r.value.id, "sess")).toBe("done");
    expect(await s.code(r.value.id, "sess", CODE)).toEqual({ ok: false, code: "code_already_sent" });
    expect(events).toEqual(["provider.signin_started", "provider.signed_in"]);
    expect(JSON.stringify(r)).not.toContain("CANARY");
  });
  it("refuses a code that isn't Anthropic's shape and types nothing: control characters, spaces, line breaks, too long, not text", async () => {
    const tool = fakeTool();
    const { s } = flows(tool);
    const r = await s.start("sess"); if (!r.ok) throw new Error("no start");
    for (const bad of ["abc\u0003defghij", "abcdefgh ijk", "abcdefgh\r\nexit", "abcdefgh\u001b[A", "x".repeat(401), "short", "", 5, null, { code: "x" }])
      expect(await s.code(r.value.id, "sess", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "code_invalid" });
    expect(tool.written).toEqual([]);
    expect(s.status(r.value.id, "sess")).toBe("waiting"); // a bad code doesn't use up the one try
  });
  it("ignores a token printed before the code was sent, and fails with code_rejected when none follows", async () => {
    const tool = fakeTool();
    const { s, credentials, events } = flows(tool, { banner: `${BANNER(URL_OK)}\r\n${TOKEN}\r\n` });
    const r = await s.start("sess"); if (!r.ok) throw new Error("no start");
    expect(await s.code(r.value.id, "sess", CODE)).toEqual({ ok: false, code: "code_rejected" });
    expect(credentials.get("provider", "claude")).toBeUndefined();
    expect(tool.removed).toBe(1);
    expect(events).toEqual(["provider.signin_started", "provider.signin_failed"]);
    expect(await s.start("sess")).toMatchObject({ ok: true }); // a failed flow frees the slot
  });
  it("fails with signin_failed when the tool shows no accepted link, and removes the container", async () => {
    for (const banner of [null, BANNER("https://evil.example/oauth/authorize?x=1")]) {
      const tool = fakeTool();
      const { s, events } = flows(tool, { banner, linkWaitMs: 100 });
      expect(await s.start("sess")).toEqual({ ok: false, code: "signin_failed" });
      expect(tool.removed).toBe(1);
      expect(events).toEqual(["provider.signin_started", "provider.signin_failed"]);
    }
  });
  it("fails at once when the tool exits before a code; a launch that throws is signin_failed; no Docker is sign_in_not_here", async () => {
    const tool = fakeTool();
    const { s, events } = flows(tool);
    const r = await s.start("sess"); if (!r.ok) throw new Error("no start");
    tool.exit();
    expect(s.status(r.value.id, "sess")).toBe("failed");
    expect(events.at(-1)).toBe("provider.signin_failed");
    const creds = openFileCredentials(mkdtempSync(join(tmpdir(), "orcie-d59r-")), "default");
    expect(await createClaudeSignIns({ credentials: creds, launch: async () => { throw new Error("no image"); } }).start("s")).toEqual({ ok: false, code: "signin_failed" });
    expect(await createClaudeSignIns({ credentials: creds }).start("s")).toEqual({ ok: false, code: "sign_in_not_here" });
  });
  it("ends after the hard limit whatever happens, removing the container (expired)", async () => {
    const tool = fakeTool();
    const { s, events } = flows(tool, { ttlMs: 80 });
    const r = await s.start("sess"); if (!r.ok) throw new Error("no start");
    await new Promise((res) => setTimeout(res, 120));
    expect(s.status(r.value.id, "sess")).toBe("expired");
    expect(tool.removed).toBe(1);
    expect(events).toEqual(["provider.signin_started", "provider.signin_expired"]);
    expect(await s.code(r.value.id, "sess", CODE)).toEqual({ ok: false, code: "not_found" });
  });
  it("belongs to the session that started it: another gets not found for status, code and cancel; cancel removes the container", async () => {
    const tool = fakeTool();
    const { s, events } = flows(tool);
    const r = await s.start("sess"); if (!r.ok) throw new Error("no start");
    expect(s.status(r.value.id, "other")).toBeUndefined();
    expect(await s.code(r.value.id, "other", CODE)).toEqual({ ok: false, code: "not_found" });
    expect(s.cancel(r.value.id, "other")).toBe(false);
    expect(s.cancelMine("other")).toBe(false);
    expect(tool.written).toEqual([]);
    expect(s.cancelMine("sess")).toBe(true);
    expect(tool.removed).toBe(1);
    expect(events).toEqual(["provider.signin_started", "provider.signin_cancelled"]);
  });
});

describe("D59 step 2: the sign-in container", () => {
  it("runs locked down: --rm, no caps, no-new-privileges, read-only, uid 1000, small tmpfs, limits, no mounts, no tty, fixed command", async () => {
    const calls: string[][] = []; const spawned: string[][] = [];
    const exec: Exec = async (a) => { calls.push([...a]); return a[0] === "image" ? { code: 0, stdout: "sha256:x\n", stderr: "" } : { code: 1, stdout: "", stderr: "" }; };
    const spawn = (argv: readonly string[]) => { spawned.push([...argv]); return { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => undefined, on: () => undefined }; };
    const rt = createDockerRuntime({ workspaceId: "default", exec, spawn: spawn as never });
    await rt.claudeSignIn!("orcie-agent:1");
    const a = spawned[0]!;
    expect(a.slice(0, 3)).toEqual(["run", "--rm", "-i"]);
    expect(a).toEqual(expect.arrayContaining(["--user", "1000:1000", "--cap-drop", "ALL", "no-new-privileges", "--read-only", "--pids-limit", "64", "--memory-swap", "256m", `${SIGNIN_LABEL}=claude`, `${WORKSPACE_LABEL}=default`]));
    expect(a.find((x) => x.startsWith("/tmp:"))).toMatch(/size=16m/);
    for (const no of ["--mount", "-v", "--volume", "--privileged", "-t", "--tty", "--cap-add", "--env-file", "--publish", "-p"]) expect(a, no).not.toContain(no);
    expect(a.join(" ")).not.toMatch(/unconfined|sk-ant/);
    expect(a.slice(a.indexOf("--") + 1)).toEqual(["orcie-agent:1", "-qfec", "stty cols 4000 rows 50; exec claude setup-token", "/dev/null"]);
    expect(a[a.indexOf("--entrypoint") + 1]).toBe("script");
    await expect(rt.claudeSignIn!("-x")).rejects.toThrow(/image/);
  });
  it("removes a leftover of ours first, refuses a same-named container that isn't ours, and removes by name after a label check", async () => {
    const mk = (labels: Record<string, string> | undefined) => {
      const calls: string[][] = [];
      const exec: Exec = async (a) => {
        calls.push([...a]);
        if (a[0] === "container" && a[1] === "inspect") return labels ? { code: 0, stdout: JSON.stringify({ Config: { Labels: labels } }), stderr: "" } : { code: 1, stdout: "", stderr: "" };
        return { code: 0, stdout: "sha256:x\n", stderr: "" };
      };
      const spawn = () => ({ stdin: new PassThrough(), stdout: new PassThrough(), kill: () => undefined, on: () => undefined });
      return { calls, rt: createDockerRuntime({ workspaceId: "default", exec, spawn: spawn as never }) };
    };
    const name = "automapal-orcie-default-claude-signin";
    const foreign = mk({ [WORKSPACE_LABEL]: "other" });
    await expect(foreign.rt.claudeSignIn!("orcie-agent:1")).rejects.toThrow(/not ours/);
    expect(foreign.calls.some((c) => c[0] === "rm")).toBe(false);
    const ours = mk({ [WORKSPACE_LABEL]: "default" });
    const p = await ours.rt.claudeSignIn!("orcie-agent:1");
    expect(ours.calls).toContainEqual(["rm", "--force", name]);
    ours.calls.length = 0;
    await p.remove();
    expect(ours.calls).toContainEqual(["rm", "--force", name]);
  });
});

/** The Claude provider as the server sees it: signed in exactly when the store holds its token. */
class StoreBackedClaude extends FakeProvider {
  constructor(private readonly creds: CredentialStore) { super("claude"); }
  override async checkLogin() { return this.creds.get("provider", "claude") ? "ok" as const : "missing" as const; }
}
let dir = ""; let srv: RunningServer | undefined;
const logs: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); logs.length = 0; await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

describe("D59 step 2: the routes", () => {
  async function boot(enroll = true) {
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); });
    dir = mkdtempSync(join(tmpdir(), "orcie-d59r-"));
    const credentials = openFileCredentials(dir, "default");
    const providers = createProviderRegistry(); providers.register(new StoreBackedClaude(credentials));
    // A wrong code: the tool says so and exits, as the real one does.
    const tool = fakeTool({ onCode: (c, t) => setTimeout(() => { if (c.startsWith(CODE)) t.print(`\r\n${TOKEN}\r\n`); else { t.print("\r\nInvalid code\r\n"); t.exit(); } }, 5) });
    const launch = async () => { setTimeout(() => tool.print(BANNER(URL_OK)), 5); return tool.proc; };
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, credentials, hrProviderId: "claude", providerKeys: { claude: claudeProviderKeys(credentials, { launch }) } });
    const owner = await ownerSession(srv.url, dir, enroll);
    const call = (method: string, path: string, body?: unknown, who: { cookie: string; csrf: string } | null = owner) => fetch(`${srv!.url}${path}`, {
      method, headers: { "content-type": "application/json", ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { credentials, call, tool, owner };
  }
  const files = () => readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith("credentials")).map((f) => { try { return readFileSync(join(dir, f)).toString("latin1"); } catch { return ""; } }).join("\n");

  it("start gives the link; the code gives 204 and HR is signed in; nothing returned, logged, audited or written holds the token or code", async () => {
    const { credentials, call } = await boot();
    const hr = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ name: string; status: string }> }).agents.find((a) => a.name === "HR")!;
    expect((await hr()).status).toBe("provider_signed_out");
    const st = await call("POST", "/api/providers/claude/signin");
    expect(st.status).toBe(200);
    const start = await st.json() as { id: string; authorizeUrl: string; expiresAt: string };
    expect(Object.keys(start).sort()).toEqual(["authorizeUrl", "expiresAt", "id"]);
    expect(start.authorizeUrl).toBe(URL_OK);
    expect((await call("POST", "/api/providers/claude/signin")).status).toBe(409);
    expect(await (await call("GET", `/api/providers/claude/signin/${start.id}`)).json()).toEqual({ status: "waiting" });
    const c = await call("POST", `/api/providers/claude/signin/${start.id}/code`, { code: CODE });
    expect(c.status).toBe(204);
    expect(await c.text()).toBe("");
    expect(credentials.get("provider", "claude")).toBe(TOKEN);
    expect((await hr()).status).toBe("idle"); // no restart
    expect((await call("POST", `/api/providers/claude/signin/${start.id}/code`, { code: CODE })).status).toBe(409);
    const audit = JSON.stringify(await (await call("GET", "/api/audit?limit=200")).json());
    expect(audit).toContain("provider.signin_started"); expect(audit).toContain("provider.signed_in");
    for (const secret of ["CANARY", CODE.split("#")[0]!]) { expect(audit).not.toContain(secret); expect(logs.join("\n")).not.toContain(secret); expect(files()).not.toContain(secret); }
  });
  it("refuses a bad code body with code_invalid, never echoing it; a rejected code ends the flow with code_rejected", async () => {
    const { call, credentials } = await boot();
    const { id } = await (await call("POST", "/api/providers/claude/signin")).json() as { id: string };
    for (const body of [{ code: "CANARYbad code" }, { code: CODE, extra: 1 }, { token: CODE }, ["x"], "x"]) {
      const r = await call("POST", `/api/providers/claude/signin/${id}/code`, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      const t = await r.text();
      expect(JSON.parse(t).code).toBe("code_invalid");
      expect(t).not.toContain("CANARY");
    }
    const r = await call("POST", `/api/providers/claude/signin/${id}/code`, { code: "Wrong0123456789" });
    expect(r.status).toBe(400);
    expect((await r.json() as { code: string }).code).toBe("code_rejected");
    expect(credentials.get("provider", "claude")).toBeUndefined();
    expect(await (await call("GET", `/api/providers/claude/signin/${id}`)).json()).toEqual({ status: "failed" });
  });
  it("needs two-step sign-in (403 2fa_required, nothing started) and CSRF; cancel removes the container", async () => {
    const a = await boot(false);
    const r = await a.call("POST", "/api/providers/claude/signin");
    expect(r.status).toBe(403);
    expect((await r.json() as { code: string }).code).toBe("2fa_required");
    expect(a.tool.removed).toBe(0);
    await srv!.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true });
    const b = await boot();
    const noCsrf = await fetch(`${srv!.url}/api/providers/claude/signin`, { method: "POST", headers: { "content-type": "application/json", cookie: b.owner.cookie } });
    expect(noCsrf.status).toBe(403);
    const { id } = await (await b.call("POST", "/api/providers/claude/signin")).json() as { id: string };
    expect((await b.call("DELETE", `/api/providers/claude/signin/${id}`)).status).toBe(204);
    expect(b.tool.removed).toBe(1);
    expect((await b.call("GET", `/api/providers/claude/signin/${id}`)).status).toBe(404);
  });
});
