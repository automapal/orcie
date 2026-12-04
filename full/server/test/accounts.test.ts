import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { accounts, cleanName, cleanPicture, safeName, skeleton, mixedScriptWord, SESSION_IDLE_MS } from "../src/accounts.ts";

const mk = () => { let t = 1e12; const db = new DatabaseSync(":memory:"); const a = accounts(db, () => t); return { a, db, adv: (ms: number) => (t += ms) }; };
const g = (sub: string, email: string, v = true) => ({ sub, email, emailVerified: v, name: "N", picture: "" });

test("owner needs ORCIE_OWNER_EMAIL, a verified email, and is bound by sub afterwards", () => {
  const { a } = mk();
  assert.equal(a.upsertGoogle(g("s0", "boss@x.test"), undefined)!.role, "member");               
  assert.equal(a.upsertGoogle(g("s1", "boss@x.test", false), "boss@x.test"), null);            
  const o = a.upsertGoogle(g("s2", "BOSS@x.test"), "boss@x.test")!; assert.equal(o.role, "owner");
  assert.equal(a.upsertGoogle(g("s3", "boss@x.test"), "boss@x.test")!.role, "member");         
  assert.equal(a.upsertGoogle(g("s2", "changed@x.test"), "boss@x.test")!.id, o.id);            
});
test("new users are pending with no grants", () => { const { a } = mk(); const u = a.upsertGoogle(g("u", "u@x.test"), "o@x.test")!; assert.deepEqual([u.status, u.agents, u.rooms], ["pending", [], []]); });
test("sessions: hashed at rest, rotate invalidates the old token, revoke and disable kill them", () => {
  const { a } = mk(); const u = a.upsertGoogle(g("u", "u@x.test"), "o@x.test")!;
  const s = a.createSession(u.id); assert.equal(a.resolve(s.token)!.user.id, u.id);
  const r = a.rotateSession(s.token, { mfaOk: true })!; assert.equal(a.resolve(s.token), null); assert.equal(a.resolve(r.token)!.user.mfaOk, true);
  assert.equal(a.resolve("forged"), null); assert.equal(a.resolve(undefined), null);
  a.disable(u.id); assert.equal(a.resolve(r.token), null);
});
test("idle expiry", () => { const { a, adv } = mk(); const u = a.upsertGoogle(g("u", "u@x.test"), "o@x.test")!; const s = a.createSession(u.id); adv(SESSION_IDLE_MS + 1); assert.equal(a.resolve(s.token), null); });
test("approve sets only explicit fields and never touches the owner", () => {
  const { a } = mk(); const o = a.upsertGoogle(g("o", "o@x.test"), "o@x.test")!; const u = a.upsertGoogle(g("u", "u@x.test"), "o@x.test")!;
  a.approve(u.id, { agents: ["alice"], rooms: ["r1"], readOnly: true, role: "owner" } as any);
  const l = a.load(u.id)!; assert.deepEqual([l.role, l.status, l.readOnly, l.agents, l.rooms], ["member", "approved", true, ["alice"], ["r1"]]);
  a.disable(o.id); assert.equal(a.load(o.id)!.status, "approved");
});
test("audit log is append-only", () => {
  const { a, db } = mk(); a.audit("x", "login.ok");
  assert.throws(() => db.exec("update audit_log set action = 'y'"), /append-only/);
  assert.throws(() => db.exec("delete from audit_log"), /append-only/);
});
test("name and picture sanitising", () => {
  assert.equal(cleanName("Morgan\n[owner]: says"), "Morgan owner says"); assert.equal(cleanName(""), "user");
  assert.equal(cleanPicture("https://lh3.googleusercontent.com/a/x"), "https://lh3.googleusercontent.com/a/x");
  for (const u of ["http://lh3.googleusercontent.com/a", "https://lh3.googleusercontent.com.evil.com/a", "https://evil.com/lh3.googleusercontent.com", "javascript:alert(1)"]) assert.equal(cleanPicture(u), "");
});

