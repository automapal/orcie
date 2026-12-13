// V 1b: the agent's vault tools (vault.proto, D37). Off (VAULT_ENABLED false): both refused and audited vault.off, and the
// vault is never read. On: grants first, one refusal for not granted / missing / short, the plus-tag fallback (lead,
// 2026-12-05) searching granted entries only, and no audit row or refusal ever holds a secret or the asked name.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";
import { openSqliteVault, plusTagBase, serviceKey, type VaultStore } from "../src/adapters/sqlite-vault.js";
import { openServerKey } from "../src/adapters/server-key.js";
import { createVaultTools, VAULT_NOT_GRANTED, VAULT_OFF } from "../src/domain/vault-tools.js";
import { createToolHandlers, GATED } from "../src/domain/agent-tools.js";

let dir: string; let keyDir: string; let vault: VaultStore; let audit: ReturnType<typeof openSqliteAudit>;
const clock = { now: () => new Date(Date.UTC(2026, 11, 5, 12)) };
const ctx = (agentId = "ada", tainted = false) => ({ agentId, conversationId: `dm-${agentId}`, tainted });
const SECRET = "S3cret-value-for-tests";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-vt-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-vt-key-"));
  vault = openSqliteVault({ dataDir: dir, workspaceId: "w", serverKey: openServerKey({ dataDir: dir, path: join(keyDir, "server.key") }) });
  audit = openSqliteAudit(dir, "w");
});
afterEach(() => { vault.close(); audit.close(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });
const on = () => createVaultTools({ enabled: true, vault: () => vault, audit, clock });
const add = (service: string, secret = SECRET, grant: string[] = ["ada"]) => { const e = vault.create({ service, account: "acc", secret, url: "https://site.example/login" }); if (grant.length) vault.setGrants(e.id, grant); return e; };
const get = (service: string, c = ctx()) => JSON.parse(on().call(c, "vault_get", { service }));
const refusedGet = (service: unknown, c = ctx()) => { try { on().call(c, "vault_get", { service }); } catch (e) { return (e as Error).message; } return "allowed"; };
const rows = () => audit.recent(100).filter((a) => a.kind.startsWith("vault."));

describe("vault tools while VAULT_ENABLED is off", () => {
  it("refuses both tools, audits vault.off, and never reads the vault", () => {
    let reads = 0;
    const t = createVaultTools({ enabled: false, vault: () => { reads++; return vault; }, audit, clock });
    add("github");
    for (const [n, a] of [["vault_list", {}], ["vault_get", { service: "github" }]] as const) expect(() => t.call(ctx(), n, a)).toThrow(VAULT_OFF);
    expect(reads).toBe(0);
    expect(rows().map((r) => [r.kind, r.detail])).toEqual(expect.arrayContaining([["vault.off", "vault_list"], ["vault.off", "vault_get"]]));
  });
  it("the server passes the literal VAULT_ENABLED and nothing else (wiring)", () => {
    const flag = readFileSync(join(__dirname, "../src/vault-flag.ts"), "utf8");
    expect(flag).toContain("\nexport const VAULT_ENABLED = true;\n");
    const server = readFileSync(join(__dirname, "../src/adapters/http/server.ts"), "utf8");
    expect(server.match(/createVaultTools\(/g)).toHaveLength(1);
    // The flag is the literal constant, first; V 1c adds the egress hooks after it (serverDecides, onGet), never another "enabled".
    expect(server).toMatch(/createVaultTools\(\{ enabled: VAULT_ENABLED, fillEnabled: VAULT_FILL_ENABLED, vault: \(\) => vault, audit, clock(,\s| \}\))/);
    expect(server.match(/enabled:/g)?.filter(Boolean).length ?? 0).toBeGreaterThan(0);
    const call = server.slice(server.indexOf("createVaultTools("), server.indexOf("});", server.indexOf("createVaultTools(")));
    expect(call.match(/enabled:/g)).toHaveLength(1);
  });
});

describe("vault tools with the vault on (unit, enabled: true)", () => {
  it("vault_get returns a granted entry with its secret; the audit row names the entry, never the value", () => {
    const e = add("GitHub");
    expect(get("github")).toEqual({ service: "GitHub", account: "acc", secret: SECRET, url: "https://site.example/login" });
    expect(rows().at(0)).toMatchObject({ kind: "vault.get", agentId: "ada", detail: `${e.id} GitHub` });
    expect(JSON.stringify(audit.recent(100))).not.toContain(SECRET);
  });
  it("not granted, missing and short all get the same refusal, and the asked name is not logged", () => {
    add("other-agents", SECRET, ["bob"]); add("pin", "1234", []);
    for (const s of ["other-agents", "does-not-exist", "pin", 42]) expect(refusedGet(s)).toBe(VAULT_NOT_GRANTED);
    expect(rows().every((r) => r.detail === "refused")).toBe(true);
    expect(JSON.stringify(rows())).not.toMatch(/other-agents|does-not-exist/);
  });
  it("is refused in a tainted turn, here and at the gate (GATED)", () => {
    add("github");
    expect(refusedGet("github", ctx("ada", true))).toBe("not available while handling untrusted input");
    expect(GATED.has("vault_get") && GATED.has("vault_list")).toBe(true);
    // Behind the gate the same refusal is audited tool.refused, never a vault.get row (lead's ruling, QA on ee5ec00).
    expect(audit.recent(100).filter((r) => r.kind === "tool.refused").map((r) => r.detail)).toEqual(["vault_get: tainted"]);
    expect(rows()).toEqual([]);
  });
  it("vault_list lists only the caller's grants, without secrets", () => {
    add("a-svc"); add("b-svc", SECRET, ["bob"]);
    const out = on().call(ctx(), "vault_list", {});
    expect(JSON.parse(out)).toEqual({ entries: [{ service: "a-svc", account: "acc", url: "https://site.example/login" }] });
    expect(out).not.toContain(SECRET);
    expect(() => on().call(ctx(), "vault_list", { x: 1 })).toThrow();
  });
  it("is reached through the agent's tool handler", async () => {
    add("github");
    const h = createToolHandlers({} as never, clock, undefined, undefined, undefined, undefined, undefined, on())(ctx());
    expect(JSON.parse(String(await h("vault_get", { service: "GITHUB" }))).secret).toBe(SECRET);
  });
});

describe("plus-tag fallback (lead, 2026-12-05)", () => {
  it("IT+Prod@X finds it@x; the stripped name uses the same lower-casing as service_lc", () => {
    add("it@x.org");
    expect(get("IT+Prod@X.ORG").service).toBe("it@x.org");
    expect(serviceKey("IT@X.ORG")).toBe("it@x.org");
  });
  it("an exact match wins over the fallback", () => {
    add("it@x.org", "plain-secret-1"); add("it+prod@x.org", "tagged-secret-1");
    expect(get("it+prod@x.org").secret).toBe("tagged-secret-1");
  });
  it("never reaches an entry that isn't granted, and the refusal looks like a missing one", () => {
    add("it@x.org", SECRET, ["bob"]);
    expect(refusedGet("it+prod@x.org")).toBe(VAULT_NOT_GRANTED);
  });
  it("asking for it@x never finds a stored it+prod@x", () => {
    add("it+prod@x.org");
    expect(refusedGet("it@x.org")).toBe(VAULT_NOT_GRANTED);
  });
  it("does not trigger for non-emails, several tags, empty parts or two @", () => {
    add("it@x.org"); add("a@x.org");
    for (const n of ["a+b+c@x.org", "+tag@x.org", "it+@x.org", "it+p@x@x.org", "it+prod", "it prod@x.org"]) {
      expect(plusTagBase(n), n).toBeUndefined();
      expect(refusedGet(n), n).toBe(VAULT_NOT_GRANTED);
    }
    expect(plusTagBase("it+prod@x.org")).toBe("it@x.org");
  });
});

// QA on D65: Codex's code mode (`exec` runs JavaScript, nested calls meet the hook in the container) is not decided by the server,
// so a Codex agent must get no vault at all, even with a grant: the egress rules after vault_get could not hold it.
describe("QA, D65: an agent whose provider the server doesn't decide for (Codex) gets no vault, even with a grant", () => {
  it("both tools refused for the Codex agent and audited vault.off; nothing read for it; the Claude agent still works", () => {
    add("github", SECRET, ["ada", "cody"]);
    const t = createVaultTools({ enabled: true, vault: () => vault, audit, clock, serverDecides: (id) => id !== "cody" });
    for (const [n, a] of [["vault_list", {}], ["vault_get", { service: "github" }]] as const) {
      let msg = "allowed", out = "";
      try { out = t.call(ctx("cody"), n, a); } catch (e) { msg = (e as Error).message; }
      expect(msg).toBe("the vault is not available to agents on this AI provider yet");
      expect(out).not.toContain(SECRET);
    }
    expect(rows().filter((r) => r.agentId === "cody").map((r) => [r.kind, r.detail])).toEqual(expect.arrayContaining([["vault.off", "vault_list: provider"], ["vault.off", "vault_get: provider"]]));
    expect(t.call(ctx("ada"), "vault_get", { service: "github" })).toContain(SECRET);
  });
  it("the server's wiring decides only for Claude and the fake provider, or any container agent in relaxed mode (D102 #102) (wiring)", () => {
    const src = readFileSync(join(__dirname, "../src/adapters/http/server.ts"), "utf8");
    const line = src.split("\n").find((l) => l.includes("serverDecides:"));
    expect(line).toBeDefined();
    // D102 #102: the third clause only in relaxed mode; d102-relaxed.test checks the behaviour over HTTP.
    expect(line!.replace(/\s+/g, " ")).toContain(`return p === "claude" || p === "fake" || (RELAXED_VAULT_ALL_PROVIDERS && control.relaxedSince() !== undefined && p !== undefined && p !== EXTERNAL_PROVIDER);`);
  });
});
