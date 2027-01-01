import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { raw, signInAsOwner } from "./helpers";

// Time-dependent rules through the test clock (POST /api/test/clock): link expiry (10 minutes),
// session idle limit (14 days) and absolute limit (30 days). The clock only moves forward, so this
// file runs last (alphabetical order) and every test uses its own session.

const DAY = 24 * 60 * 60 * 1000;
const serviceToken = () => fs.readFileSync(path.resolve(__dirname, "../../..", process.env.ORCIE_DATA_DIR ?? ".data/e2e", "service-token"), "utf8").trim();
const auth = () => ({ authorization: `Bearer ${serviceToken()}` });
const advance = async (ms: number) => {
  const r = await raw("POST", "/api/test/clock", auth(), JSON.stringify({ advanceMs: ms }));
  expect(r.status, "clock advance").toBe(200);
};
const mintLink = async () => {
  const r = await raw("POST", "/api/local-signin/new", auth());
  expect(r.status).toBe(200);
  const u = new URL(JSON.parse(r.body).link as string);
  return u.pathname + u.search;
};

test("the clock route is closed: negative, fractional, huge, extra-field and unauthenticated requests are refused", async () => {
  const bad: unknown[] = [{ advanceMs: -1 }, { advanceMs: 1.5 }, { advanceMs: "5" }, { advanceMs: null }, { advanceMs: 367 * DAY }, { advanceMs: 1, extra: true }, {}];
  for (const b of bad) {
    const r = await raw("POST", "/api/test/clock", auth(), JSON.stringify(b));
    expect(r.status, JSON.stringify(b)).toBe(400);
  }
  expect((await raw("POST", "/api/test/clock", {}, JSON.stringify({ advanceMs: 0 }))).status, "no token").toBe(401);
  expect((await raw("POST", "/api/test/clock", { ...auth(), "x-forwarded-for": "203.0.113.9" }, JSON.stringify({ advanceMs: 0 }))).status, "forwarded").toBe(401);
});

test("a sign-in link expires after ten minutes, and a fresh one still works", async () => {
  const stale = await mintLink();
  await advance(11 * 60 * 1000);
  const r = await raw("GET", stale);
  expect(r.status).toBe(401);
  expect(r.headers["set-cookie"]).toBeUndefined();
  const fresh = await mintLink();
  expect((await raw("GET", fresh)).status).toBe(303);
});

test("a session ends after 14 idle days, and use resets the idle timer", async ({ request }) => {
  await signInAsOwner(request);
  const cookie = () => request.storageState().then((s) => s.cookies.map((c) => `${c.name}=${c.value}`).join("; "));
  const alive = async () => (await raw("GET", "/api/session", { cookie: await cookie() })).status;
  await advance(13 * DAY);
  expect(await alive(), "day 13").toBe(200);
  await advance(13 * DAY);
  expect(await alive(), "day 26, idle 13").toBe(200);
  await advance(15 * DAY);
  const gone = await raw("GET", "/api/session", { cookie: await cookie() });
  expect(gone.status, "idle 15 days").toBe(401);
  // #1660 §6 (#1875): an expired session now says so (401 session_expired); an unknown one stays a bare 401. [automapal-commander]
  expect(JSON.parse(gone.body), "expired session code").toMatchObject({ code: "session_expired" });
  const unknown = await raw("GET", "/api/session", { cookie: "sid=not-a-real-session" });
  expect(unknown.status, "unknown session").toBe(401);
  expect(unknown.body, "an unknown session names no reason").not.toContain("session_expired");
});

test("a session ends 30 days after sign-in however often it is used", async ({ request }) => {
  await signInAsOwner(request);
  const cookie = () => request.storageState().then((s) => s.cookies.map((c) => `${c.name}=${c.value}`).join("; "));
  const alive = async () => (await raw("GET", "/api/session", { cookie: await cookie() })).status;
  for (const day of [9, 18, 27]) {
    await advance(9 * DAY);
    expect(await alive(), `day ${day}`).toBe(200);
  }
  await advance(4 * DAY);
  expect(await alive(), "day 31, used 4 days ago").toBe(401);
});
