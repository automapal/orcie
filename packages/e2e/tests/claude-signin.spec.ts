import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D59 on the e2e server: Claude is registered when the server runs with test login and no Docker, so the page's pasted-token
// sign-in and sign-out run end to end against the real routes, with the token stored where a real setup keeps it (the data
// folder's credentials, mode 600). No turn can run there: no containers and no agent token, so a Claude agent's turn fails closed
// with a notice. A server of its own, because PUT /api/providers/claude needs an owner who passed 2FA.
const srv = ownServer("qa-claude-signin");
const TOKEN = `sk-ant-oat01-${"Q".repeat(12)}e2eCanary${"z".repeat(12)}`;
const credFile = () => path.join(srv.dataDir(), "credentials", "qa-claude-signin", "provider", "claude");

test.describe("Claude sign-in on the e2e server (D59)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  test("Claude is registered and signed out at start; a pasted token signs it in, stored only in the data folder, never echoed", async () => {
    const { request, csrf } = await srv.owner();
    const claude = async () => ((await (await request.get("/api/providers")).json()) as { providers: Array<{ id: string; signedIn: boolean }> }).providers.find((p) => p.id === "claude");
    expect(await claude()).toMatchObject({ id: "claude", signedIn: false });
    expect(fs.existsSync(credFile())).toBe(false);

    const bad = await request.put("/api/providers/claude", { data: { token: "not-a-token" }, headers: { [CSRF]: csrf } });
    expect([bad.status(), (await bad.json()).code]).toEqual([400, "token_invalid"]);
    expect(fs.existsSync(credFile())).toBe(false);
    expect((await request.put("/api/providers/claude", { data: { token: TOKEN } })).status(), "no CSRF token").toBe(403);

    // Pasted the way a terminal copy often arrives: wrapped over lines with spaces; the server cleans it before the check.
    const put = await request.put("/api/providers/claude", { data: { token: `  ${TOKEN.slice(0, 20)}\n${TOKEN.slice(20)}  ` }, headers: { [CSRF]: csrf } });
    expect(put.status()).toBe(204);
    expect(await put.text()).toBe("");
    expect(await claude()).toMatchObject({ id: "claude", signedIn: true });
    expect(fs.readFileSync(credFile(), "utf8").trim()).toBe(TOKEN);
    expect(fs.statSync(credFile()).mode & 0o777).toBe(0o600);

    const audit = JSON.stringify(await (await request.get("/api/audit?kind=provider.")).json());
    expect(audit).toContain("provider.signed_in");
    expect(audit).not.toContain("e2eCanary");
    expect(JSON.stringify(await (await request.get("/api/providers")).json())).not.toContain("e2eCanary");
  });

  test("no turn runs: a Claude agent's message gets a notice, and nothing is sent anywhere", async () => {
    const { request, csrf } = await srv.owner();
    const hired = await request.post("/api/agents", { data: { name: "Clyde", providerId: "claude", model: "sonnet" }, headers: { [CSRF]: csrf } });
    expect(hired.status()).toBe(201);
    const a = (await hired.json()) as { id: string; dmId: string };
    expect((await request.post(`/api/conversations/${a.dmId}/messages`, { data: { text: "hello", clientMessageId: "c1" }, headers: { [CSRF]: csrf } })).status()).toBe(201);
    await expect.poll(async () => ((await (await request.get(`/api/conversations/${a.dmId}/messages`)).json()) as { messages: Array<{ senderRole: string }> }).messages.map((m) => m.senderRole), { timeout: 10_000 })
      .toEqual(["owner", "system"]);
  });

  test("sign-out removes the token from the data folder and the provider shows signed out", async () => {
    const { request, csrf } = await srv.owner();
    expect((await request.delete("/api/providers/claude", { headers: { [CSRF]: csrf } })).status()).toBe(204);
    expect(fs.existsSync(credFile())).toBe(false);
    const claude = ((await (await request.get("/api/providers")).json()) as { providers: Array<{ id: string; signedIn: boolean }> }).providers.find((p) => p.id === "claude");
    expect(claude).toMatchObject({ signedIn: false });
  });
});
