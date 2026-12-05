import { test } from "node:test";
import assert from "node:assert/strict";
import { seal, open, redact, checkEntry } from "../src/vault.ts";

test("seal and open round trip, and a different secret cannot open it", () => {
  const s = seal("server-secret", "p@ss w0rd 密碼");
  assert.ok(!s.includes("p@ss"));
  assert.equal(open("server-secret", s), "p@ss w0rd 密碼");
  assert.throws(() => open("other-secret", s));
  assert.notEqual(seal("server-secret", "x"), seal("server-secret", "x")); 
});
test("redact scrubs stored passwords, longest first, ignores very short ones", () => {
  const sec = [{ service: "AWS", secret: "hunter2hunter2" }, { service: "Short", secret: "abc" }, { service: "Other", secret: "hunter2" }];
  assert.equal(redact("login with hunter2hunter2 now", sec), "login with [password:AWS] now");
  assert.equal(redact("abc is fine", sec), "abc is fine");
  assert.equal(redact("x hunter2 y", sec), "x [password:Other] y");
});
test("checkEntry validates input", () => {
  assert.equal(checkEntry({ service: "AWS", account: "a", password: "p" }, true), null);
  assert.match(checkEntry({ service: "", password: "p" }, true)!, /service/);
  assert.match(checkEntry({ service: "AWS" }, true)!, /password/);
  assert.equal(checkEntry({ service: "AWS" }, false), null); 
  assert.match(checkEntry({ service: "AWS", agents: "x" }, false)!, /agents/);
});
test("plus-addressed emails resolve to the base mailbox's entry", async () => {
  const { baseEmail, findEntry } = await import("../src/vault.ts");
  assert.equal(baseEmail("IT+Staging@KonaKai.org"), "it@konakai.org");
  assert.equal(baseEmail("it@konakai.org"), "it@konakai.org");
  const rows = [{ service: "Google Workspace", account: "it@konakai.org" }, { service: "AWS", account: "ops@konakai.org" }];
  assert.equal(findEntry(rows, "it+prod@konakai.org")?.service, "Google Workspace");
  assert.equal(findEntry(rows, "aws")?.service, "AWS");
  assert.equal(findEntry(rows, "it+prod@other.org"), undefined);
});
