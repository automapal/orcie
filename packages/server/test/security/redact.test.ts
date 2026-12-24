// V 1b redaction (spec 07.3; agreed with QA in #automapal, 2026-12-05): every grantable secret in the workspace is replaced in
// the reply stream, the stored messages, tool arguments, the activity feed and the log. Granted ones become [password:<service>],
// ungranted ones a plain [redacted]; the longest match wins; the stream holds back only a tail that starts a secret and flushes
// on every way a turn ends; vault.redacted_ungranted is one audit row per turn with a count, the owner told at the first match.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRedactor, REDACT_MAX_DEPTH, REDACTED, redactDeep, type RedactSecret } from "../../src/domain/redact.js";
import { createRouter, type Router } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteVault, type VaultStore } from "../../src/adapters/sqlite-vault.js";
import { openServerKey } from "../../src/adapters/server-key.js";
import type { AiProvider, SessionRef, Store, ToolHandler, TurnEvent } from "../../src/ports.js";

const G = "GrantedPass-1234";          // granted to the agent
const U = "UngrantedPass-5678";        // in the workspace, not granted
const sec = (secret: string, service: string, granted: boolean): RedactSecret => ({ secret, service, granted });

describe("createRedactor (unit)", () => {
  const r = () => createRedactor([sec(G, "github", true), sec(U, "bank", false)]);
  it("granted becomes [password:<service>], ungranted a plain [redacted] naming nothing", () => {
    expect(r().text(`a ${G} b ${U} c`)).toBe(`a [password:github] b ${REDACTED} c`);
    expect(r().text(`a ${U}`)).not.toContain("bank");
  });
  it("ignores secrets under the 8-character floor and leaves other text unchanged", () => {
    const x = createRedactor([sec("1234567", "pin", true)]);
    expect(x.empty).toBe(true);
    expect(x.text("pin 1234567")).toBe("pin 1234567");
  });
  it("longest match first where secrets overlap or one starts another", () => {
    const x = createRedactor([sec("abcdefgh", "short", true), sec("abcdefghijkl", "long", true), sec("ghijklmnop", "mid", false)]);
    expect(x.text("abcdefghijkl")).toBe("[password:long]");
    expect(x.text("abcdefghijk")).toBe("[password:short]ijk");
    expect(x.text("xxghijklmnopyy")).toBe(`xx${REDACTED}yy`);
  });
  it("the same value granted and ungranted is shown as granted", () => {
    expect(createRedactor([sec(G, "a", false), sec(G, "b", true)]).text(G)).toBe("[password:b]");
  });
  it("matches by UTF-16 units, so astral characters in a secret work", () => {
    const s = "pass😀word🔑x";
    expect(createRedactor([sec(s, "emoji", false)]).text(`>${s}<`)).toBe(`>${REDACTED}<`);
  });
  it("counts matches by kind and calls onHit for each", () => {
    const hits: string[] = [];
    const x = createRedactor([sec(G, "github", true), sec(U, "bank", false)], (s) => hits.push(s.service));
    x.text(`${U}${U}${G}`);
    expect(x.counts()).toEqual({ granted: 1, ungranted: 2 });
    expect(hits).toEqual(["bank", "bank", "github"]);    expect(x.quiet(`log: ${U}`)).toBe(`log: ${REDACTED}`);
    expect(x.counts()).toEqual({ granted: 1, ungranted: 2 }); // a logged copy is not counted again
  });
  it("redactDeep redacts every string in tool arguments, other values untouched", () => {
    expect(redactDeep(r(), { text: `x ${G}`, list: [U, 3, null], n: { ok: true } })).toEqual({ text: "x [password:github]", list: [REDACTED, 3, null], n: { ok: true } });
  });
  it("redactDeep redacts object keys too (QA on 5f10fd2)", () => {
    const out = redactDeep(r(), { [U]: 1, nested: { [`k ${G}`]: "v" } });
    expect(JSON.stringify(out)).not.toMatch(new RegExp(`${G}|${U}`));
    expect(out).toEqual({ [REDACTED]: 1, nested: { "k [password:github]": "v" } });
  });
  it("redactDeep fails closed past the depth limit: the deep value becomes [redacted], never passed on unread", () => {
    let deep: unknown = U;
    for (let i = 0; i < REDACT_MAX_DEPTH + 5; i++) deep = [deep];
    const out = JSON.stringify(redactDeep(r(), { text: deep }));
    expect(out).not.toContain(U);
    expect(out).toContain(REDACTED);
    let plain: unknown = "harmless"; // the limit applies even when nothing below it is a secret
    for (let i = 0; i < REDACT_MAX_DEPTH + 5; i++) plain = { a: plain };
    expect(JSON.stringify(redactDeep(r(), plain))).toContain(REDACTED);
  });
});

