// D66: the code-host credential inside the container. git's credential helper asks the agent service with the running turn's
// hook token; the service asks the server on the turn's stream and hands the answer to git only. No turn, a wrong token, a
// refusal or the turn ending: nothing, so git's authentication fails.
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { withDecide, toolAllowed, type HookAccess, type TurnFn } from "../src/claude.js";
import { HOST, REFUSAL, credentialHost, credentialPath, parseCredentialInput, entryNames, refusalMessage } from "../src/git-credential.js";
import { CODE_HOST_PATTERN, GITLAB_SUDO_CHECKS } from "../../contract/src/vault.js";
import { createAgentService } from "../src/service.js";

const TOKEN = "t".repeat(32);
const HELPER = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "git-credential.js");
// The helper runs as the built file, the way git runs it in the container. Without a build the tests below would fail for no
// real reason, so say so plainly. (A build older than the source fails them too: rebuild before chasing a bug.)
beforeAll(() => {
  if (!existsSync(HELPER)) throw new Error("packages/agent/dist/git-credential.js is missing: build packages/agent first (npm run build -w packages/agent)");
});
const SECRET = "github_pat_CanaryCodeHost0123456789";

describe("git credential input", () => {
  it("reads git's key=value lines up to the first empty line", () => {
    expect(parseCredentialInput("protocol=https\nhost=github.com\npath=a/b.git\n\nhost=evil.example\n")).toEqual({ protocol: "https", host: "github.com", path: "a/b.git" });
  });
  it("asks only for an https host name or IPv4 address with an optional port (#1017): no http, no user-info, no odd characters", () => {
    expect(credentialHost({ protocol: "https", host: "GitHub.com" })).toBe("github.com");
    expect(credentialHost({ protocol: "http", host: "github.com" })).toBeUndefined();
    expect(credentialHost({ protocol: "https", host: "git.corp.internal:8443" })).toBe("git.corp.internal:8443");
    expect(credentialHost({ protocol: "https", host: "10.0.0.5" })).toBe("10.0.0.5");
    expect(credentialHost({ protocol: "https", host: "10.0.0.5:8080" })).toBe("10.0.0.5:8080");
    expect(credentialHost({ protocol: "https", host: "github.com:0" })).toBeUndefined();
    expect(credentialHost({ protocol: "https", host: "256.0.0.1" })).toBeUndefined();
    expect(credentialHost({ protocol: "https", host: "[::1]" })).toBeUndefined();
    expect(credentialHost({ protocol: "https", host: "me@github.com" })).toBeUndefined();
    expect(credentialHost({ protocol: "https", host: "localhost" })).toBeUndefined();
    expect(credentialHost({ protocol: "https" })).toBeUndefined();
  });
  it("uses the contract's code-host pattern (this package doesn't depend on @orcie/contract, so the copy is checked here)", () => {
    expect(HOST.source).toBe(CODE_HOST_PATTERN.source);
  });
  it("says why the server refused, in words, and never repeats anything that isn't a refusal code (#1017)", () => {
    expect(refusalMessage("gitlab.com", "token_scope:personal")).toBe("orcie: no code-host credential for gitlab.com: this agent has sudo, and the GitLab token is a personal one; the owner must use a project or group access token\n");
    expect(refusalMessage("github.com", "not_granted")).toContain("has not granted this agent");
    expect(refusalMessage("github.com", "token_scope:new_kind")).toContain("not one D73 allows");
    expect(refusalMessage("github.com", "some_code")).toBe("orcie: no code-host credential for github.com: refused (some_code)\n");
    for (const bad of [undefined, 5, "", "Has Spaces", "glpat-secret0123456789", "a:b:c", "x".repeat(40)]) expect(refusalMessage("github.com", bad)).toBe("orcie: no code-host credential for github.com: refused\n");
    expect(REFUSAL.test("token_scope:unreachable")).toBe(true);
  });
  // [automapal-orcie-be-4] #1704: git sends the repository path (credential.useHttpPath) so the server can choose among tokens.
  it("passes on a plain repository path git sent, and drops anything else (#1704)", () => {
    expect(credentialPath({ path: "acme/app.git" })).toBe("acme/app.git");
    expect(credentialPath({ path: "Group/Sub-group/repo_1.git/" })).toBe("Group/Sub-group/repo_1.git/");
    expect(credentialPath({})).toBeUndefined();
    for (const bad of ["", "/abs", "a//b", "../etc", "a/./b", "a b", "a/b?x=1", "a\\b", "%2e%2e/x", "x".repeat(101), Array(21).fill("a").join("/")]) expect(credentialPath({ path: bad })).toBeUndefined();
  });
  it("names the #1704 refusals in words", () => {
    expect(refusalMessage("github.com", "ambiguous")).toContain("give each a repository path");
    expect(refusalMessage("github.com", "no_match")).toContain("for other repositories");
    expect(refusalMessage("github.com", "bad_path")).toContain("not a plain repository path");
  });
  it("#1264: an ambiguous refusal names the tied entries, and says when no repository path was sent (gh)", () => {
    expect(refusalMessage("github.com", "ambiguous", { entries: ["gh work", "gh-site.2"], withPath: false })).toBe("orcie: no code-host credential for github.com: several code-host entries for this host are granted to this agent, none by a more specific grant prefix, and this ask named no repository to choose by (gh asks for the host only); use git for this repository, or the owner must leave this agent only one entry for this host or grant one by a more specific prefix (Passwords page); the matching entries: \"gh work\", \"gh-site.2\"\n");
    expect(refusalMessage("github.com", "ambiguous", { entries: ["a", "b"], withPath: true })).toMatch(/fits this repository better.*; the matching entries: "a", "b"\n$/);
    // Only plain service names, at most 5, and only for ambiguous: anything else names none.
    for (const bad of [["a\nb"], ['x"y'], [""], [5], "a", [], Array(6).fill("a"), ["x".repeat(65)]]) expect(refusalMessage("github.com", "ambiguous", { entries: bad })).not.toContain("matching entries");
    expect(refusalMessage("github.com", "no_match", { entries: ["a"] })).not.toContain("matching entries");
    expect(entryNames(["GitHub work", "x@y+z"])).toEqual(["GitHub work", "x@y+z"]);
  });
  it("the container's git config sends the repository path to the helper (#1704)", () => {
    expect(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "gitconfig"), "utf8")).toMatch(/^\s*useHttpPath = true$/m);
  });
  it("has its own words for every way the server's GitLab check refuses, including a self-hosted GitLab's (owner #1674)", () => {
    const generic = refusalMessage("git.example.com", "token_scope:new_kind");
    for (const c of GITLAB_SUDO_CHECKS.filter((x) => x !== "ok")) expect(refusalMessage("git.example.com", `token_scope:${c}`)).not.toBe(generic);
    expect(refusalMessage("git.example.com", "token_scope:certificate")).toContain("certificate");
    expect(refusalMessage("git.example.com", "token_scope:no_https")).toContain("never sent over http");
  });
});

