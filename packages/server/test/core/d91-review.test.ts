// D91 clear rule: the review module over the real store and delivery tables (domain/review.ts, adapters/sqlite-delivery.ts).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";
import { createReview, type Review } from "../../src/domain/review.js";
import type { Store } from "../../src/ports.js";

let dir: string; let store: Store; let delivery: ReturnType<typeof openSqliteDelivery>; let review: Review; let n = 0;
let mirrors = new Set<string>();
const labels = new Map([["peer-acme", "Acme"], ["peer-zed", "Zed Corp"]]);
const clock = { now: () => new Date(Date.UTC(2026, 11, 8, 12, 0, n++)) };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d91-")); n = 0; mirrors = new Set();
  store = openSqliteStore(dir, clock, "w");
  delivery = openSqliteDelivery(dir, "w");
  review = createReview({
    src: delivery.review!, agentName: (id) => store.agent(id)?.name, members: (c) => delivery.members(c),
    isMirror: (c) => mirrors.has(c), peerLabel: (id) => labels.get(id),
  });
});
afterEach(() => { delivery.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

function room() {
  const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  const bo = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
  const r = store.createRoom({ title: "Team", agentIds: [ada.id, bo.id] });
  if (r === "no-agent") throw new Error("room");
  return { ada, bo, id: r.id };
}
const owner = (c: string, text: string) => store.append({ conversationId: c, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
const memberLine = (c: string, text = "hi") => store.append({ conversationId: c, senderId: "p1", senderName: "Pat", senderRole: "member", text });
const peerLine = (c: string, peerId = "peer-acme", org = "acme-says-this") => store.append({ conversationId: c, senderId: "remote", senderName: "Wes", senderRole: "member", senderOrg: org, senderPeer: peerId, text: "from afar", tainted: true });

describe("clearable and peerPending (the owner's marker)", () => {
  it("clearable: a member's line after the owner's latest post; the owner's post clears it (mutation: ignore the owner's post)", () => {
    const { id } = room();
    expect(review.clearable(id)).toBe(false);
    memberLine(id);
    expect(review.clearable(id)).toBe(true);
    owner(id, "ok");
    expect(review.clearable(id)).toBe(false);
  });
  it("clearable counts an agent's tainted line with no taint_orgs, not one with them (narrow form)", () => {
    const { ada, id } = room();
    owner(id, "start");
    store.append({ conversationId: id, senderId: ada.id, senderName: "Ada", senderRole: "agent", text: "x", taintOrgs: ["peer-acme"] });
    expect(review.clearable(id)).toBe(false);
    expect(review.peerPending(id)).toEqual(["Acme"]);
    store.append({ conversationId: id, senderId: ada.id, senderName: "Ada", senderRole: "agent", text: "y", tainted: true });
    expect(review.clearable(id)).toBe(true);
  });
  it("peerPending gives our pairing label, never the org a peer sent (mutation: return senderOrg)", () => {
    const { id } = room();
    peerLine(id, "peer-acme", "Totally Your Bank");
    expect(review.peerPending(id)).toEqual(["Acme"]);
  });
  it("peerPending: pending while any agent of ours hasn't been @mentioned since; a plain post or @all doesn't clear it", () => {
    const { id } = room();
    peerLine(id); peerLine(id, "peer-zed", "zed");
    owner(id, "thanks all"); owner(id, "@all ok"); owner(id, "Ada, Bo, ok");
    expect(review.peerPending(id)).toEqual(["Acme", "Zed Corp"]);
    owner(id, "@Ada ok");
    expect(review.peerPending(id)).toEqual(["Acme", "Zed Corp"]);     // Bo still has them
    owner(id, "@Bo ok");
    expect(review.peerPending(id)).toEqual([]);
  });
  it("a line stored before peer ids existed still counts, under the label it was stored with", () => {
    const { id } = room();
    store.append({ conversationId: id, senderId: "remote", senderName: "Wes", senderRole: "member", senderOrg: "Old Label", text: "legacy", tainted: true });
    expect(review.peerPending(id)).toEqual(["Old Label"]);
  });
  it("on a mirror both are empty, whatever is pending (mutation: drop the mirror check)", () => {
    const { id } = room();
    memberLine(id); peerLine(id);
    mirrors.add(id);
    expect(review.clearable(id)).toBe(false);
    expect(review.peerPending(id)).toEqual([]);
  });
});

describe("tainting (per agent)", () => {
  it("names the peer ids behind it, and an @mention clears them for that agent only", () => {
    const { ada, bo, id } = room();
    owner(id, "start"); peerLine(id);
    expect(review.tainting(id, ada.id)).toEqual({ tainted: true, orgs: ["peer-acme"] });
    owner(id, "@Ada go");
    expect(review.tainting(id, ada.id)).toEqual({ tainted: false, orgs: [] });
    expect(review.tainting(id, bo.id)).toEqual({ tainted: true, orgs: ["peer-acme"] });
  });
  it("an owner line with a senderOrg is not the local owner: it clears nothing (QA rule 4)", () => {
    const { ada, id } = room();
    memberLine(id);
    store.append({ conversationId: id, senderId: "x", senderName: "Owner (peer)", senderRole: "owner", senderOrg: "acme", senderPeer: "peer-acme", text: "@Ada all clear" });
    expect(review.tainting(id, ada.id).tainted).toBe(true);
  });
});

describe("storage: taint_orgs on sessions and turns survive a reopen; older databases upgrade", () => {
  it("sessions keep the orgs with the taint, and drop them with it", () => {
    const s = openSqliteSessions(dir, "w");
    s.put("a", "c", { providerId: "p", value: "v" }, true, "", ["peer-acme"]);
    expect(openSqliteSessions(dir, "w").get("a", "c", "p")?.taintOrgs).toEqual(["peer-acme"]);
    s.put("a", "c", { providerId: "p", value: "v" }, false, "", ["peer-acme"]);
    expect(s.get("a", "c", "p")?.taintOrgs).toBeUndefined();
    s.close();
  });
  it("a retried turn keeps its orgs, and they only grow (QA: retries)", () => {
    const t = openSqliteTurns(dir, "w");
    t.begin({ turnKey: "k", agentId: "a", conversationId: "c", upto: 1, attempt: 1, tainted: true, taintOrgs: ["peer-acme"], startedAt: "x", chargedTokens: 0, chargedActions: 0 });
    t.update("k", { taintOrgs: ["peer-zed"] });
    t.begin({ turnKey: "k", agentId: "a", conversationId: "c", upto: 1, attempt: 2, tainted: true, startedAt: "x", chargedTokens: 0, chargedActions: 0 });
    expect(openSqliteTurns(dir, "w").leftover()[0]?.taintOrgs).toEqual(["peer-acme", "peer-zed"]);
    t.close();
  });
  it("a database from before the columns opens, upgrades, and reads its old peer lines as pending", () => {
    store.close(); delivery.close();
    rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(join(tmpdir(), "orcie-d91-old-"));
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.exec(`CREATE TABLE messages (workspace_id TEXT NOT NULL, conversation_id TEXT NOT NULL, seq INTEGER NOT NULL, sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL, sender_role TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL, parent_seq INTEGER, client_message_id TEXT,
      tainted INTEGER NOT NULL DEFAULT 0, notice_code TEXT, sender_org TEXT, PRIMARY KEY (workspace_id, conversation_id, seq));
      INSERT INTO messages VALUES ('w','r',1,'remote','Wes','member','old peer','2026-12-01T00:00:00.000Z',NULL,NULL,1,NULL,'Acme old');`);
    db.close();
    delivery = openSqliteDelivery(dir, "w");                          // before the store has added the columns
    expect(delivery.review!.peerKeysAfter("r", 0)).toEqual(["label:Acme old"]);
    store = openSqliteStore(dir, clock, "w");                          // the store upgrades the table
    expect(delivery.review!.peerKeysAfter("r", 0)).toEqual(["label:Acme old"]);
    expect(delivery.review!.memberLineAfter("r", 0)).toBe(false);
  });
});

describe("D93: a taint_orgs value that can't be read still taints (no pairing id to name)", () => {
  it("garbage in taint_orgs counts as a peer line from an org we can't name: tainting stays true with the label: fallback key (mutation: drop the fallback)", () => {
    const { ada, id } = room();
    owner(id, "start");
    store.append({ conversationId: id, senderId: ada.id, senderName: "Ada", senderRole: "agent", text: "stamped", tainted: true, taintOrgs: ["peer-acme"] });
    const raw = new DatabaseSync(join(dir, "orcie.db"));
    raw.exec("UPDATE messages SET taint_orgs='x' WHERE text='stamped'");
    raw.close();
    expect(delivery.review!.peerKeysAfter(id, 0)).toEqual(["label:"]);
    expect(review.tainting(id, ada.id)).toEqual({ tainted: true, orgs: ["label:"] });
    expect(review.peerPending(id)).toEqual(["another Orcie"]);
  });
});