describe("the stream (unit)", () => {
  const secrets = [sec(G, "github", true), sec(U, "bank", false), sec("GrantedPass-1234-longer", "long", true)];
  const text = `start ${G} mid ${U} and GrantedPass-1234-longer and Granted end Ungr`;
  const frames = (cuts: number[]) => { const out: string[] = []; let at = 0; for (const c of [...cuts, text.length]) { out.push(text.slice(at, c)); at = c; } return out; };
  const run = (inFrames: string[]) => {
    const x = createRedactor(secrets); const s = x.stream();
    const out = inFrames.map((f) => s.push(f)); out.push(s.flush());
    return out;
  };
  const check = (out: string[]) => {
    const joined = out.join("");
    expect(joined).toBe(createRedactor(secrets).text(text));
    for (const v of [G, U]) {
      expect(joined).not.toContain(v);
      // No frame ends with a prefix that the next frame completes.
      for (let i = 0; i + 1 < out.length; i++) expect(out[i]! + out[i + 1]!).not.toContain(v);
    }
  };
  it("split at every position, the joined output is the whole-text redaction and never holds a secret", () => {
    for (let c = 0; c <= text.length; c++) check(run(frames([c])));
  });
  it("one character per frame", () => { check(run([...text])); });
  it("every pair of split points (two cuts)", () => {
    for (let a = 0; a <= text.length; a += 3) for (let b = a; b <= text.length; b += 5) check(run(frames([a, b])));
  });
  it("ordinary text goes out at once, even with a 2,000-character secret in the workspace", () => {
    const big = "Q" + "x".repeat(1999);
    const s = createRedactor([sec(big, "big", false), sec(G, "github", true)]).stream();
    for (const f of ["Hello, ", "this reply ", "has no secret in it.\n", "Done."]) expect(s.push(f)).toBe(f);
    expect(s.flush()).toBe("");
  });
  it("holds back only the tail that starts a secret, and flush lets it go if no secret followed", () => {
    const s = createRedactor([sec(G, "github", true)]).stream();
    expect(s.push("see Grant")).toBe("see ");
    expect(s.push("edPass")).toBe("");
    expect(s.push("-12 no")).toBe("GrantedPass-12 no");
    expect(s.push(" Granted")).toBe(" ");
    expect(s.flush()).toBe("Granted");
  });
});

