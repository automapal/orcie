// #1364 QA-1 on #1404 [automapal-orcie-be-3]: a re-sign-in to another authorization server (callback with `prev`) writes the new
// grant's tokens into the old auth's vault entries in place. A call still running with the old auth then refreshes against the OLD
// token endpoint and sends it the NEW grant's refresh token.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openServerKey } from "../../src/adapters/server-key.js";
import { openSqliteVault, type VaultStore } from "../../src/adapters/sqlite-vault.js";
import { createMcpOAuth, type OAuthServer } from "../../src/domain/mcp-oauth.js";

const A: OAuthServer = { issuer: "https://as-a.example", authorizationEndpoint: "https://as-a.example/authorize", tokenEndpoint: "https://as-a.example/token" };
const B: OAuthServer = { issuer: "https://as-b.example", authorizationEndpoint: "https://as-b.example/authorize", tokenEndpoint: "https://as-b.example/token" };

let dir: string, keyDir: string, vault: VaultStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-race-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-race-key-"));
  vault = openSqliteVault({ dataDir: dir, workspaceId: "w", serverKey: openServerKey({ dataDir: dir, path: join(keyDir, "server.key") }) });
});
afterEach(() => { vault.close(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

it("a call in flight with the old auth never sends the new grant's refresh token to the old authorization server", async () => {
  const sent: { url: string; form: URLSearchParams }[] = [];
  const fetch = async (url: string, init: { body?: string }) => {
    const form = new URLSearchParams(init.body);
    sent.push({ url, form });
    const who = new URL(url).hostname.split(".")[0]; // as-a / as-b
    return new Response(JSON.stringify({ access_token: `${who}-access-${sent.length}-tok`, refresh_token: `${who}-refresh-${sent.length}-tok`, token_type: "Bearer", expires_in: 3600 }), { status: 200 });
  };
  const o = createMcpOAuth({ fetch: fetch as never, vault, redirectUri: "https://orcie.example/api/mcp-oauth/callback", now: () => 1_000_000 });
  const signIn = (server: OAuthServer, resource: string, prev?: Parameters<typeof o.callback>[0]["prev"]) => {
    const { authorizeUrl } = o.start({ sessionKey: "s", connector: "notes", server, client: { clientId: "c" }, resource });
    return o.callback({ sessionKey: "s", state: new URL(authorizeUrl).searchParams.get("state")!, code: "code", ...(prev ? { prev } : {}) });
  };

  const { auth: authA } = await signIn(A, "https://mcp-a.example/mcp");
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let calls = 0;
  const running = o.withBearer("notes", authA, async () => { if (calls++ === 0) { await gate; throw Object.assign(new Error("refused"), { code: "secret_refused" }); } return "ok"; });

  // Meanwhile the owner signs the connector in again, to another server (PATCH to a new URL, then complete).
  const { auth: authB } = await signIn(B, "https://mcp-b.example/mcp", authA);
  expect(authB.accessEntry).not.toBe(authA.accessEntry); // [automapal-orcie-be] another server: new entries, the old ones removed
  release();
  await running.catch(() => undefined);

  const toA = sent.filter((s) => s.url.startsWith(A.tokenEndpoint) && s.form.get("grant_type") === "refresh_token");
  for (const s of toA) expect(s.form.get("refresh_token")).not.toMatch(/^as-b-/);
});

// [automapal-orcie-be] The same server again: the entries are reused, so a refresh still running for the old grant must not write
// its answer over the new grant's tokens, and its saved() must see that the row moved on.
it("a refresh still running when the owner signs in again to the same server writes nothing", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let n = 0;
  const fetch = async (_url: string, init: { body?: string }) => {
    const form = new URLSearchParams(init.body); n++;
    if (form.get("grant_type") === "refresh_token") await gate;
    return new Response(JSON.stringify({ access_token: `access-${n}-tok`, refresh_token: `refresh-${n}-tok`, token_type: "Bearer", expires_in: 3600 }), { status: 200 });
  };
  const o = createMcpOAuth({ fetch: fetch as never, vault, redirectUri: "https://orcie.example/api/mcp-oauth/callback", now: () => 1_000_000 });
  const signIn = (prev?: Parameters<typeof o.callback>[0]["prev"]) => {
    const { authorizeUrl } = o.start({ sessionKey: "s", connector: "notes", server: A, client: { clientId: "c" }, resource: "https://mcp-a.example/mcp" });
    return o.callback({ sessionKey: "s", state: new URL(authorizeUrl).searchParams.get("state")!, code: "code", ...(prev ? { prev } : {}) });
  };
  const { auth: first } = await signIn();
  const refreshing = o.refresh("notes", first);
  const { auth: second } = await signIn(first);
  expect(second.accessEntry).toBe(first.accessEntry);
  release();
  await expect(refreshing).rejects.toMatchObject({ code: "needs_sign_in" });
  expect(vault.secretFor(second.accessEntry)).toBe("access-3-tok");
  expect(vault.secretFor(second.refreshEntry!)).toBe("refresh-3-tok");
});
