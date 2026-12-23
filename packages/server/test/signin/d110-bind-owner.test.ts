// D110 (QA on 9b4b7cce): the owner's bind and the takeover of their own earlier request are one step. A refusal or a failure
// leaves both people as they were: never a request removed without the bind, never two people on one Google account.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSqlitePeople, OWNER_ID, type PeopleStore } from "../../src/adapters/sqlite-people.js";

let dir = ""; let p: PeopleStore | undefined;
afterEach(() => { p?.close(); p = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const open = () => { dir = mkdtempSync(join(tmpdir(), "orcie-d110-")); p = openSqlitePeople(dir, "default", new Date()); return p; };
const visitor = (s: PeopleStore, sub = "g-1") => s.create({ displayName: "Visitor", email: "me@example.com", googleSub: sub }, new Date());

describe("D110 people.bindOwner", () => {
  it("binds the owner when nobody else holds the account", () => {
    const s = open();
    expect(s.bindOwner("g-1", "me@example.com")).toEqual({ ok: true });
    expect(s.get(OWNER_ID)).toMatchObject({ googleSub: "g-1", email: "me@example.com" });
    expect(s.bindOwner("g-1", "me@example.com")).toEqual({ ok: true }); // the same account again
  });

  it("takes over a pending or a denied request, with its grants and denial", () => {
    for (const denied of [false, true]) {
      const s = open();
      const v = visitor(s);
      s.markRequested(v.id, new Date());
      if (denied) s.deny(v.id, new Date(Date.now() + 86_400_000));
      expect(s.bindOwner("g-1", "me@example.com")).toEqual({ ok: true, tookOver: v.id });
      expect(s.get(v.id)).toBeUndefined();
      expect(s.denial(v.id, new Date())).toBeUndefined();
      expect(s.bySub("g-1")?.id).toBe(OWNER_ID);
      s.close(); p = undefined; rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a member's or a blocked person's account and changes nothing", () => {
    for (const [state, code] of [["approved", "google_account_is_member"], ["disabled", "google_account_disabled"]] as const) {
      const s = open();
      const v = visitor(s);
      s.setState(v.id, state, new Date());
      expect(s.bindOwner("g-1", "me@example.com")).toEqual({ ok: false, code });
      expect(s.get(v.id)).toMatchObject({ state, googleSub: "g-1" });
      expect(s.get(OWNER_ID)!.googleSub).toBeNull();
      s.close(); p = undefined; rmSync(dir, { recursive: true, force: true });
    }
  });
});
