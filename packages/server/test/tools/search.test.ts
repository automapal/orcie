// U9 message search (contract search.ts), through the real server: words only, newest first, a snippet that is plain text with
// highlight offsets, paging, and visibility (a member sees nothing until grants exist; an unseen conversation looks like a missing one).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SEARCH_LIMITS, type SearchBody } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir: string; let srv: RunningServer;
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-search-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

type S = { cookie: string; csrf: string };
const login = (): Promise<S> => ownerSession(srv.url, dir, false);
const say = (s: S, text: string, cid = "general") =>
  fetch(`${srv.url}/api/conversations/${cid}/messages`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ text, clientMessageId: `m${Math.random().toString(36).slice(2, 10)}` }) });
const find = async (s: S, q: string, extra = "") => {
  const r = await fetch(`${srv.url}/api/search?q=${encodeURIComponent(q)}${extra}`, { headers: { cookie: s.cookie } });
  return { status: r.status, body: await r.json() as SearchBody & { error?: string } };
};

describe("U9 message search", () => {
  it("finds a message by a word, newest first, with a plain-text snippet and highlight offsets", async () => {
    const s = await login();
    await say(s, "the zebrafish tank is ready"); await say(s, "second zebrafish note");
    const { status, body } = await find(s, "zebrafish");
    expect(status).toBe(200);
    const mine = body.results.filter((h) => h.senderRole === "owner");
    expect(mine.map((h) => h.snippet)).toEqual(["second zebrafish note", "the zebrafish tank is ready"]);
    expect(mine[0]).toMatchObject({ conversationId: "general", senderRole: "owner" });
    for (const h of mine) { for (const [a, b] of h.marks) expect(h.snippet.slice(a, b).toLowerCase()).toBe("zebrafish"); expect(h.marks.length).toBe(1); }
  });

  it("matches all the words, and the last one as a prefix", async () => {
    const s = await login();
    await say(s, "quarterly budget review on friday"); await say(s, "budget only");
    expect((await find(s, "budget review")).body.results.map((h) => h.snippet)).toEqual(["quarterly budget review on friday"]);
    expect((await find(s, "quarterly bud")).body.results.length).toBe(1);
  });

  it("reads the query as plain words: operators, quotes and wildcards have no meaning, and none of them can break the query", async () => {
    const s = await login();
    await say(s, "alpha beta");
    for (const q of ['alpha OR zzz', '"alpha', 'alpha*', 'alpha NEAR(beta)', "alpha' --", "text:alpha", "(alpha", "-alpha", "^alpha"]) {
      const r = await find(s, q);
      expect(r.status, q).toBe(200);
    }
    expect((await find(s, "alpha OR nomatchatall")).body.results.length).toBe(0); // OR is just a word here
    expect((await find(s, "**")).body.results).toEqual([]);
  });

  it("a snippet is the stored text, never markup, and its offsets stay inside it", async () => {
    const s = await login();
    const evil = `<img src=x onerror="alert(1)"> ${"x ".repeat(200)}marker <script>alert(2)</script>`;
    await say(s, evil);
    const h = (await find(s, "marker")).body.results.find((x) => x.senderRole === "owner")!;
    expect(h.snippet.length).toBeLessThanOrEqual(SEARCH_LIMITS.snippetMax);
    expect(evil.includes(h.snippet)).toBe(true); // a verbatim slice of the stored text
    for (const [a, b] of h.marks) { expect(a).toBeGreaterThanOrEqual(0); expect(b).toBeLessThanOrEqual(h.snippet.length); expect(h.snippet.slice(a, b).toLowerCase()).toBe("marker"); }
  });

  it("checks the query: 2 to 200 characters, a whole-number limit between 1 and 50, a numeric cursor", async () => {
    const s = await login();
    expect((await find(s, "a")).status).toBe(400);
    expect((await find(s, "x".repeat(SEARCH_LIMITS.queryMax + 1))).status).toBe(400);
    expect((await fetch(`${srv.url}/api/search`, { headers: { cookie: s.cookie } })).status).toBe(400);
    expect((await find(s, "alpha", "&limit=0")).status).toBe(400);
    expect((await find(s, "alpha", "&limit=51")).status).toBe(400);
    expect((await find(s, "alpha", "&before=abc")).status).toBe(400);
    expect((await fetch(`${srv.url}/api/search?q=alpha`)).status).toBe(401);
  });

  it("pages newest first with a cursor and ends with no cursor", async () => {
    const s = await login();
    for (let i = 1; i <= 5; i++) await say(s, `pagetest number ${i}`);
    const p1 = (await find(s, "pagetest", "&limit=2")).body;
    expect(p1.results.map((h) => h.snippet)).toEqual(["pagetest number 5", "pagetest number 4"]);
    expect(p1.nextBefore).toBeTruthy();
    const p2 = (await find(s, "pagetest", `&limit=2&before=${p1.nextBefore}`)).body;
    expect(p2.results.map((h) => h.snippet)).toEqual(["pagetest number 3", "pagetest number 2"]);
    const p3 = (await find(s, "pagetest", `&limit=2&before=${p2.nextBefore}`)).body;
    expect(p3.results.map((h) => h.snippet)).toEqual(["pagetest number 1"]);
    expect(p3.nextBefore).toBeUndefined();
  });

  it("can be limited to one conversation; an unknown conversation is empty, not an error", async () => {
    const s = await login();
    await say(s, "onlyhere token", "general");
    expect((await find(s, "onlyhere", "&conversationId=general")).body.results.length).toBe(1);
    expect((await find(s, "onlyhere", "&conversationId=dm-echo")).body.results).toEqual([]);
    expect((await find(s, "onlyhere", "&conversationId=no-such-room")).body.results).toEqual([]);
  });

  it("a reply carries its parentSeq so the page can open the thread", async () => {
    const s = await login();
    const p = await (await say(s, "thread parent")).json() as { message?: { seq: number }; seq?: number };
    const parent = p.message?.seq ?? p.seq!;
    await fetch(`${srv.url}/api/conversations/general/messages`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, body: JSON.stringify({ text: "replyword here", clientMessageId: "r1", parentSeq: parent }) });
    const h = (await find(s, "replyword")).body.results.find((x) => x.senderRole === "owner")!;
    expect(h.parentSeq).toBe(parent);
  });

  it("an index made on an existing database is filled from the messages already there", async () => {
    const s = await login();
    await say(s, "oldmessage survives");
    await srv.stop();
    const { DatabaseSync } = (await import("node:module")).createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.exec("DROP TRIGGER messages_fts_insert; DROP TABLE messages_fts;"); // a database from before search
    db.close();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const s2 = await ownerSession(srv.url, dir, false);
    expect((await find(s2, "oldmessage")).body.results.some((h) => h.snippet.includes("oldmessage survives"))).toBe(true);
  });
});

