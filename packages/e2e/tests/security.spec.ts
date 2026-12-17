import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type { MessageView } from "@orcie/contract";
import { CSRF, DENIED, ECHO_DM, PORT, isHtml, raw, requireEnv, serviceToken, signInAsOwner } from "./helpers";

requireEnv("security-exposure", !Object.values(os.networkInterfaces()).flat().some((i) => i && !i.internal && i.family === "IPv4"), "no non-loopback IPv4 interface on this machine");

// Spec 04 (default deny, request protection, sign-in), 09 5b (status, CSP) and 10 scenarios 10, 16 and 18
// as black-box checks. Everything here talks HTTP to a running server and assumes nothing about its code.

test.describe("exposure", () => {
  test("the server answers on loopback only", async ({ request }) => {
    const external = Object.values(os.networkInterfaces())
      .flat()
      .find((i) => i && !i.internal && i.family === "IPv4");
    test.skip(!external, "no non-loopback IPv4 interface on this machine");
    const outcome = await request
      .get(`http://${external!.address}:${PORT}/api/health`, { timeout: 3000 })
      .then(() => "answered")
      .catch(() => "no answer");
    expect(outcome).toBe("no answer");
  });

  test("health carries no data", async () => {
    const r = await raw("GET", "/api/health");
    expect(r.status).toBe(200);
    expect(r.body).not.toMatch(/version|build|person|conversation/i);
  });
});

test.describe("default deny", () => {
  test("unregistered routes never answer 200 or HTML, and dot-segment paths do not reach another route", async () => {
    for (const path of ["/api/does-not-exist", "/api/conversations/%2e%2e", "/api/conversations/../session", "/api/%2e%2e/session", "/api/conversations/a%2fb"]) {
      const r = await raw("GET", path);
      expect(DENIED, path).toContain(r.status);
      expect(isHtml(r), path).toBe(false);
    }
  });

  test("with a valid session, dot-segment paths still do not reach another route (policy path = dispatch path)", async ({ request }) => {
    await signInAsOwner(request);
    const cookie = (await request.storageState()).cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    for (const path of ["/api/conversations/../session", "/api/conversations/%2e%2e/session", "/api/conversations/x/../../session", "/api/conversations/dm-echo/../../conversations", "/api/%2e%2e/session"]) {
      // Sent exactly as written: a client library would tidy the dot segments away.
      const r = await raw("GET", path, { cookie });
      expect(r.status, path).not.toBe(200);
      expect(isHtml(r), path).toBe(false);
    }
  });

  test("an unknown, a garbage and a missing session look the same", async () => {
    const none = await raw("GET", "/api/session");
    const garbage = await raw("GET", "/api/session", { cookie: "session=not-a-real-token; sid=abc" });
    expect(none.status).toBe(401);
    expect(garbage.status).toBe(none.status);
    expect(garbage.body).toBe(none.body);
    expect(none.body).toBe("");
  });

  test("a signed-out request cannot read a conversation, search or events", async () => {
    for (const path of [`/api/conversations/${ECHO_DM}`, `/api/conversations/${ECHO_DM}/messages`, "/api/conversations", "/api/search?q=echo", "/api/events"]) {
      const r = await raw("GET", path);
      expect(r.status, path).toBe(401);
    }
  });
});

test.describe("status route (09 5b)", () => {
  test("a local request with the service token gets version, build and twoStep and nothing else; without it, 401 (D121 head 3)", async () => {
    expect((await raw("GET", "/api/status")).status).toBe(401);
    const r = await raw("GET", "/api/status", { authorization: `Bearer ${serviceToken()}` });
    expect(r.status).toBe(200);
    expect(Object.keys(JSON.parse(r.body)).sort()).toEqual(["build", "twoStep", "version"]);
  });

  test("a forwarded, a tunnel-header or a public-Host request is not treated as local (scenario 18)", async () => {
    const cases: Record<string, Record<string, string>> = {
      forwarded: { "x-forwarded-for": "203.0.113.9" },
      "forwarded header": { forwarded: "for=203.0.113.9" },
      "tunnel header": { "cf-connecting-ip": "203.0.113.9" },
      "public host": { host: "chat.example.org" },
    };
    for (const [name, headers] of Object.entries(cases)) {
      const r = await raw("GET", "/api/status", { ...headers, authorization: `Bearer ${serviceToken()}` });
      expect([...DENIED, 421], name).toContain(r.status); // 421: Host refused outright
      expect(r.body, name).not.toMatch(/"version"|"build"/);
    }
  });
});

