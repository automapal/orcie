// V 1b: the agent's vault tools (vault.proto, D37). Off (VAULT_ENABLED false): both refused and audited vault.off, and the
// vault is never read. On: grants first, one refusal for not granted / missing / short, the plus-tag fallback (lead,
// 2026-12-05) searching granted entries only, and no audit row or refusal ever holds a secret or the asked name.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteVault, plusTagBase, serviceKey, type VaultStore } from "../../src/adapters/sqlite-vault.js";
import { openServerKey } from "../../src/adapters/server-key.js";
import { vaultToolOkOutsideRelaxed } from "../../src/domain/relaxed.js";
import { createVaultTools, VAULT_NOT_GRANTED, VAULT_OFF } from "../../src/domain/vault-tools.js";
import { createToolHandlers, GATED } from "../../src/domain/agent-tools.js";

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
    const flag = readFileSync(join(__dirname, "../../src/vault-flag.ts"), "utf8");
    expect(flag).toContain("\nexport const VAULT_ENABLED = true;\n");
    const server = readFileSync(join(__dirname, "../../src/adapters/http/server.ts"), "utf8");
    expect(server.match(/createVaultTools\(/g)).toHaveLength(1);
    // The flag is the literal constant, first; V 1c adds the egress hooks after it (serverDecides, onGet), never another "enabled".
    expect(server).toMatch(/createVaultTools\(\{ enabled: VAULT_ENABLED, fillEnabled: (?:opts\.vaultFill \?\? )?VAULT_FILL_ENABLED, vault: \(\) => vault, audit, clock(,\s| \}\))/);
    expect(server.match(/enabled:/g)?.filter(Boolean).length ?? 0).toBeGreaterThan(0);
    const call = server.slice(server.indexOf("createVaultTools("), server.indexOf("});", server.indexOf("createVaultTools(")));
    expect(call.match(/enabled:/g)).toHaveLength(1);
  });
});

