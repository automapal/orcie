// #1364 OAuth sign-in end to end [automapal-orcie-be]: the owner adds an endpoint on Settings → Connectors and signs in with
// OAuth against a fake authorization server and MCP server of the spec's own (RFC 8414 metadata, PKCE S256, an authorization code
// and a refresh grant). The connector's tool is listed, an agent's tool call carries the bearer token (refreshed once it is near
// its expiry), a callback with a state the server never issued lands on ?mcp_oauth=error, Sign in again replaces the tokens, and Forget removes both token entries
// from the vault. The fake runs on 127.0.0.1 under an RFC 2606 `.test` name with a throwaway CA: the server reaches it through
// ORCIE_TEST_MCP_EGRESS (test login only), the browser through a host-resolver rule.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

const HOST = "mcp.e2e.test";
const CLIENT = "orcie-e2e-client";
const NAME = "oauthdemo";

/** A throwaway CA and a certificate for HOST signed by it, in a temp folder removed at the end. */
function throwawayCert(): { dir: string; ca: string; key: string; cert: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-1364-cert-"));
  const run = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
  run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-subj", "/CN=orcie e2e throwaway CA", "-days", "2", "-out", "ca.pem");
  run("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-subj", `/CN=${HOST}`, "-out", "srv.csr");
  fs.writeFileSync(path.join(dir, "ext.cnf"), `subjectAltName=DNS:${HOST}\n`);
  run("x509", "-req", "-in", "srv.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-extfile", "ext.cnf", "-out", "srv.pem");
  const read = (f: string) => fs.readFileSync(path.join(dir, f), "utf8");
  return { dir, ca: read("ca.pem"), key: read("srv.key"), cert: read("srv.pem") };
}

const certs = throwawayCert();
const srv = ownServer("be1364-oauth", { ORCIE_TEST_MCP_EGRESS: JSON.stringify({ hosts: [HOST], ca: certs.ca }), ORCIE_TEST_FAKE_CLAUDE: "1" });

/** What the fake authorization server and MCP server saw. */
const seen = { grants: [] as Array<Record<string, string>>, bearers: [] as string[], authorizes: [] as Array<Record<string, string>> };
const codes = new Map<string, { challenge: string; redirect: string }>();
let issued = 0;
let valid = new Set<string>();
const refreshes = new Set<string>();
let fake: https.Server;
let origin = "";

const b64url = (b: Buffer) => b.toString("base64url");
const json = (res: import("node:http").ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers }); res.end(JSON.stringify(body));
};
const readBody = (req: import("node:http").IncomingMessage) => new Promise<string>((ok) => { let s = ""; req.on("data", (c) => { s += c; }); req.on("end", () => ok(s)); });
const tokens = (expiresIn: number) => {
  issued++;
  const access = `at-${issued}`, refresh = `rt-${issued}`;
  valid = new Set([access]); refreshes.add(refresh);
  return { access_token: access, token_type: "Bearer", expires_in: expiresIn, refresh_token: refresh };
};