describe("U9 search visibility (the store, with a caller standing in for a member until L2.3 gives members sessions)", () => {
  it("never returns a hit from a conversation the caller cannot see, and counts only what it can", () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-search-vis-"));
    const clock = { now: () => new Date(Date.UTC(2026, 11, 5, 12, 0, 0)) };
    const store = openSqliteStore(d, clock, "w");
    try {
      store.append({ conversationId: "general", senderId: "owner", senderName: "Owner", senderRole: "owner", text: "visibleword in the room" });
      store.append({ conversationId: "dm-echo", senderId: "owner", senderName: "Owner", senderRole: "owner", text: "visibleword in a private chat", tainted: true });
      const all = store.search("visibleword", { limit: 20, showTaint: true, canSee: () => true });
      expect(all.results.map((h) => h.conversationId).sort()).toEqual(["dm-echo", "general"]);
      expect(all.results.find((h) => h.conversationId === "dm-echo")?.tainted).toBe(true);
      const some = store.search("visibleword", { limit: 20, showTaint: false, canSee: (c) => c === "general" });
      expect(some.results.map((h) => h.conversationId)).toEqual(["general"]);
      expect("tainted" in some.results[0]!).toBe(false);
      expect(store.search("visibleword", { limit: 20, showTaint: false, canSee: () => false })).toEqual({ results: [] });
      // a cap of 1 with a hidden conversation between: the page is full of visible hits only, and the cursor still reaches the rest
      const p1 = store.search("visibleword", { limit: 1, showTaint: false, canSee: (c) => c === "general" });
      expect(p1.results.length).toBe(1);
      expect(p1.nextBefore).toBeUndefined();
    } finally { store.close(); rmSync(d, { recursive: true, force: true }); }
  });
});