describe("D152: a sudo agent and the vault", () => {
  it("gets the secret, audited (sudo); with a tampered ld.so.preload the get is refused, audited vault.refused tampered, and no secret is read", () => {
    add("github");
    let tampered = false; let reads = 0;
    const t = createVaultTools({ enabled: true, vault: () => { reads++; return vault; }, audit, clock, sudo: () => true, tampered: () => tampered });
    expect(JSON.parse(t.call(ctx(), "vault_get", { service: "github" }) as string).secret).toBe(SECRET);
    expect(rows().some((r) => r.kind === "vault.get" && /\(sudo\)$/.test(r.detail))).toBe(true);
    tampered = true; const before = reads;
    for (const n of ["vault_list", "vault_get"] as const) expect(() => t.call(ctx(), n, n === "vault_get" ? { service: "github" } : {})).toThrow(/preload/);
    expect(reads).toBe(before);
    expect(rows().filter((r) => r.kind === "vault.refused").map((r) => r.detail)).toEqual(["vault_get tampered", "vault_list tampered"]);
    expect(JSON.stringify(audit.recent(100))).not.toContain(SECRET);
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
  it("the server's wiring decides only for Claude and the fake provider, or any agent (external too, #2036) in relaxed mode (D102 #102) (wiring)", () => {
    const src = readFileSync(join(__dirname, "../../src/adapters/http/server.ts"), "utf8");
    // D122: the condition is one function, used by the vault tools and by vault_request alike.
    expect(src.split("\n").filter((l) => l.includes("serverDecides:")).map((l) => l.trim())).toEqual(["serverDecides: vaultProviderOk,"]);
    expect(src.match(/vaultProviderOk\(ctx\.agentId, "vault_request"\)/g)).toHaveLength(1); // vault_request's check
    const line = src.split("\n").find((l) => l.includes("const vaultProviderOk ="));
    expect(line).toBeDefined();
    // D102 #102: the third clause only in relaxed mode; d102-relaxed.test checks the behaviour over HTTP.
    expect(line!.replace(/\s+/g, " ")).toContain(`return vaultToolOkOutsideRelaxed(p, tool) || (RELAXED_VAULT_ALL_PROVIDERS && control.relaxedSince() !== undefined && p !== undefined);`); // #2036 gap 2: external agents too [automapal-orcie-be-4]
  });
});

// D151 Part A: the per-tool provider rule. Each assertion fails if the rule is reverted to "Claude only" (f1a64055) or widened to vault_get.
describe("D151 Part A: Codex outside relaxed mode gets vault_fill, vault_list and vault_request, never vault_get", () => {
  const ok = vaultToolOkOutsideRelaxed;
  it("openai: the three tools yes, vault_get no; claude and fake: all four", () => {
    for (const t of ["vault_fill", "vault_list", "vault_request"]) expect(ok("openai", t)).toBe(true);
    expect(ok("openai", "vault_get")).toBe(false);
    for (const t of ["vault_fill", "vault_list", "vault_request", "vault_get"]) { expect(ok("claude", t)).toBe(true); expect(ok("fake", t)).toBe(true); }
  });
  it("gemini, openrouter, deepseek, external and unknown providers get none of the four outside relaxed mode", () => {
    for (const p of ["gemini", "openrouter", "deepseek", "external", "other", undefined])
      for (const t of ["vault_fill", "vault_list", "vault_request", "vault_get"]) expect(ok(p, t)).toBe(false);
  });
  it("a Codex agent's vault_get is refused vault.off 'vault_get: provider' and reads nothing; its vault_list works and a tainted one is refused", () => {
    add("github", SECRET, ["cody"]);
    let reads = 0;
    const t = createVaultTools({ enabled: true, vault: () => { reads++; return vault; }, audit, clock, serverDecides: (_id, tool) => ok("openai", tool) });
    expect(() => t.call(ctx("cody"), "vault_get", { service: "github" })).toThrow("the vault is not available to agents on this AI provider yet");
    expect(reads).toBe(0);
    expect(rows().map((r) => [r.kind, r.detail])).toContainEqual(["vault.off", "vault_get: provider"]);
    expect(t.call(ctx("cody"), "vault_list", {})).toContain("github");
    expect(() => t.call(ctx("cody", true), "vault_list", {})).toThrow(); // server taint (and the sidecar's counter feeds it): refused
    expect(audit.recent(100).map((r) => [r.kind, r.detail])).toContainEqual(["tool.refused", "vault_list: tainted"]);
  });
  it("vault_fill for a Codex agent reaches the sidecar only with the hold set first, and the secret goes only to the sidecar call", async () => {
    add("github", SECRET, ["cody"]);
    const order: string[] = []; let sent: unknown;
    const t = createVaultTools({ enabled: true, fillEnabled: true, vault: () => vault, audit, clock, serverDecides: (_id, tool) => ok("openai", tool),
      onFill: async (_c, f) => { order.push(`hold:${f.host}:${f.secret === ""}`); },
      fill: async (_id, cmd) => { order.push("fill"); sent = cmd; return { filled: true, password: true, account: true }; } });
    const out = await t.call(ctx("cody", true), "vault_fill", { service: "github" }); // allowed in a tainted turn: the guards are the sidecar's
    expect(order).toEqual(["hold:site.example:true", "fill"]);
    expect(JSON.stringify(sent)).toContain(SECRET);
    expect(out).not.toContain(SECRET);
    expect(JSON.stringify(rows())).not.toContain(SECRET);
  });
  it("a fill whose hold fails sends nothing to the sidecar (rule 3)", async () => {
    add("github", SECRET, ["cody"]);
    let sidecar = 0;
    const t = createVaultTools({ enabled: true, fillEnabled: true, vault: () => vault, audit, clock, serverDecides: (_id, tool) => ok("openai", tool),
      onFill: async () => { throw new Error("no hold"); }, fill: async () => { sidecar++; return { filled: true }; } });
    await expect(t.call(ctx("cody"), "vault_fill", { service: "github" })).rejects.toThrow(/hold_failed/);
    expect(sidecar).toBe(0);
  });
  it("vault_fill stays off for Codex while VAULT_FILL_ENABLED is off", async () => {
    add("github", SECRET, ["cody"]);
    let sidecar = 0;
    const t = createVaultTools({ enabled: true, fillEnabled: false, vault: () => vault, audit, clock, serverDecides: (_id, tool) => ok("openai", tool), fill: async () => { sidecar++; return {}; } });
    await expect(t.call(ctx("cody"), "vault_fill", { service: "github" })).rejects.toThrow("disabled");
    expect(sidecar).toBe(0);
    expect(readFileSync(join(__dirname, "../../src/vault-flag.ts"), "utf8")).toMatch(/VAULT_FILL_ENABLED\s*=\s*false/);
  });
});

describe("D122: last used", () => {
  let t = Date.UTC(2026, 11, 15, 9);
  const at = () => new Date(t);
  const reopen = () => { vault.close(); vault = openSqliteVault({ dataDir: dir, workspaceId: "w", serverKey: openServerKey({ dataDir: dir, path: join(keyDir, "server.key") }), now: at }); };
  it("a vault_get that hands the secret out sets lastUsedAt and lastUsedBy; nothing else does, and an owner edit keeps it", () => {
    reopen();
    const e = add("github", SECRET, ["ada", "bob"]);
    expect(vault.get(e.id)).not.toHaveProperty("lastUsedAt");
    on().call(ctx(), "vault_list", {});
    expect(refusedGet("nope")).toBe(VAULT_NOT_GRANTED);
    expect(refusedGet("github", ctx("eve"))).toBe(VAULT_NOT_GRANTED); // not granted: not a use
    expect(refusedGet("github", ctx("ada", true))).not.toBe("allowed"); // tainted: not a use
    expect(vault.get(e.id)).not.toHaveProperty("lastUsedAt");
    t += 60_000; get("github");
    expect(vault.get(e.id)).toMatchObject({ lastUsedAt: new Date(t).toISOString(), lastUsedBy: "ada" });
    const updated = vault.get(e.id)!.updatedAt;
    expect(updated).not.toBe(new Date(t).toISOString()); // a use isn't an edit
    t += 60_000; get("github", ctx("bob"));
    expect(vault.get(e.id)).toMatchObject({ lastUsedAt: new Date(t).toISOString(), lastUsedBy: "bob" });
    t += 60_000; vault.update(e.id, { account: "other" });
    expect(vault.get(e.id)).toMatchObject({ lastUsedBy: "bob", lastUsedAt: new Date(t - 60_000).toISOString() });
    expect(vault.list().find((x) => x.id === e.id)?.lastUsedBy).toBe("bob");
    expect(JSON.stringify(vault.list())).not.toContain(SECRET);
  });
  it("a get whose hold to the site fails is not a use; a vault_fill that filled is, one that didn't isn't", async () => {
    reopen();
    const e = add("mail");
    const held = createVaultTools({ enabled: true, vault: () => vault, audit, clock, onGet: () => { throw new Error("refused: no"); } });
    expect(() => held.call(ctx(), "vault_get", { service: "mail" })).toThrow();
    expect(vault.get(e.id)).not.toHaveProperty("lastUsedAt");
    let filled = false;
    const fill = createVaultTools({ enabled: true, vault: () => vault, audit, clock, fill: async () => (filled ? { filled: true } : { error: "no_field" }), hasBrowser: () => true });
    await expect(fill.call(ctx(), "vault_fill", { service: "mail" })).rejects.toThrow();
    expect(vault.get(e.id)).not.toHaveProperty("lastUsedAt");
    filled = true; t += 1000;
    await fill.call(ctx("ada"), "vault_fill", { service: "mail" });
    expect(vault.get(e.id)).toMatchObject({ lastUsedAt: new Date(t).toISOString(), lastUsedBy: "ada" });
  });
  it("an older vault without the columns opens, gets them, and shows no last use", async () => {
    const e = add("old");
    vault.close();
    const { DatabaseSync } = await import("node:sqlite");
    const { vaultDbPath } = await import("../../src/adapters/sqlite-vault.js");
    const db = new DatabaseSync(vaultDbPath(dir));
    db.exec("ALTER TABLE vault_entries DROP COLUMN last_used_at"); db.exec("ALTER TABLE vault_entries DROP COLUMN last_used_by"); db.close();
    vault = openSqliteVault({ dataDir: dir, workspaceId: "w", serverKey: openServerKey({ dataDir: dir, path: join(keyDir, "server.key") }), now: at });
    expect(vault.get(e.id)).not.toHaveProperty("lastUsedAt");
    get("old");
    expect(vault.get(e.id)?.lastUsedBy).toBe("ada");
  });
});