async function startFake(): Promise<void> {
  fake = https.createServer({ key: certs.key, cert: certs.cert }, (req, res) => void (async () => {
    const u = new URL(req.url ?? "/", "https://x");
    if (req.method === "GET" && u.pathname === "/.well-known/oauth-authorization-server") {
      return json(res, 200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`,
        response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] });
    }
    if (req.method === "GET" && u.pathname === "/authorize") {
      const q = Object.fromEntries(u.searchParams);
      seen.authorizes.push(q);
      if (q["response_type"] !== "code" || q["client_id"] !== CLIENT || q["code_challenge_method"] !== "S256" || !q["code_challenge"] || !q["state"] || !q["redirect_uri"]) {
        res.writeHead(400); return res.end("bad authorize request");
      }
      const code = `code-${codes.size + 1}`;
      codes.set(code, { challenge: q["code_challenge"], redirect: q["redirect_uri"] });
      const back = new URL(q["redirect_uri"]);
      back.searchParams.set("code", code); back.searchParams.set("state", q["state"]); back.searchParams.set("iss", origin);
      res.writeHead(302, { location: back.toString() }); return res.end();
    }
    if (req.method === "POST" && u.pathname === "/token") {
      const f = Object.fromEntries(new URLSearchParams(await readBody(req)));
      seen.grants.push(f);
      if (f["grant_type"] === "authorization_code") {
        const c = codes.get(f["code"] ?? "");
        codes.delete(f["code"] ?? "");
        // PKCE S256: the verifier must hash to the challenge the authorize step was given.
        if (!c || f["client_id"] !== CLIENT || f["redirect_uri"] !== c.redirect || b64url(createHash("sha256").update(f["code_verifier"] ?? "").digest()) !== c.challenge) {
          return json(res, 400, { error: "invalid_grant" });
        }
        return json(res, 200, tokens(60));
      }
      if (f["grant_type"] === "refresh_token" && refreshes.delete(f["refresh_token"] ?? "")) return json(res, 200, tokens(3600));
      return json(res, 400, { error: "invalid_grant" });
    }
    if (req.method === "POST" && u.pathname === "/mcp") {
      const auth = req.headers.authorization ?? "";
      seen.bearers.push(auth);
      const body = JSON.parse(await readBody(req) || "{}") as { id?: number; method?: string };
      if (!auth.startsWith("Bearer ") || !valid.has(auth.slice(7))) return json(res, 401, { error: "invalid_token" }, { "www-authenticate": "Bearer" });
      if (body.id === undefined) { res.writeHead(202); return res.end(); }
      const h = { "mcp-session-id": "s-1" };
      if (body.method === "initialize") return json(res, 200, { jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake", version: "1" } } }, h);
      if (body.method === "tools/list") return json(res, 200, { jsonrpc: "2.0", id: body.id, result: { tools: [{ name: "search", inputSchema: { type: "object" } }] } }, h);
      if (body.method === "tools/call") return json(res, 200, { jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: "found 3 results" }] } }, h);
      return json(res, 200, { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "no such method" } }, h);
    }
    res.writeHead(404); res.end();
  })());
  await new Promise<void>((ok) => fake.listen(0, "127.0.0.1", ok));
  origin = `https://${HOST}:${(fake.address() as AddressInfo).port}`;
}

interface Turn { seq: number; agentId: string; toolResults?: Array<{ name: string; ok: boolean; out: string }> }
const turns = async () => (JSON.parse((await srv.control("GET", "/api/test/turns")).body) as { turns: Turn[] }).turns;

test.use({ launchOptions: { args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`] }, ignoreHTTPSErrors: true });

test.describe("#1364 OAuth sign-in for a workspace connector", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await startFake(); await srv.setup(); });
  test.afterAll(async () => {
    await srv.teardown();
    await new Promise<void>((ok) => fake.close(() => ok()));
    fs.rmSync(certs.dir, { recursive: true, force: true });
  });

  test("sign in, list tools, call with the bearer (refreshed), a bad state, Sign in again, Forget", async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.goto(`${srv.base()}/settings/connectors`);

    // Settings → Plugins → Add a plugin by address (format MCP, the default) → Sign in with OAuth. [automapal-orcie-fe-3]
    await page.getByTestId("connectors-settings-add").click();
    await page.getByTestId("mcp-endpoint-name").fill(NAME);
    await page.getByTestId("mcp-endpoint-url").fill(`${origin}/mcp`);
    await page.getByTestId("mcp-endpoint-auth-oauth").check();
    await page.getByTestId("mcp-endpoint-client-id").fill(CLIENT);
    await page.getByTestId("mcp-endpoint-save").click();

    // The fake authorization server sends the browser back; the page finishes the sign-in and lists the tool.
    await expect(page.getByTestId("connectors-settings-note")).toContainText(`${NAME} is signed in. Tools: 1.`);
    await expect(page).not.toHaveURL(/mcp_oauth=/);
    const row = page.locator(`[data-testid="connectors-settings-row"][data-name="${NAME}"]`);
    await expect(row).toContainText("Tools: 1");
    await expect(row.getByTestId("connectors-settings-oauth")).toBeVisible();
    // The authorize request carried PKCE S256 and the MCP URL as the resource; the code grant passed the PKCE check.
    expect(seen.authorizes).toHaveLength(1);
    expect(seen.authorizes[0]!["resource"]).toBe(`${origin}/mcp`);
    expect(seen.grants.map((g) => g["grant_type"])).toEqual(["authorization_code"]);
    expect(seen.bearers.length).toBeGreaterThan(0);
    expect(seen.bearers.every((b) => b === "Bearer at-1")).toBe(true);

    const entries = async () => ((await (await request.get("/api/vault")).json()) as { entries: Array<{ service: string }> }).entries
      .map((e) => e.service).filter((s) => s.startsWith(`mcp-oauth.${NAME}.`)).sort();
    expect(await entries()).toEqual([`mcp-oauth.${NAME}.access`, `mcp-oauth.${NAME}.refresh`]);

    // An agent with the tool ticked calls it. The first token was issued for 60 s; 40 s on, inside the 30 s skew, the server
    // refreshes before the call and sends the new token.
    // Connector tools are offered to a Claude Code turn: with ORCIE_TEST_FAKE_CLAUDE the scripted fake answers as Claude.
    expect((await srv.control("POST", "/api/test/provider-login", { signedIn: true })).status).toBe(200);
    const hire = await request.post("/api/agents", { data: { name: "oauthuser", providerId: "claude" }, headers: { [CSRF]: csrf } });
    expect(hire.status(), await hire.text()).toBe(201);
    const agent = (await hire.json()) as { id: string; dmId: string };
    // #1604 [automapal-orcie-be]: search has no annotations, so it is a write tool and would ask the owner; this spec is about OAuth.
    const tick = await request.put(`/api/agents/${agent.id}/mcp-connectors`, { data: { connectors: [{ server: NAME, tools: [{ name: "search", approval: "never" }] }] }, headers: { [CSRF]: csrf } });
    expect(tick.status(), await tick.text()).toBe(200);
    await srv.advance(40_000);
    const before = Math.max(0, ...(await turns()).map((t) => t.seq));
    const callsBefore = seen.bearers.length;
    expect((await srv.control("POST", "/api/test/script", { replies: [{ text: "done", tools: [{ name: `mcp__${NAME}__search`, args: {} }] }] })).status).toBe(200);
    expect((await request.post(`/api/conversations/${agent.dmId}/messages`, { data: { text: "search please", clientMessageId: "oauth-1" }, headers: { [CSRF]: csrf } })).ok()).toBe(true);
    let t: Turn | undefined;
    await expect.poll(async () => { t = (await turns()).find((x) => x.seq > before && x.agentId === agent.id && (x.toolResults?.length ?? 0) === 1); return t !== undefined; }, { timeout: 15_000 }).toBe(true);
    expect(t!.toolResults![0], t!.toolResults![0]!.out).toMatchObject({ name: `mcp__${NAME}__search`, ok: true });
    expect(t!.toolResults![0]!.out).toContain("found 3 results");
    expect(seen.grants.map((g) => g["grant_type"])).toEqual(["authorization_code", "refresh_token"]);
    expect(seen.grants[1]!["refresh_token"]).toBe("rt-1");
    expect(seen.bearers.length).toBeGreaterThan(callsBefore);
    expect(seen.bearers.slice(callsBefore).every((b) => b === "Bearer at-2")).toBe(true);

    // A callback with a state the server never issued: the browser lands on ?mcp_oauth=error and the page says nothing changed.
    const raw = await fetch(`${srv.base()}/api/mcp-oauth/callback?state=${"x".repeat(43)}&code=forged`, { redirect: "manual" });
    expect(raw.status).toBe(302);
    expect(raw.headers.get("location")).toMatch(/\/settings\?mcp_oauth=error$/);
    await page.goto(`${srv.base()}/api/mcp-oauth/callback?state=${"y".repeat(43)}&code=forged`);
    await expect(page.getByText("The sign-in didn't finish, so nothing changed. Try again.")).toBeVisible();
    await expect(row).toContainText("Tools: 1");
    expect(seen.grants).toHaveLength(2);

    // Sign in again on the OAuth row: a new code grant replaces the tokens in the same 2 vault entries, and the next call carries
    // the new token.
    await row.getByTestId("connectors-settings-sign-in").click();
    await expect(row.getByTestId("mcp-endpoint-form")).toHaveAttribute("data-mode", "sign-in");
    await page.getByTestId("mcp-endpoint-client-id").fill(CLIENT);
    await page.getByTestId("mcp-endpoint-save").click();
    await expect(page.getByTestId("connectors-settings-note")).toContainText(`${NAME} is signed in again. Tools: 1.`);
    await expect(page).not.toHaveURL(/mcp_oauth=/);
    expect(seen.authorizes).toHaveLength(2);
    expect(seen.grants.map((g) => g["grant_type"])).toEqual(["authorization_code", "refresh_token", "authorization_code"]);
    expect(await entries()).toEqual([`mcp-oauth.${NAME}.access`, `mcp-oauth.${NAME}.refresh`]);
    const before2 = Math.max(0, ...(await turns()).map((x) => x.seq));
    const callsBefore2 = seen.bearers.length;
    expect((await srv.control("POST", "/api/test/script", { replies: [{ text: "done", tools: [{ name: `mcp__${NAME}__search`, args: {} }] }] })).status).toBe(200);
    expect((await request.post(`/api/conversations/${agent.dmId}/messages`, { data: { text: "search again", clientMessageId: "oauth-2" }, headers: { [CSRF]: csrf } })).ok()).toBe(true);
    let t2: Turn | undefined;
    await expect.poll(async () => { t2 = (await turns()).find((x) => x.seq > before2 && x.agentId === agent.id && (x.toolResults?.length ?? 0) === 1); return t2 !== undefined; }, { timeout: 15_000 }).toBe(true);
    expect(t2!.toolResults![0], t2!.toolResults![0]!.out).toMatchObject({ name: `mcp__${NAME}__search`, ok: true });
    expect(seen.bearers.length).toBeGreaterThan(callsBefore2);
    expect(seen.bearers.slice(callsBefore2).every((b) => b === "Bearer at-3")).toBe(true);

    // Forget removes the connector and both token entries.
    await row.getByTestId("connectors-settings-forget").click();
    await page.getByTestId("connectors-settings-forget-yes").click();
    await expect(row).toHaveCount(0);
    await expect.poll(entries).toEqual([]);
  });
});
