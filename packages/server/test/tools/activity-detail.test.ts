// D77: tool-call detail for the owner, on demand. Through the router with the real fake provider, real stores, a real sealed
// vault and the real activity log: input and output are redacted (vault values, then token patterns) before they are stored,
// capped at 16 KB with outputTruncated/outputBytes, vault tools store only the "withheld" marker, and detail never feeds the
// journal, recall, read_room or the memory block. The route itself (owner only, uniform 404) is tested through the server below.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ACTIVITY_DETAIL_MAX_BYTES, ACTIVITY_DETAIL_WITHHELD, VAULT_DETAIL_WITHHELD } from "@orcie/contract";
import { createRouter, type Router } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { createVaultTools } from "../../src/domain/vault-tools.js";
import { buildMemoryBlock } from "../../src/domain/memory-block.js";
import { capUtf8, scrubTokens } from "../../src/domain/scrub-tokens.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteActivity } from "../../src/adapters/sqlite-activity.js";
import { openSqliteVault, type VaultStore } from "../../src/adapters/sqlite-vault.js";
import { openServerKey } from "../../src/adapters/server-key.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { ActivityLog, MemoryStore, Store } from "../../src/ports.js";

const CANARY = "Canary-D77-long-enough";
const ANTHROPIC = `sk-ant-oat01-${"a".repeat(40)}`, GITHUB = `ghp_${"b".repeat(36)}`, HEX = "c".repeat(64);
let dir: string; let keyDir: string; let store: Store; let router: Router; let vault: VaultStore; let fake: FakeProvider;
let memory: MemoryStore & { close(): void }; let activity: ActivityLog & { close(): void }; let handles: Array<{ close(): void }>; let n = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 6, 12, 0, n++)) };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d77-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d77-key-")); n = 0;
  store = openSqliteStore(dir, clock, "w");
  memory = openSqliteMemory(dir, "w");
  const sessions = openSqliteSessions(dir, "w"), delivery = openSqliteDelivery(dir, "w"), audit = openSqliteAudit(dir, "w");
  activity = openSqliteActivity(dir, "w");
  vault = openSqliteVault({ dataDir: dir, workspaceId: "w", serverKey: openServerKey({ dataDir: dir, path: join(keyDir, "server.key") }) });
  handles = [memory, sessions, delivery, audit, activity, vault];
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const vaultTools = createVaultTools({ enabled: true, vault: () => vault, audit, clock, serverDecides: () => true });
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint), undefined, undefined, undefined, undefined, vaultTools);
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, activity, redactionFor: (id) => vault.redactionSecrets(id), onError: () => {}, browserAvailable: true });
});
afterEach(() => { for (const h of handles) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

function setup() {
  const a = store.createAgent({ name: "Dee", providerId: "fake", model: "m" });
  const e = vault.create({ service: "svc", account: "qa@example.com", secret: CANARY, url: "https://login.example/" });
  vault.setGrants(e.id, [a.id]);
  return a;
}
async function turn(dmId: string, tools: Array<{ name: string; args: Record<string, unknown>; end?: "ok" | "refused" | "error"; input?: string; output?: string; exitCode?: number; signal?: string; errorSummary?: string }>) {
  fake.script([{ text: "ok", tools }]);
  store.append({ conversationId: dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "go" });
  router.onMessage(dmId, { senderId: "owner", senderRole: "owner", text: "go" });
  await router.idle();
  return activity.page({ limit: 50 }).reverse(); // oldest first
}
const detail = (id: number) => activity.getDetail!(String(id))!;

describe("tool-call detail (D77)", () => {
  it("stores input and output redacted: vault values first, then token patterns; the id of the feed line finds it", async () => {
    const a = setup();
    const [row] = await turn(a.dmId, [{ name: "remember", args: { text: `the pin is ${CANARY}, key ${ANTHROPIC}, gh ${GITHUB}, agent ${HEX}` } }]);
    const d = detail(row!.id);
    expect(d).toMatchObject({ id: row!.id, agentId: a.id, conversationId: a.dmId, tool: "remember", ok: true, withheld: false, inputTruncated: false, outputTruncated: false });
    expect(d.input).toContain("[password:svc]");
    expect(d.input).toContain("[token:anthropic]"); expect(d.input).toContain("[token:github]"); expect(d.input).toContain("[token:hex]");
    for (const s of [CANARY, ANTHROPIC, GITHUB, HEX]) expect(JSON.stringify(d), s.slice(0, 10)).not.toContain(s);
    expect(d.output).toBe("saved");
    expect(d.outputBytes).toBe(5);
  });
  it("a vault value in another tool's output is redacted before it is stored, even where it straddles the 16 KB cut (QA)", async () => {
    // The agent's notes hold the secret (written before the vault entry existed, say), and recall hands them back: the agent gets
    // the raw text, the stored detail must not. Ten notes of about 2 KB make the output longer than the cut.
    const pad = (i: number) => `kwq${i} ${"p".repeat(1990)}`;
    const notesFor = (agentId: string, ns: string[]) => { for (const t of ns) expect(memory.remember(agentId, t, clock.now())).toBe(true); };
    const a = setup();
    // Run 1, no secret: find where the cut falls in the exact output the agent gets.
    const plain = Array.from({ length: 10 }, (_, i) => pad(i));
    notesFor(a.id, plain);
    await turn(a.dmId, [{ name: "recall", args: { query: "kwq", limit: 20 } }]);
    const out1 = String(fake.turns.at(-1)!.toolResults[0]!.out);
    expect(Buffer.byteLength(out1)).toBeGreaterThan(ACTIVITY_DETAIL_MAX_BYTES + 100);
    const at = ACTIVITY_DETAIL_MAX_BYTES - 6; // the secret starts 6 bytes before the cut and ends after it (ASCII: bytes = characters)
    const i = plain.findIndex((t) => { const s0 = out1.indexOf(t); return s0 !== -1 && s0 <= at && at + CANARY.length <= s0 + t.length; });
    expect(i).toBeGreaterThanOrEqual(0);
    const off = at - out1.indexOf(plain[i]!);
    // Run 2, a fresh agent with the same notes except the secret written over the padding at that spot (same lengths, same layout).
    const b = store.createAgent({ name: "Eve", providerId: "fake", model: "m" });
    const e = vault.list().find((x) => x.service === "svc")!;
    vault.setGrants(e.id, [a.id, b.id]);
    const secretNotes = plain.map((t, j) => (j === i ? t.slice(0, off) + CANARY + t.slice(off + CANARY.length) : t));
    notesFor(b.id, secretNotes);
    const before = activity.page({ limit: 500 }).length;
    fake.script([{ text: "ok", tools: [{ name: "recall", args: { query: "kwq", limit: 20 } }] }]);
    store.append({ conversationId: b.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "go" });
    router.onMessage(b.dmId, { senderId: "owner", senderRole: "owner", text: "go" });
    await router.idle();
    const out2 = String(fake.turns.at(-1)!.toolResults[0]!.out);
    expect(Buffer.from(out2).indexOf(CANARY)).toBe(at); // the agent got it raw, across the cut
    const row = activity.page({ limit: 500 }).find((r) => r.agentId === b.id && r.tool === "recall")!;
    expect(activity.page({ limit: 500 }).length).toBe(before + 1);
    const d = detail(row.id);
    expect(d.outputTruncated).toBe(true);
    for (const part of [d.input ?? "", d.output ?? ""]) {
      expect(part).not.toContain(CANARY);
      expect(part).not.toContain(CANARY.slice(0, 6)); // not even the part before the cut
    }
    expect(d.output).toContain("[password:svc]".slice(0, 4));
    // The stored row itself (the notes in the same file hold the secret on purpose, so the file as a whole can't be checked here).
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(dir, "orcie.db"));
    const stored = JSON.stringify(db.prepare("SELECT * FROM activity_detail").all());
    db.close();
    expect(stored).toContain("[pas");
    expect(stored).not.toContain(CANARY.slice(0, 6));
  });
  it("caps input and output at 16 KB of UTF-8, says so, and keeps the full size", async () => {
    const a = setup();
    const big = "é".repeat(12_000); // 24,000 bytes
    const [row] = await turn(a.dmId, [{ name: "recall", args: { query: big.slice(0, 190) } }, { name: "remember", args: { text: big.slice(0, 2000) } }]);
    expect(detail(row!.id).inputTruncated).toBe(false);
    const c = capUtf8(big, ACTIVITY_DETAIL_MAX_BYTES);
    expect(c).toMatchObject({ bytes: 24_000, truncated: true });
    expect(Buffer.byteLength(c.text)).toBeLessThanOrEqual(ACTIVITY_DETAIL_MAX_BYTES);
    expect(c.text.endsWith("é")).toBe(true); // never half a character
    activity.detail!("x-1", { output: big }); // the store caps whatever it is given
  });
  it("a too-long output is cut at 16 KB with outputTruncated and the real outputBytes", () => {
    activity.start({ callId: "t-1", turnId: "t", agentId: "a", conversationId: "c", tool: "recall", summary: "recall" }, clock.now());
    activity.detail!("t-1", { input: "{}" });
    activity.detail!("t-1", { output: "x".repeat(40_000) });
    const d = activity.getDetail!("t-1")!;
    expect(d).toMatchObject({ outputTruncated: true, outputBytes: 40_000 });
    expect(d.output!.length).toBe(ACTIVITY_DETAIL_MAX_BYTES);
  });
  it("vault_get and vault_list never store output, only the fixed withheld marker, on success and on refusal", async () => {
    const a = setup();
    const rows = await turn(a.dmId, [{ name: "vault_get", args: { service: "svc" } }, { name: "vault_list", args: {} }, { name: "vault_get", args: { service: "nope" } }]);
    expect(fake.turns.at(-1)!.toolResults.map((r) => r.ok)).toEqual([true, true, false]); // the agent did get the secret
    for (const r of rows) {
      const d = detail(r.id);
      expect(d.withheld, r.tool).toBe(true);
      expect(d.output).toBe(ACTIVITY_DETAIL_WITHHELD);
      expect(d.outputTruncated).toBe(false);
      expect(JSON.stringify(d)).not.toContain(CANARY);
      expect(JSON.stringify(d)).not.toContain("qa@example.com");
    }
    // Only the size of what the agent got is kept: the real byte count of the result, not its text.
    const got = fake.turns.at(-1)!.toolResults[0]!.out;
    expect(detail(rows[0]!.id).outputBytes).toBe(Buffer.byteLength(typeof got === "string" ? got : JSON.stringify(got), "utf8"));
    expect(detail(rows[0]!.id).outputBytes).toBeGreaterThan(0);
    // Nothing of the secret anywhere in the database file, not even in a free page.
    expect(readFileSync(join(dir, "orcie.db")).includes(Buffer.from(CANARY))).toBe(false);
    // A later output write never replaces the marker.
    const callId = "w-1";
    activity.start({ callId, turnId: "t", agentId: "a", conversationId: "c", tool: "vault_get", summary: "vault_get" }, clock.now());
    activity.detail!(callId, { withheld: true }); activity.detail!(callId, { output: CANARY });
    expect(activity.getDetail!(callId)).toMatchObject({ withheld: true, output: ACTIVITY_DETAIL_WITHHELD });
  });
  it("every vault tool the agent can call is withheld, vault_fill included (the agent's own tool list, read as text)", () => {
    const agentSrc = readFileSync(new URL("../../../agent/src/claude.ts", import.meta.url), "utf8");
    const vaultTools = [...new Set([...agentSrc.matchAll(/"mcp__orcie__(vault_\w+)"/g)].map((m) => m[1]!))].sort();
    expect(vaultTools).toContain("vault_fill");
    expect(vaultTools.filter((t) => !VAULT_DETAIL_WITHHELD.includes(t))).toEqual([]);
  });
  it("a provider-run call has no detail: hasDetail false on the feed and the live item, and the detail is not found", async () => {
    const a = store.createAgent({ name: "Web", providerId: "fake", model: "m", web: true });
    const seen: unknown[] = [];
    const off = store.onEvent((_id, json) => { const e = JSON.parse(json) as { type: string }; if (e.type === "activity") seen.push(e); });
    const rows = await turn(a.dmId, [{ name: "WebFetch", args: { url: "https://example.com/" } }, { name: "remember", args: { text: "x" } }]);
    off();
    expect(rows.map((r) => [r.tool, r.hasDetail])).toEqual([["WebFetch", false], ["remember", true]]);
    expect(activity.getDetail!(String(rows[0]!.id))).toBeUndefined();
    const items = seen.flatMap((e) => ("item" in (e as object) ? [(e as { item: { tool: string; hasDetail: boolean } }).item] : []));
    expect(items.map((i) => [i.tool, i.hasDetail])).toEqual([["WebFetch", false], ["remember", true]]);
  });
  it("D150: a provider-run call that reports its input, result text and exit status records them, redacted and scrubbed", async () => {
    const a = setup();
    const seen: Array<{ item?: { id: string; tool: string; hasDetail?: boolean }; update?: { id: string; ok: boolean; exitCode?: number; signal?: string; reason?: string } }> = [];
    const off = store.onEvent((_id, json) => { const e = JSON.parse(json) as { type: string }; if (e.type === "activity") seen.push(e as never); });
    const rows = await turn(a.dmId, [
      { name: "Bash", args: {}, end: "error", input: JSON.stringify({ command: `cat notes # ${GITHUB}`, description: "Check notes" }), output: `failed for ${ANTHROPIC}\n[exit code: 2]`, exitCode: 2 },
      { name: "Read", args: {}, end: "error", input: JSON.stringify({ file_path: `x ${CANARY}` }), output: "killed", signal: "SIGKILL" },
    ]);
    off();
    expect(rows.map((r) => [r.tool, r.ok, r.reason, r.exitCode, r.signal, r.hasDetail])).toEqual([
      ["Bash", false, "error", 2, undefined, true],
      ["Read", false, "error", undefined, "SIGKILL", true],
    ]);
    const d = detail(rows[0]!.id);
    expect(d.input).toContain("[token:github]");
    expect(d.output).toContain("failed for [token:anthropic]");
    expect(d.output).toContain("[exit code: 2]");
    for (const part of [d.input ?? "", d.output ?? ""]) { expect(part).not.toContain(GITHUB); expect(part).not.toContain(ANTHROPIC); }
    const r = detail(rows[1]!.id);
    expect(r.input).toContain("[password:svc]");
    expect(JSON.stringify(r)).not.toContain(CANARY);
    expect(seen.flatMap((e) => (e.update ? [e.update] : []))).toContainEqual(expect.objectContaining({ ok: false, reason: "error", exitCode: 2 }));
    expect(seen.flatMap((e) => (e.update ? [e.update] : []))).toContainEqual(expect.objectContaining({ ok: false, reason: "error", signal: "SIGKILL" }));
    expect(seen.flatMap((e) => (e.item ? [e.item] : [])).map((i) => i.hasDetail)).toEqual([true, true]);
  });
  it("D150: the feed keeps an exit code or signal on a failed call only; malformed values are dropped", () => {
    const at = new Date("2026-12-19T10:00:00Z");
    for (const c of ["x1", "x2", "x3", "x4", "x5"]) activity.start({ callId: c, turnId: "t", agentId: "a", conversationId: "c", tool: "Bash", summary: "Bash" }, at);
    activity.end("x1", false, at, "error", false, { exitCode: 2 });
    activity.end("x2", false, at, "error", false, { signal: "SIGKILL" });
    activity.end("x3", true, at, undefined, false, { exitCode: 1, signal: "bad signal!" });
    activity.end("x4", false, at, "error", false, { errorSummary: "no such file" });
    activity.end("x5", false, at, "refused", false, { errorSummary: "refused text" });
    const [r5, r4, r3, r2, r1] = activity.page({ limit: 5 });
    expect([r1!.ok, r1!.exitCode, r1!.signal]).toEqual([false, 2, undefined]);
    expect([r2!.ok, r2!.exitCode, r2!.signal]).toEqual([false, undefined, "SIGKILL"]);
    expect([r3!.ok, r3!.exitCode, r3!.signal]).toEqual([true, undefined, undefined]);
    expect(r4!.errorSummary).toBe("no such file");
    expect(r5!.errorSummary).toBeUndefined();
  });
  it("D150: a failed provider call's error first line is stored and streamed, redacted; a refusal keeps none", async () => {
    const a = setup();
    const seen: Array<{ update?: { ok: boolean; reason?: string; errorSummary?: string } }> = [];
    const off = store.onEvent((_id, json) => { const e = JSON.parse(json) as { type: string }; if (e.type === "activity") seen.push(e as never); });
    const rows = await turn(a.dmId, [
      { name: "Read", args: {}, end: "error", output: `no such file ${GITHUB}\nsecond line`, errorSummary: `no such file ${GITHUB}` },
      { name: "Write", args: {}, end: "refused", output: "refused by the hook", errorSummary: "refused by the hook" },
      { name: "Edit", args: {}, end: "error", output: "boom\n[exit code: 2]", exitCode: 2, errorSummary: "boom" },
    ]);
    off();
    expect(rows.map((r) => [r.tool, r.ok, r.reason, r.errorSummary])).toEqual([
      ["Read", false, "error", "no such file [token:github]"],
      ["Write", false, "refused", undefined],
      ["Edit", false, "error", undefined],
    ]);
    expect(JSON.stringify(rows)).not.toContain(GITHUB);
    expect(seen.flatMap((e) => (e.update ? [e.update] : []))).toContainEqual(expect.objectContaining({ ok: false, reason: "error", errorSummary: "no such file [token:github]" }));
    expect(detail(rows[0]!.id).output).toBe(`no such file ${GITHUB}\nsecond line`.replace(GITHUB, "[token:github]"));
  });
  it("D150: a web or browser call keeps no detail and no error first line, even when the stream sends them", async () => {
    const a = store.createAgent({ name: "Web", providerId: "fake", model: "m", web: true, browser: true });
    const rows = await turn(a.dmId, [
      { name: "WebFetch", args: { url: "https://example.com/x" }, end: "error", input: '{"url":"https://example.com/x"}', output: "<html>page text</html>", errorSummary: "page text" },
      { name: "mcp__browser__browser_navigate", args: { url: "https://example.com/" }, end: "error", input: '{"url":"https://example.com/"}', output: "snapshot", errorSummary: "snapshot" },
    ]);
    expect(rows.map((r) => [r.tool, r.ok, r.hasDetail, r.errorSummary])).toEqual([["WebFetch", false, false, undefined], ["mcp__browser__browser_navigate", false, false, undefined]]);
    for (const r of rows) expect(activity.getDetail!(String(r.id))).toBeUndefined();
  });
  it("hasDetail is worked out when the feed is read: once the detail is pruned it reads false and the detail is not found", async () => {
    const a = setup();
    const [row] = await turn(a.dmId, [{ name: "remember", args: { text: "soon gone" } }]);
    expect(row!.hasDetail).toBe(true);
    // 31 days later, the next inserts prune the feed line and its detail together.
    const later = new Date(Date.UTC(2027, 0, 7));
    // The store prunes every 200 inserts, so 200 later calls are sure to run one.
    for (let i = 0; i < 200; i++) activity.start({ callId: `late-${i}`, turnId: "late", agentId: a.id, conversationId: a.dmId, tool: "recall", summary: "recall" }, later);
    expect(activity.page({ limit: 50 }).find((r) => r.id === row!.id)).toBeUndefined();
    expect(activity.getDetail!(String(row!.id))).toBeUndefined();
    expect(activity.page({ limit: 1 })[0]).toMatchObject({ tool: "recall", hasDetail: false });
  });
  it("tainted: the call that taints the turn and every later one, not the ones before; on the feed and on the stream", async () => {
    const a = store.createAgent({ name: "Web", providerId: "fake", model: "m", web: true });
    const seen: Array<{ item?: { tool: string; tainted: boolean }; update?: { tainted: boolean } }> = [];
    const off = store.onEvent((_id, json) => { const e = JSON.parse(json) as { type: string }; if (e.type === "activity") seen.push(e as never); });
    const rows = await turn(a.dmId, [{ name: "remember", args: { text: "before" } }, { name: "WebFetch", args: { url: "https://example.com/" } }, { name: "recall", args: { query: "after" } }]);
    off();
    expect(rows.map((r) => [r.tool, r.tainted])).toEqual([["remember", false], ["WebFetch", true], ["recall", true]]);
    expect(seen.flatMap((e) => (e.item ? [[e.item.tool, e.item.tainted]] : []))).toEqual([["remember", false], ["WebFetch", true], ["recall", true]]);
    expect(seen.flatMap((e) => (e.update ? [e.update.tainted] : []))).toEqual([false, true, true]);
  });
  it("taint only turns on: a call that started tainted stays tainted whatever its end says", () => {
    activity.start({ callId: "tt-1", turnId: "t", agentId: "a", conversationId: "c", tool: "recall", summary: "recall", tainted: true }, clock.now());
    activity.end("tt-1", true, clock.now(), undefined, false);
    activity.start({ callId: "tt-2", turnId: "t", agentId: "a", conversationId: "c", tool: "recall", summary: "recall" }, clock.now());
    activity.end("tt-2", true, clock.now(), undefined, true);
    expect(activity.page({ limit: 2 }).map((r) => r.tainted)).toEqual([true, true]);
  });
  it("a refused or failed call stores its refusal text as output, redacted", async () => {
    const a = setup();
    const [row] = await turn(a.dmId, [{ name: "read_room", args: { conversationId: "nope", extra: CANARY } }]);
    const d = detail(row!.id);
    expect(d.ok).toBe(false);
    expect(d.output).toMatch(/unexpected argument/);
    expect(JSON.stringify(d)).not.toContain(CANARY);
  });
  it("detail never feeds the journal, recall, read_room or the memory block", async () => {
    const a = setup();
    const TOKEN = "Zxqyv-only-in-detail";
    const [row] = await turn(a.dmId, [{ name: "recall", args: { query: TOKEN } }]);
    expect(detail(row!.id).input).toContain(TOKEN); // it is stored as detail...
    expect(JSON.stringify(memory.recall(a.id, TOKEN, 20))).not.toContain(TOKEN); // ...and reaches no memory path
    expect(JSON.stringify(memory.readRoom(a.id, a.dmId, 50))).not.toContain(TOKEN);
    expect(buildMemoryBlock(memory, { agentId: a.id, conversationId: "elsewhere", prompt: TOKEN, sessionIsNew: true })).not.toContain(TOKEN);
    expect(JSON.stringify(store.messages(a.dmId, {}))).not.toContain(TOKEN);
  });
  it("scrubTokens leaves ordinary text alone", () => {
    expect(scrubTokens("deploy at 10:00, ticket 1234, sha abc123")).toBe("deploy at 10:00, ticket 1234, sha abc123");
    expect(scrubTokens("Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345")).toBe("Authorization: Bearer [token]");
    // Tokens are exactly 48 or 64 hex characters; a git commit hash (40) and other lengths stay readable.
    const commit = "0123456789abcdef0123456789abcdef01234567";
    expect(scrubTokens(`merged ${commit}`)).toBe(`merged ${commit}`);
    expect(scrubTokens(`t ${"a".repeat(48)} u ${"B".repeat(64)}`)).toBe("t [token:hex] u [token:hex]");
    expect(scrubTokens("a".repeat(56))).toBe("a".repeat(56));
    expect(scrubTokens("-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----")).toBe("[private key]");
  });
});

describe("GET /api/activity/:id/detail (D77)", () => {
  let srv: RunningServer; let sdir: string; let skey: string;
  beforeEach(async () => { sdir = mkdtempSync(join(tmpdir(), "orcie-d77s-")); skey = mkdtempSync(join(tmpdir(), "orcie-d77s-key-")); srv = await startServer({ port: 0, dataDir: sdir, testLogin: true, serverKeyPath: join(skey, "server.key") }); });
  afterEach(async () => { await srv.stop(); rmSync(sdir, { recursive: true, force: true }); rmSync(skey, { recursive: true, force: true }); });
  const token = () => readFileSync(join(sdir, "service-token"), "utf8").trim();
  async function login(as: unknown) {
    const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
    const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const me = await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string; personId: string };
    return { cookie, csrf: me.csrfToken, id: me.personId };
  }
  const call = (s: { cookie: string; csrf: string }, method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const control = (route: string, body: unknown) => fetch(`${srv.url}${route}`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify(body) });

  it("the owner gets a call's detail by feed id and by live id; never on the stream; members and unknown ids get the same 404", async () => {
    const owner = await login({ as: "owner" });
    const seen: string[] = [];
    const ac = new AbortController();
    void fetch(`${srv.url}/api/events`, { headers: { cookie: owner.cookie }, signal: ac.signal }).then(async (r) => { const rd = r.body!.getReader(); for (;;) { const x = await rd.read(); if (x.done) break; seen.push(Buffer.from(x.value).toString()); } }).catch(() => {});
    expect((await control("/api/test/script", { replies: [{ text: "ok", tools: [{ name: "remember", args: { text: "Qwerty-detail-only" } }] }] })).status).toBe(200);
    expect((await call(owner, "POST", "/api/conversations/dm-echo/messages", { text: "go", clientMessageId: "c1" })).status).toBe(201);
    await srv.idle();
    await new Promise((r) => setTimeout(r, 200)); ac.abort();
    const [entry] = (await (await call(owner, "GET", "/api/activity?limit=1")).json() as { entries: Array<{ id: number }> }).entries;
    const r = await call(owner, "GET", `/api/activity/${entry!.id}/detail`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const d = await r.json() as { input: string; tool: string };
    expect(d).toMatchObject({ tool: "remember", withheld: false, output: "saved" });
    expect(d.input).toContain("Qwerty-detail-only");
    expect(seen.join("")).not.toContain("Qwerty-detail-only"); // the stream carries the summary only
    const liveId = (seen.join("").match(/"item":\{"id":"([^"]+)"/) ?? [])[1];
    expect(liveId).toBeDefined();
    expect((await (await call(owner, "GET", `/api/activity/${liveId}/detail`)).json() as { id: number }).id).toBe(entry!.id);

    const unknown = await call(owner, "GET", "/api/activity/999999/detail");
    const bad = await call(owner, "GET", "/api/activity/..%2F1/detail");
    const mia = await login({ as: "person", email: "mia@example.com" });
    expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [], agents: ["echo"] })).status).toBe(200);
    const asMember = await call(mia, "GET", `/api/activity/${entry!.id}/detail`);
    const bodies = await Promise.all([unknown, asMember].map(async (x) => [x.status, await x.text()]));
    expect(bodies).toEqual([[404, '{"error":"not_found"}'], [404, '{"error":"not_found"}']]);
    expect(bad.status).toBe(404);
    expect((await fetch(`${srv.url}/api/activity/${entry!.id}/detail`)).status).toBe(401); // no session at all: the usual 401
  });
});