test("approve and disable write their own audit rows; the owner can be neither approved-over nor disabled", () => {
  const { a, db } = mk(); const o = a.upsertGoogle(g("o", "o@x.test"), "o@x.test")!; const u = a.upsertGoogle(g("u", "u@x.test"), "o@x.test")!;
  assert.equal(a.approve(u.id, { agents: ["alice"] }), true); assert.equal(a.disable(u.id), true);
  assert.equal(a.disable(o.id), false); assert.equal(a.approve(o.id, {}), false); assert.equal(a.load(o.id)!.status, "approved");
  const acts = (db.prepare("select action from audit_log").all() as any[]).map((r) => r.action); assert.ok(acts.includes("user.approved") && acts.includes("user.disabled"));
  const s = a.createSession(o.id); assert.ok(a.resolve(s.token)); 
});
test("email_verified must be the boolean true: the string 'false' (and 'true') are refused", () => {
  const { a } = mk();
  for (const v of ["false", "true", 1, null, undefined] as any[]) assert.equal(a.upsertGoogle({ sub: "s", email: "x@x.test", emailVerified: v, name: "N" }, "x@x.test"), null, String(v));
  assert.equal(a.upsertGoogle({ sub: "", email: "x@x.test", emailVerified: true, name: "N" }, "x@x.test"), null);
});
test("members cannot take the name of the owner, an agent, user or system (case, width and look-alike folding)", () => {
  assert.equal(safeName("Morgan", ["morgan", "orcie-commander"]), "Morgan (member)"); assert.equal(safeName("ORCIE-COMMANDER", ["orcie-commander"]), "ORCIE-COMMANDER (member)");
  assert.equal(safeName("ｕｓｅｒ"), "ｕｓｅｒ (member)"); assert.equal(safeName("System"), "System (member)"); assert.equal(safeName("Mia", ["morgan"]), "Mia");
  const { a } = mk(); const m = a.upsertGoogle({ ...g("m", "m@x.test"), name: "Morgan" }, "o@x.test", ["Morgan"])!; assert.equal((a as any).name(m.id), "Morgan (member)");
});

test("owner links: single use, expire, hash only, need an owner email (fail closed), bind to google_sub on first login", () => {
  const { a, db, adv } = mk();
  assert.equal(a.createOwnerLink(undefined), null);                                   
  const l = a.createOwnerLink("o@x.test")!; assert.doesNotMatch(JSON.stringify(db.prepare("select * from owner_links").all()), new RegExp(l.token));
  const u = a.redeemOwnerLink(l.token)!; assert.equal(u.role, "owner"); assert.equal(a.redeemOwnerLink(l.token), null); 
  const l2 = a.createOwnerLink("o@x.test", 1000)!; adv(2000); assert.equal(a.redeemOwnerLink(l2.token), null); assert.equal(a.redeemOwnerLink("garbage"), null);
  const o = a.upsertGoogle(g("realsub", "O@x.test"), "o@x.test")!; assert.equal(o.id, u.id);                  
  assert.equal((db.prepare("select count(*) c from users where role = 'owner'").get() as any).c, 1);
  assert.equal(a.upsertGoogle(g("other", "o@x.test"), "o@x.test")!.role, "member");                          
});

test("multi-device: verified sessions coexist; revokeUnverifiedOthers ends only unverified others; a user keeps at most 10 live sessions (oldest end first)", () => {
  const { a, adv } = mk(); const o = a.upsertGoogle(g("s2", "boss@x.test"), "boss@x.test")!;
  const web = a.createSession(o.id, { mfaOk: true }), phone = a.createSession(o.id, { mfaOk: true }), stolen = a.createSession(o.id, { mfaOk: false }), mine = a.createSession(o.id, { mfaOk: true });
  a.revokeUnverifiedOthers(o.id, mine.token);
  assert.ok(a.resolve(web.token)); assert.ok(a.resolve(phone.token)); assert.ok(a.resolve(mine.token)); assert.equal(a.resolve(stolen.token), null);
  const all: string[] = []; for (let i = 0; i < 12; i++) { adv(1000); all.push(a.createSession(o.id, { mfaOk: true }).token); }
  assert.equal(a.resolve(all[11]) !== null, true); assert.equal(a.resolve(all[0]), null, "the oldest ended"); assert.equal(a.resolve(web.token), null, "and so did the oldest of the earlier ones");
  assert.equal(all.filter((t) => a.resolve(t)).length <= 10, true);
});

test("look-alike names: a word that mixes Latin with Cyrillic or Greek is replaced; a copy of a reserved name in look-alike letters is suffixed; real names in one script are untouched", () => {
  const reserved = ["morgan", "ann", "Bob"];
  for (const spoof of ["m\u0456a", "m\u043Ergan", "\u043Ewner", "\u039FWNER", "\u0430nn", "B\u043Eb"]) { assert.equal(mixedScriptWord(spoof), true, spoof); assert.equal(safeName(spoof, reserved), "member (name changed)", spoof); }
  for (const copy of ["\u0455\u0443\u0455\u0442\u0435\u043C", "owner", "OWNER", "\uFF4Fwner", "Morgan", "M\u041ERGAN".replace("\u041E", "o")]) assert.match(safeName(copy, reserved), / \(member\)$/, copy);
  assert.equal(skeleton("\u0455\u0443\u0455\u0442\u0435\u043C"), "system"); assert.equal(skeleton("Zo\u00EB"), "zoe");
  for (const fine of ["Mia", "Zo\u00EB", "\u0412\u043B\u0430\u0434\u0438\u043C\u0438\u0440", "\u674E\u660E", "Anna \u0418\u0432\u0430\u043D\u043E\u0432\u0430", "\u03A3\u03C9\u03BA\u03C1\u03AC\u03C4\u03B7\u03C2", "Jos\u00E9 Garc\u00EDa"]) assert.equal(safeName(fine, reserved), fine, `${fine} is a real name and stays as written`);
});