// ---------- through the router: a scripted provider, the real vault ----------
type Step = { frames: string[]; tools?: Array<[string, unknown]>; builtin?: Array<[string, string]>; fail?: boolean };
let dir: string; let keyDir: string; let store: Store; let router: Router; let vault: VaultStore; let audit: ReturnType<typeof openSqliteAudit>;
let handles: { close(): void }[]; let step: Step; let n: number; let errors: unknown[]; let toolSaw: unknown[];
const clock = { now: () => new Date(Date.UTC(2026, 11, 5, 12, 0, n++)) };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-rd-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-rd-key-")); n = 0; errors = []; toolSaw = [];
  step = { frames: ["NO_REPLY"] };
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), delivery = openSqliteDelivery(dir, "w");
  audit = openSqliteAudit(dir, "w");
  vault = openSqliteVault({ dataDir: dir, workspaceId: "w", serverKey: openServerKey({ dataDir: dir, path: join(keyDir, "server.key") }) });
  handles = [memory, sessions, delivery, audit, vault];
  const provider: AiProvider = {
    id: "scripted", signIn: async () => {}, checkLogin: async () => "ok",
    runTurn(input: { sessionRef: SessionRef | undefined; onToolCall?: ToolHandler }) {
      return {
        session: Promise.resolve(input.sessionRef ?? { providerId: "scripted", value: "s1" }),
        async *[Symbol.asyncIterator](): AsyncGenerator<TurnEvent> {
          for (const [name, args] of step.tools ?? []) await input.onToolCall!(name, args).catch(() => {});
          for (const [name, summary] of step.builtin ?? []) yield { type: "tool", name, summary };
          for (const f of step.frames) yield { type: "text", text: f };
          if (step.fail) throw new Error(`provider broke after: ${step.frames.join("")}`);
        },
      };
    },
  };
  const providers = createProviderRegistry(); providers.register(provider);
  const inner = createToolHandlers(memory, clock, (a, c, t) => router.post(a, c, t));
  router = createRouter({
    store, delivery, memory, sessions, providers, clock, audit, onError: (e) => errors.push(e),
    toolsFor: (ctx) => { const h = inner(ctx); return async (name, args) => { toolSaw.push(args); return h(name, args); }; },
    redactionFor: (id) => vault.redactionSecrets(id),
  });
});
afterEach(() => { for (const h of handles) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

function setup() {
  const ada = store.createAgent({ name: "Ada", providerId: "scripted", model: "m" });
  const g = vault.create({ service: "github", account: "ada", secret: G }); vault.setGrants(g.id, [ada.id]);
  vault.create({ service: "bank", account: "owner", secret: U });
  vault.create({ service: "pin", account: "owner", secret: "1234" }); // short: owner's own use, never redacted or granted
  return ada;
}
const ask = async (cid: string, text = "Ada, go") => {
  store.append({ conversationId: cid, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
  router.onMessage(cid, { senderId: "owner", senderRole: "owner", text });
  await router.idle();
};
const stored = (cid: string) => (store.messages(cid, {}) ?? []).map((m) => m.text);
const vaultRows = () => audit.recent(200).filter((a) => a.kind.startsWith("vault.redacted"));

describe("redaction in a turn", () => {
  it("a built-in tool's detail is shown on the activity line, with any vault secret in it hidden", async () => {
    const ada = setup();
    const lines: string[] = [];
    const off = store.onEvent((_id, json) => { const e = JSON.parse(json) as { type: string; item?: { tool: string; summary: string } }; if (e.type === "activity" && e.item) lines.push(e.item.summary); });
    step = { frames: ["done"], builtin: [["Read", "…/src/app.ts"], ["Bash", `Log in with ${G}`], ["Bash", ""], ["Grep", "a\u0000b"]] };
    await ask(ada.dmId);
    off();
    expect(lines).toEqual(['Read "…/src/app.ts"', 'Bash "Log in with [password:github]"', "Bash", 'Grep "a b"']);
    expect(lines.join("\n")).not.toContain(G);
  });
  it("a secret split across frames never reaches the stored reply; granted named, ungranted not", async () => {
    const ada = setup();
    step = { frames: ["mine is Grant", "edPass-1234 and I found Ungranted", "Pass-5678 too"] };
    await ask(ada.dmId);
    const all = stored(ada.dmId).join("\n");
    // Only the turn's last block is posted; the secrets split across the earlier frames were redacted before any block was kept.
    expect(all).toContain("[redacted] too");
    expect(all).not.toContain("mine is");
    expect(all).not.toContain(G); expect(all).not.toContain(U); expect(all).not.toContain("bank");
  });
  it("a secret split across the last two frames is redacted in the reply that is posted", async () => {
    const ada = setup();
    step = { frames: ["Here it is: Grant", "edPass-1234 and Ungranted", "Pass-5678"] };
    await ask(ada.dmId);
    const all = stored(ada.dmId).join("\n");
    expect(all).toContain("[redacted]");
    expect(all).not.toContain(G); expect(all).not.toContain(U); expect(all).not.toContain("Pass-");
    step = { frames: ["First, a look.", "Then: Grant", "edPass-1234 is the password"] };
    await ask(ada.dmId);
    const last = stored(ada.dmId).at(-1)!;
    expect(last).toBe("[password:github] is the password");
  });
  it("one vault.redacted_ungranted row per turn with a count, and one owner notice at the first match", async () => {
    const ada = setup();
    step = { frames: Array.from({ length: 50 }, () => `guess ${U} `) };
    await ask(ada.dmId);
    expect(vaultRows().map((r) => [r.kind, r.agentId, r.detail])).toEqual([["vault.redacted_ungranted", ada.id, "50"]]);
    const notices = stored(ada.dmId).filter((t) => t.startsWith("Orcie hid a vault password"));
    expect(notices).toHaveLength(1);
    expect(notices[0]).not.toContain("bank");
    expect(JSON.stringify(audit.recent(200))).not.toContain(U);
  });
  it("an echoed granted secret is audited vault.redacted with a count, and the owner gets one notice naming agent and service", async () => {
    const ada = setup();
    step = { frames: [`${G} ${G}`, ` and ${G}`] };
    await ask(ada.dmId);
    expect(vaultRows().map((r) => [r.kind, r.detail])).toEqual([["vault.redacted", "3"]]);
    const notes = stored(ada.dmId).filter((t) => t.includes("tried to show the password"));
    expect(notes).toEqual(["Ada tried to show the password for github in its output; it was hidden."]);
    expect(stored(ada.dmId).some((t) => t.startsWith("Orcie hid"))).toBe(false); // not the ungranted notice
  });
  it("both kinds in one turn: two rows, one notice each", async () => {
    const ada = setup();
    step = { frames: [`${G} ${U} ${G} ${U}`] };
    await ask(ada.dmId);
    expect(vaultRows().map((r) => [r.kind, r.detail]).sort()).toEqual([["vault.redacted", "2"], ["vault.redacted_ungranted", "2"]]);
    expect(stored(ada.dmId).filter((t) => t.includes("tried to show the password") || t.startsWith("Orcie hid"))).toHaveLength(2);
  });
  it("tool arguments are redacted before the tool sees them (a post, a memory note)", async () => {
    const ada = setup();
    const room = store.createRoom({ title: "Team", agentIds: [ada.id] });
    if (room === "no-agent") throw new Error("room");
    step = { frames: ["NO_REPLY"], tools: [["send_message", { conversationId: room.id, text: `pw ${U}` }], ["remember", { note: `github is ${G}` }]] };
    await ask(ada.dmId);
    expect(JSON.stringify(toolSaw)).not.toMatch(new RegExp(`${G}|${U}`));
    expect(stored(room.id).join("\n")).toContain("pw [redacted]");
    expect(vaultRows().map((r) => r.kind).sort()).toEqual(["vault.redacted", "vault.redacted_ungranted"]);
  });
  it("a turn that fails mid-stream still flushes, audits, and logs no secret", async () => {
    const ada = setup();
    step = { frames: [`x ${U} y Ungr`], fail: true };
    await ask(ada.dmId);
    expect(vaultRows().map((r) => [r.kind, r.detail])).toEqual([["vault.redacted_ungranted", "1"]]);
    expect(errors).toHaveLength(1);
    const e = errors[0] as Error;
    expect(`${e.message}\n${e.stack}`).not.toContain(U);
    expect(e.message).toContain("[redacted]");
  });
  it("the short secret is never redacted; a workspace without grantable secrets changes nothing", async () => {
    const ada = setup();
    step = { frames: ["the pin is 1234, done"] };
    await ask(ada.dmId);
    expect(stored(ada.dmId).join("\n")).toContain("the pin is 1234, done");
    expect(vaultRows()).toEqual([]);
  });
});

describe("vault store: redactionSecrets", () => {
  it("lists every grantable entry, opened, granted only for the asking agent", () => {
    const ada = setup();
    const list = vault.redactionSecrets(ada.id).map((s) => [s.service, s.secret, s.granted]).sort();
    expect(list).toEqual([["bank", U, false], ["github", G, true]]);
    expect(vault.redactionSecrets("someone-else").every((s) => !s.granted)).toBe(true);
  });
  it("the server wires it into the router (wiring)", () => {
    const server = readFileSync(join(__dirname, "../../src/adapters/http/server.ts"), "utf8");
    expect(server).toContain("redactionFor: (id) => vault?.redactionSecrets(id) ?? [],");
  });
});
