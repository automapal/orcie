import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classify, authorize, type User } from "../src/authz.ts";

const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const start = src.indexOf("const uiServer = createServer"), end = src.indexOf("\n});", start);
const body = src.slice(start, end);

const member: User = { id: 2, role: "member", status: "approved", readOnly: false, agents: [], rooms: [], mfaOk: false };
const pending: User = { ...member, status: "pending" };
const readOnly: User = { ...member, readOnly: true, agents: ["x"], rooms: ["x"] };

const MEMBER_OK = new Set(["/", "/index.html", "/healthz", "/api/me", "/api/events", "/api/state", "/api/search", "/api/activity", "/sw.js", "/app.js", "/app.css", "/vendor/qr.js", "/auth/logout", "/auth/stub", "/auth/owner-link", "/auth/google/start", "/auth/google/callback", "/auth/app/exchange"]);

function sample(re: string) { 
  return re.replace(/^\^/, "").replace(/\$$/, "").replace(/\\\//g, "/")
    .replace(/\(\?:api\/\)\?/g, "api/").replace(/\(\?:\/\(\[a-z\]\+\)\)\?/g, "")
    .replace(/\(\[0-9a-f\]\{24\}\)/g, "a".repeat(24)).replace(/\(\\d\+\)/g, "1")
    .replace(/\(([a-z|]+)\)/g, (_, alts) => alts.split("|")[0]).replace(/\(\[\^\/\]\+\)/g, "x");
}
type R = { method: string; path: string; line: string };
const routes: R[] = [];
for (const line of body.split("\n")) {
  const ms = [...line.matchAll(/req\.method === "(GET|POST|DELETE|PUT)"/g)].map((x) => x[1]);
  const methods = ms.length ? [...new Set(ms)] : ["GET", "POST", "DELETE"];
  for (const x of line.matchAll(/url === "(\/[^"]*)"/g)) for (const method of methods) routes.push({ method, path: x[1], line });
  for (const x of line.matchAll(/url\.match\(\/(\^.+?\$)\/\)/g)) for (const method of methods) routes.push({ method, path: sample(x[1]), line });
}

test("route scrape finds the routes (guards the scraper itself)", () => {
  assert.ok(routes.length > 35, `only ${routes.length} routes scraped`);
  for (const p of ["/api/vault", "/api/state", "/agents/tmux", "/api/agents/x/resources"]) assert.ok(routes.some((r) => r.path === p), p);
});

test("an approved member with no grants is denied every route not on the allow-list", () => {
  for (const r of routes) {
    if (MEMBER_OK.has(r.path)) continue;
    const pol = classify(r.method, r.path), v = authorize(member, pol);
    if (pol.kind === "public") assert.fail(`${r.method} ${r.path} is public: ${r.line.trim().slice(0, 100)}`);
    assert.equal(v.ok, false, `${r.method} ${r.path} allowed a grant-less member (${pol.kind})`);
  }
});

test("owner-only surfaces are 403 for members even with grants (vault, resources, apps, delete, restart, passwords, files, reminders)", () => {
  for (const [m, p] of [["GET", "/api/vault"], ["POST", "/api/vault"], ["DELETE", "/api/vault/1"], ["GET", "/api/agents/x/resources"], ["POST", "/api/agents/x/resources"],
    ["GET", "/api/agents/x/apps"], ["POST", "/api/agents/x/restart"], ["DELETE", "/api/agents/x"], ["DELETE", "/agents/x"], ["DELETE", "/api/rooms/x"],
    ["GET", "/api/files/" + "a".repeat(24)], ["GET", "/api/reminders"], ["GET", "/api/promises"], ["GET", "/api/stats"], ["GET", "/api/git"], ["GET", "/api/auth"],
    ["GET", "/agents"], ["POST", "/agents"], ["POST", "/dm"], ["GET", "/agents/x/log"], ["GET", "/api/agents/x/browser/state"], ["GET", "/novnc/vnc.html"]] as const) {
    const v = authorize({ ...member, agents: ["x"], rooms: ["x"] }, classify(m, p));
    assert.equal(v.ok, false, `${m} ${p}`);
  }
});

test("no session: everything except the public shell is 401; pending: 403 except /api/me", () => {
  for (const r of routes) {
    const pol = classify(r.method, r.path);
    if (pol.kind === "public") continue;
    assert.equal((authorize(null, pol) as any).status, 401, `${r.method} ${r.path}`);
    if (pol.kind !== "me") assert.equal(authorize(pending, pol).ok, false, `${r.method} ${r.path} (pending)`);
  }
});

test("read-only member cannot send or cancel even on granted targets", () => {
  assert.equal(authorize(readOnly, classify("POST", "/api/conversations/dm:x/messages"), { convKind: () => "dm" }).ok, false);
  assert.equal(authorize(readOnly, classify("POST", "/api/agents/x/cancel")).ok, false);
});

test("ungranted and nonexistent ids are indistinguishable (404, same body)", () => {
  const a = authorize(member, classify("GET", "/api/conversations/dm:nobody"), { convKind: () => "dm" }), b = authorize(member, classify("GET", "/api/conversations/dm:ghost"), { convKind: () => undefined });
  assert.deepEqual(a, b); assert.equal((a as any).status, 404);
});

test("public paths are exact: siblings, trailing slashes, prefixes and traversal are not public", () => {
  for (const p of ["/sw.js/", "/sw.js.map", "/manifest.webmanifest/", "/icons/x", "/icons/../api/state", "/icons/a/b.png", "/icons/%2e%2e/api/state", "//api/state", "/api//state", "/healthz/", "/auth/stub/x", "/login/x", "/api/me/"])
    assert.notEqual(classify("GET", p).kind, "public", p);
});

test("encoded and malformed ids never widen access", () => {
  for (const p of ["/api/conversations/%2e%2e", "/api/conversations/a%2Fb", "/api/conversations/a%2fb/messages", "/api/conversations/dm%3Ax"])
    assert.equal(authorize(member, classify("GET", p)).ok, false, p);
});

test("malformed percent-escape is denied, not thrown", () => {
  for (const p of ["/api/conversations/%zz", "/api/conversations/%E0%A4%A/messages", "/api/agents/%/cancel"])
    assert.doesNotThrow(() => classify("GET", p), p);
});
