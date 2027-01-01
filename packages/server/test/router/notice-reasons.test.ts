// #183 (D140d slice 2b): every platform notice carries a stable reason code (contract NOTICE_REASONS) and the words its sentence
// is built from, so the web can say it in the person's language. The English text stays as it was.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { NOTICE_REASONS, cleanNoticeParams, isNoticeReason } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { failureReason } from "../../src/domain/conversation-router.js";
import { ConnectorError } from "../../src/adapters/https-connector.js"; // re-exported from ports (#229 s8)
import { CONNECTOR_RATE } from "../../src/adapters/connected-provider.js";
import { guestRestricted } from "../../src/domain/guest-restricted.js";
import { createBrowserOffNotice } from "../../src/domain/browser-off.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const dirs: string[] = [];
let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-183-")); dirs.push(d); return d; };

describe("#183 contract", () => {
  it("codes are unique and dotted; params keep strings (cut to 200) and finite numbers only", () => {
    expect(new Set(NOTICE_REASONS).size).toBe(NOTICE_REASONS.length);
    for (const c of NOTICE_REASONS) expect(c).toMatch(/^[a-z]+\.[a-z_]+$/);
    expect(isNoticeReason("turn.failed")).toBe(true);
    expect(isNoticeReason("agent-failed")).toBe(false);
    expect(cleanNoticeParams({ agent: "Ada", count: 3, bad: NaN, obj: { x: 1 }, list: ["a"], "Bad-Key": "x", long: "x".repeat(300) }))
      .toEqual({ agent: "Ada", count: 3, long: "x".repeat(200) });
    expect(cleanNoticeParams({})).toBeUndefined();
    expect(cleanNoticeParams([1])).toBeUndefined();
  });
});

describe("#183 store", () => {
  it("keeps a system message's reason and params across a reopen; drops them on other senders, and drops an unknown stored code", () => {
    const dir = tmp(); const clock = { now: () => new Date(Date.UTC(2026, 11, 18)) };
    let store = openSqliteStore(dir, clock, "w");
    const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    store.append({ conversationId: ada.dmId, senderId: "system", senderName: "System", senderRole: "system", text: "Ada could not answer.", noticeReason: "turn.failed", noticeParams: { agent: "Ada", junk: { x: 1 } as never } });
    store.append({ conversationId: ada.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "hi", noticeReason: "turn.failed" } as never);
    store.append({ conversationId: ada.dmId, senderId: "system", senderName: "System", senderRole: "system", text: "old row" });
    (store as unknown as { close?: () => void }).close?.();
    const db = new DatabaseSync(join(dir, readdirSync(dir).find((f) => f.endsWith(".db") && statSync(join(dir, f)).size > 0)!));
    db.prepare("UPDATE messages SET notice_reason='made.up' WHERE text='old row'").run(); db.close();
    store = openSqliteStore(dir, clock, "w");
    const ms = store.messages(ada.dmId, {})!.filter((m) => m.text !== "" && m.senderRole !== "agent");
    expect(ms.map((m) => [m.senderRole, m.noticeReason, m.noticeParams])).toEqual([
      ["system", "turn.failed", { agent: "Ada" }], ["owner", undefined, undefined], ["system", undefined, undefined],
    ]);
  });
});

