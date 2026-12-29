// #1632 slice 3 [automapal-orcie-be-4]: the vendor-neutral example sign-in plugin (docs/guide/examples/example-signin), run as a
// real Node process behind the real server, against a local stand-in provider. A whole sign-in goes start → provider → callback →
// core's own signedIn, so the example can't drift from the protocol (plugin-host.md §4) or from the join policy (d1632 §3).
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { validateManifest } from "@orcie/plugin-sdk";
import type { PluginGrants } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { PluginProcess, PluginProcessSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqliteSigninSources } from "../../src/adapters/sqlite-signin-sources.js";

const example = fileURLToPath(new URL("../../../../docs/guide/examples/example-signin/", import.meta.url));
const manifest = JSON.parse(readFileSync(join(example, "orcie-plugin.json"), "utf8")) as { id: string; entry: string; ports: PluginGrants["ports"]; net: string[]; people: PluginGrants["people"] };

let root = "";
let srv: RunningServer | undefined;
let idp: Server | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  await new Promise<void>((r) => (idp ? idp.close(() => r()) : r())); idp = undefined;
  if (root) rmSync(root, { recursive: true, force: true }); root = "";
});

/** The stand-in provider's token endpoint: a code names who signed in; "bad" is refused. */
const people: Record<string, object> = {
  "c-ann": { sub: "ann-1", tenant: "t1", email: "ann@corp.example", name: "Ann", groups: ["eng", 7] },
  "c-nosub": { email: "who@corp.example" },
};
async function startIdp(): Promise<string> {
  idp = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const who = req.method === "POST" && req.url === "/token" ? people[new URLSearchParams(body).get("code") ?? ""] : undefined;
      res.writeHead(who ? 200 : 400, { "content-type": "application/json" }).end(JSON.stringify(who ?? { error: "invalid_grant" }));
    });
  });
  await new Promise<void>((r) => idp!.listen(0, "127.0.0.1", () => r()));
  return `http://127.0.0.1:${(idp!.address() as AddressInfo).port}/token`;
}

function nodeProcess(tokenUrl: string) {
  return (spec: PluginProcessSpec): PluginProcess => {
    const child = spawn(process.execPath, [join(spec.packageDir, spec.entry)], { stdio: ["pipe", "pipe", "pipe"], env: { ORCIE_PLUGIN_ID: spec.pluginId, ORCIE_API: "1", EXAMPLE_IDP_TOKEN_URL: tokenUrl } });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdin.on("error", () => {});
    return {
      write: (line) => { child.stdin.write(line); },
      onStdout: (cb) => { child.stdout.on("data", cb); },
      onStderr: (cb) => { child.stderr.on("data", cb); },
      onExit: (cb) => { child.on("exit", (code) => cb(code)); },
      kill: () => { child.kill("SIGKILL"); },
    };
  };
}

describe("#1632 the example sign-in plugin", { timeout: 60_000 }, () => {
  it("its manifest is valid, names no vendor, and asks for people: link", () => {
    expect(validateManifest(manifest)).toMatchObject({ ok: true });
    expect(manifest.people).toEqual(["link"]);
    for (const f of ["main.js", "orcie-plugin.json", "README.md"]) {
      expect(readFileSync(join(example, f), "utf8")).not.toMatch(/\b(google|okta|auth0|entra|azure|microsoft|keycloak|authentik|onelogin|ping ?identity|jumpcloud|github)\b/i);
    }
  });

  it("signs a stranger in end to end at the source's auto role; a refusal signs no one in", async () => {
    const tokenUrl = await startIdp();
    root = mkdtempSync(join(tmpdir(), "orcie-1632ex-"));
    const dir = join(root, "data");
    const source = `${manifest.id}--main`;
    const s0 = openSqliteSigninSources(dir, "default");
    s0.setEnabled(source, true, new Date());
    s0.close();
    srv = await startServer({
      port: 0, dataDir: dir, testLogin: true, serverKeyPath: join(root, "key", "server.key"), ownerEmail: "boss@example.com", passwordLogN: 12,
      plugins: {
        installed: [{ pluginId: manifest.id, packageDir: example, entry: manifest.entry, grants: { ports: manifest.ports, net: manifest.net, secrets: [], people: manifest.people } }],
        processes: nodeProcess(tokenUrl),
      },
    });
    const s = srv;
    const owner = await ownerSession(s.url, dir, true);
    const api = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${s.url}${path}`, { method, headers: { "content-type": "application/json", cookie: owner.cookie, "x-csrf-token": owner.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      return (await r.json()) as any;
    };
    for (let i = 0; i < 200; i++) {
      if ((await api("GET", "/api/settings/signin")).sources.find((x: any) => x.id === source)?.state === "ok") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(await api("PUT", `/api/settings/signin/${source}`, { joinPolicy: "auto", joinRole: "member" })).toMatchObject({ joinPolicy: "auto", joinRole: "member" });

    const signIn = async (callbackQuery: (state: string) => string) => {
      const start = await fetch(`${s.url}/plugins/${manifest.id}/signin/start?entry=main`, { redirect: "manual" });
      expect(start.status).toBe(302);
      const to = new URL(start.headers.get("location")!);
      expect(to.origin + to.pathname).toBe("https://idp.example.test/authorize");
      expect(to.searchParams.get("redirect_uri")).toContain(`/plugins/${manifest.id}/signin/callback`);
      const cookie = start.headers.getSetCookie().find((x) => x.includes("orcie_plugin_signin="))!.split(";")[0]!;
      const back = await fetch(`${s.url}/plugins/${manifest.id}/signin/callback?${callbackQuery(to.searchParams.get("state")!)}`, { redirect: "manual", headers: { cookie } });
      expect(back.status).toBe(302);
      return { location: back.headers.get("location"), sid: back.headers.getSetCookie().map((c) => c.split(";")[0]!).find((c) => /^sid=./.test(c)) };
    };

    const ok = await signIn((state) => `state=${state}&code=c-ann`);
    expect(ok.location).toBe("/");
    expect(ok.sid).toBeDefined();
    const ann = ((await api("GET", "/api/people")).people as any[]).find((p) => p.email === "ann@corp.example");
    expect(ann).toMatchObject({ state: "approved", role: "member", displayName: "Ann" });
    const audit = (await api("GET", "/api/audit")).entries as Array<{ kind: string; detail?: string }>;
    expect(audit.some((e) => e.kind === "people.join" && e.detail === `${ann.id} auto ${source} member`)).toBe(true);
    expect(audit.some((e) => e.kind === "plugin.signin" && e.detail === `${manifest.id} ok`)).toBe(true);

    // The plugin's own refusal (provider_refused, no_code, bad_identity) reaches the audit as plugin_error: core never logs plugin text.
    const queries = ["code=bad", "error=access_denied", "", "code=c-nosub"];
    for (const [i, q] of queries.entries()) {
      const r = await signIn((state) => `state=${state}${q ? `&${q}` : ""}`);
      expect(r.sid).toBeUndefined();
      const after = (await api("GET", "/api/audit")).entries as Array<{ kind: string; detail?: string }>;
      expect(after.filter((e) => e.kind === "plugin.signin" && e.detail === `${manifest.id} refused plugin_error`)).toHaveLength(i + 1);
    }
    expect(((await api("GET", "/api/people")).people as any[]).some((p) => p.email === "who@corp.example")).toBe(false);
  });
});
