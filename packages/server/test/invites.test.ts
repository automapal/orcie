import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INVITE_TTL_MS, openSqliteInvites, type InviteStore } from "../src/adapters/sqlite-invites.js";

let dir: string; let s: InviteStore;
const t0 = new Date("2026-12-07T10:00:00Z");
const at = (ms: number) => new Date(t0.getTime() + ms);
const g = { role: "viewer" as const, canSend: false, rooms: ["r1"], agents: [] as string[] };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-inv-")); s = openSqliteInvites(dir, "w"); });
afterEach(() => { s.close(); rmSync(dir, { recursive: true, force: true }); });

describe("invites store (D78 part (c))", () => {
  it("creates an open invite that lasts 14 days and lists it", () => {
    const i = s.create("Ann@Example.com", g, t0)!;
    expect(i.email).toBe("ann@example.com");
    expect(Date.parse(i.expiresAt) - Date.parse(i.createdAt)).toBe(INVITE_TTL_MS);
    expect(s.list(t0).map((x) => x.status)).toEqual(["open"]);
  });
  it("refuses a second open invite for the same email, in any letter case", () => {
    s.create("a@x.org", g, t0);
    expect(s.create("A@X.ORG", g, t0)).toBeUndefined();
  });
  it("consume returns the grants once and only for the matching email", () => {
    s.create("a@x.org", g, t0);
    expect(s.consume("other@x.org", "sub1", t0)).toBeUndefined();
    expect(s.consume("A@x.org", "sub1", t0)).toEqual(g);
    expect(s.consume("a@x.org", "sub2", t0)).toBeUndefined(); // single use, and not by another account
    expect(s.list(t0)[0]!.status).toBe("used");
  });
  it("expires at exactly 14 days and one millisecond earlier still works", () => {
    s.create("a@x.org", g, t0);
    expect(s.list(at(INVITE_TTL_MS - 1))[0]!.status).toBe("open");
    expect(s.consume("a@x.org", "s", at(INVITE_TTL_MS))).toBeUndefined();
    expect(s.list(at(INVITE_TTL_MS))[0]!.status).toBe("expired");
    expect(s.consume("a@x.org", "s", at(INVITE_TTL_MS - 1))).toEqual(g);
  });
  it("a deleted invite can't be used, and an expired or used one lets the owner invite the email again", () => {
    const i = s.create("a@x.org", g, t0)!;
    expect(s.delete(i.id)).toBe("deleted");
    expect(s.delete(i.id)).toBe("missing");
    expect(s.consume("a@x.org", "s", t0)).toBeUndefined();
    s.create("b@x.org", g, t0);
    s.consume("b@x.org", "s", t0);
    expect(s.create("b@x.org", g, t0)).toBeDefined();
    expect(s.create("c@x.org", g, t0)).toBeDefined();
    expect(s.create("c@x.org", g, at(INVITE_TTL_MS))).toBeDefined();
  });
  it("binds the invite to the Google sub that used it", () => {
    s.create("a@x.org", g, t0);
    s.consume("A@x.org", "sub-42", t0);
    const db = new (createRequire(import.meta.url)("node:sqlite").DatabaseSync)(join(dir, "orcie.db"));
    expect(db.prepare("SELECT used_by_sub AS s, used_at AS u FROM invites").get()).toEqual({ s: "sub-42", u: t0.toISOString() });
    db.close();
  });
  it("a used invite can't be deleted: its row records who took it", () => {
    const i = s.create("u@x.org", g, t0)!;
    s.consume("u@x.org", "sub-1", t0);
    expect(s.delete(i.id)).toBe("used");
    expect(s.list(t0)[0]!.status).toBe("used");
  });
  it("invites are kept per workspace", () => {
    const other = openSqliteInvites(dir, "w2");
    s.create("a@x.org", g, t0);
    expect(other.list(t0)).toEqual([]);
    expect(other.consume("a@x.org", "s", t0)).toBeUndefined();
    other.close();
  });
});