describe("#183 turn notices over HTTP", () => {
  type M = { senderRole: string; text: string; noticeReason?: string; noticeParams?: Record<string, unknown> };
  it("each failure gets its reason and the agent's name, the English text unchanged, kept across a restart; a signed-out provider too", async () => {
    const dir = tmp();
    const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
    const start = async () => { srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake" }); };
    await start();
    const s = await ownerSession(srv!.url, dir, false);
    const owner = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const ada = (await (await owner("POST", "/api/agents", { name: "Ada", providerId: "fake", model: "m" })).json()) as { id: string; dmId: string };
    const notices = async () => (((await (await owner("GET", `/api/conversations/${ada.dmId}/messages`)).json()) as { messages: M[] }).messages).filter((m) => m.senderRole === "system");
    let n = 0;
    const send = async () => { expect((await owner("POST", `/api/conversations/${ada.dmId}/messages`, { text: `go ${++n}`, clientMessageId: `c${n}` })).status).toBeLessThan(300); await srv!.idle(); };
    const want: Array<[string, string, RegExp]> = [];
    for (const [kind, reason, text] of [["container_down", "turn.container_down", /its container isn't running\. Restart it.*orcie doctor/], ["provider_limit", "turn.provider_limit", /usage limit/], ["host_folder_shared", "turn.host_folder_shared", /same folder.*Nothing was sent/], ["host_not_claude", "turn.host_not_claude", /not running Claude Code any more/], ["transient", "turn.failed", /^Ada could not answer\. Send/], ["stopped_vault", "turn.stopped_vault", /another turn signed in/]] as const) {
      fake.script([{ fail: kind }]); await send();
      const last = (await notices()).at(-1)!;
      expect([kind, last.noticeReason, last.noticeParams]).toEqual([kind, reason, kind === "container_down" ? { agent: "Ada", cause: "not_running" } : kind === "provider_limit" ? { agent: "Ada", provider: "fake" } : { agent: "Ada" }]); // Q80: + provider [automapal-orcie-be-3]
      expect(last.text).toMatch(text);
      want.push([kind, reason, text]);
    }
    fake.login = "missing"; await send();
    const out = (await notices()).at(-1)!;
    // D148: the only provider is signed out, so nothing is signed in: the notice names no provider and says to sign in to one.
    expect([out.noticeReason, out.noticeParams, out.text]).toEqual(["turn.no_provider_signed_in", undefined, "Sign in to an AI provider to start."]);
    await srv!.stop(); await start();
    expect((await notices()).every((m) => typeof m.noticeReason === "string")).toBe(true);
    expect((await notices()).map((m) => m.noticeReason)).toEqual([...want.map((w) => w[1]), "turn.no_provider_signed_in"]);
  });
});

describe("#183 the reason helpers and ports", () => {
  it("failureReason: the Codex ChatGPT model refusal is turn.codex_model_not_supported with the model; anything else has none", () => {
    expect(failureReason(new Error("The 'gpt-x.1' model is not supported when using Codex with a ChatGPT account."))).toEqual({
      reason: "turn.codex_model_not_supported", params: { model: "gpt-x.1" }, text: expect.stringContaining("the 'gpt-x.1' model is not supported"),
    });
    expect(failureReason(new Error("boom"))).toBeUndefined();
  });
  it("#229 failureReason: each connector error code has its own reason in fixed words; Stop and look-alikes have none", () => {
    const want = {
      rate_limited: `its service allows ${CONNECTOR_RATE.calls} calls a minute; try again shortly`,
      login_expired: "sign in to its service again in Settings → Safety",
      bad_reply: "could not read", timeout: "took too long", egress_refused: "not one Orcie may send to",
      unreachable: "could not be reached", service_error: "answered with an error", redirect: "somewhere else",
    } as const;
    for (const [code, words] of Object.entries(want)) {
      const got = failureReason(new ConnectorError(code as keyof typeof want));
      expect(got).toEqual({ reason: `turn.connector_${code}`, params: code === "rate_limited" ? { count: 20 } : {}, text: expect.stringContaining(words) });
      expect(NOTICE_REASONS).toContain(got!.reason);
    }
    // #229 s8: a checked HTTP status goes out as a number param on service_error only; no other code shows it [automapal-orcie-be].
    expect(failureReason(new ConnectorError("service_error", 502))).toEqual({ reason: "turn.connector_service_error_status", params: { status: 502 }, text: expect.stringContaining("(HTTP 502)") });
    expect(NOTICE_REASONS).toContain("turn.connector_service_error_status");
    expect(failureReason(new ConnectorError("service_error", 99))!.reason).toBe("turn.connector_service_error");
    expect(failureReason(new ConnectorError("timeout", 502))!.text).not.toContain("502");
    expect(failureReason(new ConnectorError("stopped"))).toBeUndefined();
    expect(failureReason(Object.assign(new Error("boom"), { code: "rate_limited" }))).toBeUndefined();
    expect(failureReason(Object.assign(new Error("connector x"), { code: "toString" }))).toBeUndefined();
  });
  it("a guest agent that can't answer in a mirror: guest.cannot_answer in the room, guest.owner_cannot_answer in the owner's DM", () => {
    const said: unknown[] = [];
    const h = guestRestricted({ mirror: () => ({ roomName: "Acme" }), agentName: () => "Ada", say: (_c, _t, r) => said.push(r), tellOwner: (_a, _t, r) => said.push(r) });
    h("m", "ada")!.refused();
    expect(said).toEqual([["guest.cannot_answer", { agent: "Ada" }], ["guest.owner_cannot_answer", { agent: "Ada", room: "Acme" }]]);
  });
  it("browser off at start: browser.wrong_profile or browser.start_failed, with the agent", () => {
    const posts: Array<{ noticeReason?: string; noticeParams?: unknown }> = [];
    const store = { agent: () => ({ id: "ada", name: "Ada", dmId: "dm" }) as never, append: (m: never) => { posts.push(m); return { status: "created" } as never; } };
    const off = createBrowserOffNotice({ store, audit: { record: () => undefined } as never, clock: { now: () => new Date(0) } });
    off("ada", { code: "wrong_profile", removal: "removed" }); off("ada", undefined); off("ada", { code: "browser_start_failed", removal: "removed" });
    expect(posts.map((p) => [p.noticeReason, p.noticeParams])).toEqual([["browser.wrong_profile", { agent: "Ada" }], ["browser.start_failed", { agent: "Ada" }]]);
  });
});

// The guard: a notice sent without a reason fails here. Every system line the server writes (an object with senderRole
// "system") names its reason, except the three that are not notices: wake-ups and help resumes are prompts to the agent, and a
// reminder is the agent's own note. Every code in the contract is used somewhere, so none is dead.
describe("#183 guard: no notice without a reason", () => {
  const src = join(__dirname, "..", "..", "src");
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : []; });
  const all = files(src).map((p) => ({ p, s: readFileSync(p, "utf8") }));
  it("every senderRole \"system\" message in src carries noticeReason (or reasonFields), apart from wake, help-resume and reminder", () => {
    const bad: string[] = [];
    for (const { p, s } of all) {
      for (const m of s.matchAll(/senderRole: "system"/g)) {
        const open = s.lastIndexOf("{", m.index); const line = s.slice(open, s.indexOf("\n", m.index + 200));
        if (/senderId: "(wake|help-resume|reminder)"/.test(line)) continue;
        if (/senderRole: "system" \? /.test(s.slice(m.index, m.index + 25))) continue; // a check, not a message
        if (!/noticeReason|reasonFields\(/.test(line) && !/\.\.\.reasonFields\(/.test(s.slice(m.index, m.index + 400))) bad.push(`${p.slice(src.length)}: ${line.slice(0, 120)}`);
      }
    }
    expect(bad).toEqual([]);
  });
  it("every router notice( call names a reason first, and every code in NOTICE_REASONS is used in src", () => {
    const router = all.find((f) => f.p.endsWith("conversation-router.ts"))!.s;
    const calls = [...router.matchAll(/\bnotice\(([\w.!]+), /g)];
    expect(calls.length).toBeGreaterThan(15);
    // The reason comes before the text: a `[code, params]` (or a choice between two) before the first backtick.
    for (const c of calls) { const rest = router.slice(c.index! + c[0].length); expect(rest.slice(0, rest.indexOf("`"))).toMatch(/^\[|\? \[/); }
    const text = all.map((f) => f.s).join("\n");
    expect(NOTICE_REASONS.filter((c) => !text.includes(`"${c}"`))).toEqual([]);
  });
});