test.describe("test-only sign-in", () => {
  test("is refused for a request that is not local", async () => {
    const r = await raw("POST", "/api/test/login", { "x-forwarded-for": "203.0.113.9" }, JSON.stringify({ as: "owner" }));
    expect(DENIED).toContain(r.status);
    expect(r.headers["set-cookie"]).toBeUndefined();
  });
});

test.describe("test-only sign-in secret (D31)", () => {
  test("a local request without the one-time secret never gets a session", async () => {
    const body = JSON.stringify({ as: "owner" });
    for (const headers of [{}, { authorization: "Bearer wrong" }, { host: "localhost:" + PORT }] as Array<Record<string, string>>) {
      const r = await raw("POST", "/api/test/login", headers, body);
      expect(DENIED, JSON.stringify(headers)).toContain(r.status);
      expect(r.headers["set-cookie"]).toBeUndefined();
    }
  });
});

test.describe("sign-in surfaces (04 section 1, D29)", () => {
  test("test login refuses a foreign Origin and a non-JSON content type (no login CSRF)", async () => {
    const body = JSON.stringify({ as: "owner" });
    const foreign = await raw("POST", "/api/test/login", { origin: "https://evil.example", authorization: `Bearer ${serviceToken()}` }, body);
    expect(DENIED, "foreign origin").toContain(foreign.status);
    expect(foreign.headers["set-cookie"], "foreign origin").toBeUndefined();
    const plain = await raw("POST", "/api/test/login", { "content-type": "text/plain", authorization: `Bearer ${serviceToken()}` }, body);
    expect([...DENIED, 400, 415], "text/plain").toContain(plain.status);
    expect(plain.headers["set-cookie"], "text/plain").toBeUndefined();
  });

  test("the session cookie is HttpOnly, SameSite=Strict and path-scoped", async () => {
    const r = await raw("POST", "/api/test/login", { authorization: `Bearer ${serviceToken()}` }, JSON.stringify({ as: "owner" }));
    expect(r.status).toBe(200);
    const cookie = String([r.headers["set-cookie"]].flat().join(";"));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\//);
  });

  test("the one-time sign-in link: a missing, wrong or malformed token all look the same and set no cookie", async () => {
    const responses = [];
    for (const q of ["", "?token=", "?token=nope", "?token=" + "a".repeat(2000), "?token[]=x"]) {
      responses.push(await raw("GET", "/api/local-signin" + q));
    }
    for (const r of responses) {
      expect(r.status).toBe(401);
      expect(r.headers["set-cookie"]).toBeUndefined();
      expect(r.body).toBe(responses[0]!.body);
    }
  });

  test("the one-time sign-in link is refused for a non-local request even with a token", async () => {
    const r = await raw("GET", "/api/local-signin?token=anything", { "x-forwarded-for": "203.0.113.9" });
    expect(r.status).toBe(401);
    expect(r.headers["set-cookie"]).toBeUndefined();
  });

  test("minting a link needs the service token and a local request; a link works once and redirects without the token", async () => {
    const dir = process.env.ORCIE_DATA_DIR ?? ".data/e2e";
    const tokenFile = path.resolve(__dirname, "../../..", dir, "service-token");
    const token = fs.readFileSync(tokenFile, "utf8").trim();
    expect(fs.statSync(tokenFile).mode & 0o777, "service token file mode").toBe(0o600);

    for (const [name, headers] of Object.entries({ none: {}, wrong: { authorization: "Bearer nope" }, "wrong scheme": { authorization: `Basic ${token}` }, forwarded: { authorization: `Bearer ${token}`, "x-forwarded-for": "203.0.113.9" } })) {
      const r = await raw("POST", "/api/local-signin/new", headers as Record<string, string>);
      expect(r.status, name).toBe(401);
      expect(r.body, name).not.toContain("link");
    }

    const minted = await raw("POST", "/api/local-signin/new", { authorization: `Bearer ${token}` });
    expect(minted.status).toBe(200);
    const link = new URL(JSON.parse(minted.body).link as string);
    const tokenQuery = link.search;
    const first = await raw("GET", link.pathname + tokenQuery);
    expect(first.status).toBe(303);
    expect(first.headers.location).toBe("/");
    expect(String(first.headers.location)).not.toContain("token");
    expect(String([first.headers["set-cookie"]].flat().join(";"))).toMatch(/HttpOnly/i);
    const second = await raw("GET", link.pathname + tokenQuery);
    expect(second.status).toBe(401);
    expect(second.headers["set-cookie"]).toBeUndefined();
  });
});