describe("the agent service's /credential (D66)", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  afterEach(() => { server?.close(); server = undefined; });

  function holdingRunner() {
    let hook!: HookAccess; let release!: () => void; let ready!: () => void;
    const started = new Promise<void>((r) => (ready = r));
    const runner: TurnFn = async function* (i) {
      hook = i.hook!; ready();
      await new Promise<void>((r) => (release = r));
      yield { type: "text", text: "done" };
    };
    return { runner, started, hook: () => hook, release: () => release() };
  }
  async function start(runner: TurnFn) {
    server = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), port: 1 });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const port = (server.address() as AddressInfo).port;
    return { url: `http://127.0.0.1:${port}`, port };
  }
  const turn = (url: string, body: object) => fetch(`${url}/turn`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const post = (url: string, path: string, token: string, body: object) => fetch(`${url}${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  /** Reads the turn's stream and answers each credential line with `answer(host)`; returns the lines seen. */
  function serve(tp: Promise<Response>, url: string, answer: (host: string) => { username: string; password: string } | { refused: string; entries?: unknown } | undefined) {
    const seen: any[] = [];
    void (async () => {
      const reader = (await tp).body!.getReader(); const dec = new TextDecoder(); let buf = "";
      for (;;) {
        const r = await reader.read().catch(() => ({ done: true as const, value: undefined }));
        if (r.done) return;
        buf += dec.decode(r.value);
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const l = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); seen.push(l);
          if (l.type === "credential") { const c = answer(l.host); await post(url, "/credentialresult", TOKEN, c ? { id: l.id, ...c } : { id: l.id }); }
        }
      }
    })();
    return seen;
  }
  /** Runs the built helper as git would. */
  async function helper(port: number, token: string, input: string, action = "get", tokenVar = "ORCIE_HOOK_TOKEN") {
    const child = spawn(process.execPath, [HELPER, action], { env: { PATH: process.env["PATH"] ?? "", AGENT_PORT: String(port), [tokenVar]: token }, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.end(input);
    let out = ""; child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    let err = ""; child.stderr.on("data", (d: Buffer) => { err += d.toString(); });
    const [code] = await once(child, "close");
    return { code, out, err };
  }

  it("the helper gets the credential for a granted host from the server, over the turn's stream, and prints it for git only", async () => {
    const h = holdingRunner();
    const { url, port } = await start(h.runner);
    const tp = turn(url, { prompt: "x", model: "m", serverDecides: true });
    await h.started;
    const lines = serve(tp, url, (host) => (host === "github.com" ? { username: "x-access-token", password: SECRET } : undefined));
    const got = await helper(port, h.hook().token, "protocol=https\nhost=github.com\n\n");
    expect(got).toMatchObject({ code: 0, out: `username=x-access-token\npassword=${SECRET}\n` });
    // A host the server refuses: nothing, exit 0, so git's authentication fails.
    expect(await helper(port, h.hook().token, "protocol=https\nhost=gitlab.com\n\n")).toMatchObject({ code: 0, out: "" });
    // The server was asked with the host only; the token is never in the turn's stream.
    expect(lines.filter((l) => l.type === "credential").map((l) => l.host)).toEqual(["github.com", "gitlab.com"]);
    expect(JSON.stringify(lines)).not.toContain(SECRET);
    // store and erase do nothing; http is never asked.
    expect(await helper(port, h.hook().token, `protocol=https\nhost=github.com\nusername=x\npassword=${SECRET}\n\n`, "store")).toMatchObject({ code: 0, out: "" });
    expect(await helper(port, h.hook().token, "protocol=http\nhost=github.com\n\n")).toMatchObject({ code: 0, out: "" });
    expect(lines.filter((l) => l.type === "credential")).toHaveLength(2);
    h.release();
    await (await tp).text().catch(() => "");
  });

  it("also accepts the scrub-safe ORCIE_HOOK_TICKET alias (DSH's subprocess scrub drops names with TOKEN)", async () => {
    const h = holdingRunner();
    const { url, port } = await start(h.runner);
    const tp = turn(url, { prompt: "x", model: "m", serverDecides: true });
    await h.started;
    serve(tp, url, (host) => (host === "github.com" ? { username: "x-access-token", password: SECRET } : undefined));
    const got = await helper(port, h.hook().token, "protocol=https\nhost=github.com\n\n", "get", "ORCIE_HOOK_TICKET");
    expect(got).toMatchObject({ code: 0, out: `username=x-access-token\npassword=${SECRET}\n` });
    h.release();
    await (await tp).text().catch(() => "");
  });

  it("refuses without the turn's hook token (the agent token, a made-up one, or after the turn) and when the server doesn't decide", async () => {
    const h = holdingRunner();
    const { url, port } = await start(h.runner);
    const tp = turn(url, { prompt: "x", model: "m", serverDecides: true });
    await h.started;
    serve(tp, url, () => ({ username: "u", password: SECRET }));
    const tok = h.hook().token;
    expect((await post(url, "/credential", TOKEN, { host: "github.com" })).status).toBe(401);
    expect((await post(url, "/credential", "f".repeat(48), { host: "github.com" })).status).toBe(401);
    expect((await post(url, "/credential", tok, { host: "github.com:0" })).status).toBe(400);
    expect((await post(url, "/credential", tok, { host: "localhost" })).status).toBe(400);
    expect((await post(url, "/credential", tok, { host: "github.com" })).status).toBe(200);
    // An answer needs the agent token and an open request.
    expect((await post(url, "/credentialresult", tok, { id: "x" })).status).toBe(401);
    expect((await post(url, "/credentialresult", TOKEN, { id: "nope" })).status).toBe(404);
    h.release();
    await (await tp).text().catch(() => "");
    expect((await post(url, "/credential", tok, { host: "github.com" })).status).toBe(401); // the token dies with the turn
    expect(await helper(port, tok, "protocol=https\nhost=github.com\n\n")).toMatchObject({ code: 0, out: "" });
    // Without serverDecides (no server behind the turn), no credential is ever asked for.
    const h2 = holdingRunner();
    server!.close(); server = undefined;
    const s2 = await start(h2.runner);
    const tp2 = turn(s2.url, { prompt: "x", model: "m" });
    await h2.started;
    expect((await post(s2.url, "/credential", h2.hook().token, { host: "github.com" })).status).toBe(401);
    h2.release();
    await (await tp2).text().catch(() => "");
  });

  it("passes the server's refusal code to the helper, which tells git why on stderr and still prints nothing for git (#1017)", async () => {
    const h = holdingRunner();
    const { url, port } = await start(h.runner);
    const tp = turn(url, { prompt: "x", model: "m", serverDecides: true });
    await h.started;
    serve(tp, url, (host) => (host === "gitlab.example.com:8443" ? { refused: "token_scope:personal" } : host === "gitlab.com" ? { refused: "Not A Code; glpat-x" } : undefined));
    const r = await post(url, "/credential", h.hook().token, { host: "gitlab.example.com:8443" });
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: "no credential for this host", reason: "token_scope:personal" });
    const got = await helper(port, h.hook().token, "protocol=https\nhost=gitlab.example.com:8443\n\n");
    expect(got).toEqual({ code: 0, out: "", err: refusalMessage("gitlab.example.com:8443", "token_scope:personal") });
    // A refusal that isn't a code is dropped by the service: a plain 404, and the helper says only "refused".
    const r2 = await post(url, "/credential", h.hook().token, { host: "gitlab.com" });
    expect(await r2.json()).toEqual({ error: "no credential for this host" });
    expect((await helper(port, h.hook().token, "protocol=https\nhost=gitlab.com\n\n")).err).toBe("orcie: no code-host credential for gitlab.com: refused\n");
    h.release();
    await (await tp).text().catch(() => "");
  });

  it("#1264: passes the tied entries' names of an ambiguous refusal on to the helper, and drops names that aren't plain or don't belong [automapal-orcie-be-4]", async () => {
    const h = holdingRunner();
    const { url, port } = await start(h.runner);
    const tp = turn(url, { prompt: "x", model: "m", serverDecides: true });
    await h.started;
    serve(tp, url, (host) => host === "github.com" ? { refused: "ambiguous", entries: ["gh site", "gh work"] }
      : host === "gitlab.com" ? { refused: "ambiguous", entries: ["ok", "bad\nname"] }
      : { refused: "no_match", entries: ["gh site"] });
    const r = await post(url, "/credential", h.hook().token, { host: "github.com" });
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: "no credential for this host", reason: "ambiguous", entries: ["gh site", "gh work"] });
    expect((await helper(port, h.hook().token, "protocol=https\nhost=github.com\n\n")).err).toBe(refusalMessage("github.com", "ambiguous", { entries: ["gh site", "gh work"], withPath: false }));
    expect((await helper(port, h.hook().token, "protocol=https\nhost=github.com\npath=acme/app.git\n\n")).err).toBe(refusalMessage("github.com", "ambiguous", { entries: ["gh site", "gh work"], withPath: true }));
    expect(await (await post(url, "/credential", h.hook().token, { host: "gitlab.com" })).json()).toEqual({ error: "no credential for this host", reason: "ambiguous" });
    expect(await (await post(url, "/credential", h.hook().token, { host: "example.org" })).json()).toEqual({ error: "no credential for this host", reason: "no_match" });
    h.release();
    await (await tp).text().catch(() => "");
  });

  it("forwards the repository path git sent to the server, and refuses a bad one (#1704) [automapal-orcie-be-4]", async () => {
    const h = holdingRunner();
    const { url, port } = await start(h.runner);
    const tp = turn(url, { prompt: "x", model: "m", serverDecides: true });
    await h.started;
    const lines = serve(tp, url, () => ({ username: "x-access-token", password: SECRET }));
    expect(await helper(port, h.hook().token, "protocol=https\nhost=github.com\npath=acme/app.git\n\n")).toMatchObject({ code: 0, out: `username=x-access-token\npassword=${SECRET}\n` });
    // A path the server would refuse is dropped by the helper: it asks with the host only.
    expect(await helper(port, h.hook().token, "protocol=https\nhost=github.com\npath=../etc/passwd\n\n")).toMatchObject({ code: 0 });
    const tok = h.hook().token;
    for (const bad of ["../x", "a b", 7, "x".repeat(1100)]) expect((await post(url, "/credential", tok, { host: "github.com", path: bad })).status).toBe(400);
    const asked = lines.filter((l) => l.type === "credential").map(({ host, path }) => ({ host, path }));
    expect(asked).toEqual([{ host: "github.com", path: "acme/app.git" }, { host: "github.com", path: undefined }]);
    h.release();
    await (await tp).text().catch(() => "");
  });

  it("a request still open when the turn ends gets nothing", async () => {
    const h = holdingRunner();
    const { url } = await start(h.runner);
    const tp = turn(url, { prompt: "x", model: "m", serverDecides: true });
    await h.started;
    const p = post(url, "/credential", h.hook().token, { host: "github.com" }); // nobody answers on the stream
    // Wait for the request to be on the turn's stream (the event), not for a fixed time: only then is it open when the turn ends.
    const reader = (await tp).body!.getReader(); const dec = new TextDecoder(); let buf = "";
    while (!buf.includes('"type":"credential"')) {
      const r = await reader.read();
      if (r.done) throw new Error("the turn's stream ended before the credential request appeared");
      buf += dec.decode(r.value);
    }
    h.release();
    expect((await p).status).toBe(404);
    await reader.cancel().catch(() => undefined);
  });
});