test.describe("request protection (04 section 4) and closed bodies (scenario 10)", () => {
  test("a write needs the anti-forgery token, a matching Origin and a closed body", async ({ request }) => {
    const session = await signInAsOwner(request);
    const url = `/api/conversations/${ECHO_DM}/messages`;
    const body = (extra: object = {}) => ({ text: "hello", clientMessageId: `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, ...extra });

    expect((await request.post(url, { data: body() })).status(), "no token").toBe(403);
    expect((await request.post(url, { data: body(), headers: { [CSRF]: "wrong" } })).status(), "wrong token").toBe(403);
    expect((await request.post(url, { data: body(), headers: { [CSRF]: session.csrfToken, origin: "https://evil.example" } })).status(), "foreign origin").toBe(403);
    for (const extra of [{ sender: "someone" }, { senderId: "x" }, { role: "owner" }, { tainted: false }, { seq: 1 }, { createdAt: "2020-01-01T00:00:00Z" }, { surprise: 1 }]) {
      const r = await request.post(url, { data: body(extra), headers: { [CSRF]: session.csrfToken } });
      expect(r.status(), JSON.stringify(extra)).toBe(400);
    }
  });

  test("a retry with the same clientMessageId returns the same message and stores nothing new", async ({ request }) => {
    const session = await signInAsOwner(request);
    const url = `/api/conversations/${ECHO_DM}/messages`;
    const data = { text: `retry ${Date.now()}`, clientMessageId: `retry-${Date.now()}` };
    const first = await request.post(url, { data, headers: { [CSRF]: session.csrfToken } });
    const second = await request.post(url, { data, headers: { [CSRF]: session.csrfToken } });
    expect(first.ok() && second.ok()).toBe(true);
    const unwrap = (j: { message?: MessageView } & Partial<MessageView>) => (j.message ?? j) as MessageView;
    const a = unwrap(await first.json());
    const b = unwrap(await second.json());
    expect(b.seq).toBe(a.seq);
    expect(a.senderRole).toBe("owner");
  });

  test("ids outside the contract pattern look the same as an unknown conversation", async ({ request }) => {
    await signInAsOwner(request);
    const unknown = await request.get("/api/conversations/never-existed-1");
    const odd = await request.get("/api/conversations/" + encodeURIComponent("bad id!"));
    expect(unknown.status()).toBe(404);
    expect(odd.status()).toBe(unknown.status());
    expect(await odd.text()).toBe(await unknown.text());
  });
});

test.describe("response headers", () => {
  test("the shell has a strict CSP, no CORS, and the usual hardening headers", async () => {
    const shell = await raw("GET", "/");
    const csp = String(shell.headers["content-security-policy"] ?? "");
    for (const part of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'"]) {
      expect(csp, part).toContain(part);
    }
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|\sdata:|\sblob:|\*/);
    expect(shell.headers["x-content-type-options"]).toBe("nosniff");
    const api = await raw("GET", "/api/health", { origin: "https://evil.example" });
    expect(api.headers["access-control-allow-origin"]).toBeUndefined();
  });

  test("an unknown path under the API prefix never returns the web shell", async () => {
    const r = await raw("GET", "/api/anything/at/all");
    expect(isHtml(r)).toBe(false);
  });
});
