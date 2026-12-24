import { expect, test } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D66, scenario 29, end to end: the owner adds a code-host token on the Passwords page (refused if it is an account password),
// gives it to agents by name prefix with an exclusion, at 1280 and at 390. Then git's helper (played by the fake provider's
// git_credential call, on the same turn path a container's helper uses) gets it for a granted agent and nothing for an excluded
// one. The token is never on screen, in the page's HTML or in any owner answer. A server of its own: vault writes need 2FA (D56).
const srv = ownServer("qa-codehost-ui");
const PAT = "github_pat_E2eCanaryCodeHost0123456789";
const uniq = () => Math.random().toString(36).slice(2, 8);
interface Turn { seq: number; agentId: string; toolResults?: Array<{ name: string; ok: boolean; out: string }> }
const turns = async () => (JSON.parse((await srv.control("GET", "/api/test/turns")).body) as { turns: Turn[] }).turns;

test.describe("code-host token (D66, scenario 29)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`add a token, grant by prefix with an exclusion; an excluded agent's git gets nothing (${width})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const tag = uniq();
      const hire = async (name: string) => {
        const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
        expect(r.status(), await r.text()).toBe(201);
        return (await r.json()) as { id: string; dmId: string; name: string };
      };
      const dev = await hire(`dev${tag}a`), intern = await hire(`dev${tag}intern`);
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/settings/passwords`);
      await expect(page.getByTestId("passwords-page")).toBeVisible();

      const service = `gh${tag}`;
      await page.getByTestId("vault-add-codehost").click();
      await expect(page.getByTestId("codehost-new-guide")).toContainText("fine-grained personal access token");
      await page.getByTestId("codehost-service").fill(service);
      // An account password is refused before it is sent.
      await page.getByTestId("codehost-new-secret").focus();
      await page.keyboard.insertText("my-account-password");
      await page.getByTestId("codehost-new-save").click();
      await expect(page.getByTestId("codehost-new-problem")).toContainText("not the account password");
      await page.getByTestId("codehost-new-secret").focus();
      await page.keyboard.insertText(PAT);
      await page.screenshot({ path: test.info().outputPath(`codehost-add-${width}.png`), fullPage: true });
      await page.getByTestId("codehost-new-save").click();
      await expect(page.getByTestId("vault-note")).toContainText(`Saved the code-host token ${service}.`);
      await page.getByTestId(`vault-open-${service}`).click();
      await expect(page.getByTestId(`vault-codehost-${service}`)).toContainText("github.com, read only");

      await page.getByTestId(`vault-share-${service}`).click();
      await page.getByTestId(`codehost-prefixes-${service}`).fill(`dev${tag}`);
      await page.getByTestId(`codehost-exclude-${service}`).fill(`dev${tag}intern`);
      await expect(page.getByTestId(`vault-excluded-${service}-${intern.name}`)).toBeVisible();
      await page.getByTestId(`vault-share-save-${service}`).click();
      await expect(page.getByTestId(`vault-who-${service}`)).toContainText(`agents whose names start with “dev${tag}”. Never to agents whose names start with “dev${tag}intern”.`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`codehost-list-${width}.png`), fullPage: true });
      expect(await page.evaluate((c) => document.documentElement.outerHTML.includes(c), PAT)).toBe(false);
      expect(JSON.stringify(await (await request.get("/api/vault")).json())).not.toContain(PAT);

      // Scenario 29: git's helper asks for github.com in each agent's turn.
      const gitAsks = async (a: { id: string; dmId: string }) => {
        const before = (await turns()).at(-1)?.seq ?? 0; // by seq: the test provider keeps only its last turns
        expect((await srv.control("POST", "/api/test/script", { replies: [{ text: "done", tools: [{ name: "git_credential", args: { host: "github.com" } }] }] })).status).toBe(200);
        expect((await request.post(`/api/conversations/${a.dmId}/messages`, { data: { text: `push ${uniq()}`, clientMessageId: `ch-${uniq()}` }, headers: { [CSRF]: csrf } })).ok()).toBe(true);
        let t: Turn | undefined;
        await expect.poll(async () => { t = (await turns()).find((x) => x.seq > before && x.agentId === a.id && (x.toolResults?.length ?? 0) === 1); return t !== undefined; }, { timeout: 15_000 }).toBe(true);
        return t!.toolResults![0]!;
      };
      expect(await gitAsks(dev)).toEqual({ name: "git_credential", ok: true, out: "credential for x-access-token" });
      expect(await gitAsks(intern)).toEqual({ name: "git_credential", ok: false, out: "no credential: not_granted" });
      const audit = JSON.stringify(await (await request.get("/api/audit?kind=codehost.use")).json());
      expect(audit).toContain("refused not_granted");
      expect(audit).not.toContain(PAT);
    });
  }

  // [automapal-orcie-be-3] #1017, D73 amendment: a GitLab token for the owner's own server (host:port). This server has no GitLab to
  // ask, so the check for an agent with sudo fails closed ("unreachable") and the grant says why; an agent without sudo gets it, as oauth2.
  test("a GitLab token on a server with a port: refused for an agent with sudo with the reason, given to one without as oauth2", async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    const tag = uniq();
    const GLPAT = ["glpat", "E2eCanaryGitlab0123456789"].join("-");
    const HOST = "127.0.0.1:9"; // nothing listens on the discard port: unreachable at once
    const hire = async (name: string, sudo: boolean) => {
      const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
      expect(r.status(), await r.text()).toBe(201);
      const a = (await r.json()) as { id: string; dmId: string; name: string };
      expect((await request.put(`/api/agents/${a.id}/sudo`, { data: { on: sudo }, headers: { [CSRF]: csrf } })).ok()).toBe(true);
      return a;
    };
    const root = await hire(`gl${tag}root`, true), plain = await hire(`gl${tag}plain`, false);
    await page.context().addCookies(cookies);
    await page.goto(`${srv.base()}/settings/passwords`);
    await expect(page.getByTestId("passwords-page")).toBeVisible();

    const service = `gl${tag}`;
    await page.getByTestId("vault-add-codehost").click();
    await page.getByTestId("codehost-kind-gitlab").click();
    await expect(page.getByTestId("codehost-new-guide")).toContainText("project or group access token");
    await expect(page.getByTestId("codehost-new-account")).toHaveAttribute("placeholder", "oauth2");
    await page.getByTestId("codehost-host").fill(HOST);
    await page.getByTestId("codehost-service").fill(service);
    await page.getByTestId("codehost-new-secret").focus();
    await page.keyboard.insertText(GLPAT);
    await page.getByTestId("codehost-new-save").click();
    await expect(page.getByTestId("vault-note")).toContainText(`Saved the code-host token ${service}.`);
    await page.getByTestId(`vault-open-${service}`).click();
    await expect(page.getByTestId(`vault-codehost-${service}`)).toContainText(HOST);

    await page.getByTestId(`vault-share-${service}`).click();
    await page.getByTestId(`codehost-prefixes-${service}`).fill(`gl${tag}`);
    await page.getByTestId(`vault-share-save-${service}`).click();
    const view = async () => ((await (await request.get("/api/vault")).json()) as { entries: Array<{ service: string; id: string; account: string; sudoCheck?: string }> }).entries.find((e) => e.service === service)!;
    await expect.poll(async () => (await view()).sudoCheck, { timeout: 15_000 }).toBe("unreachable");
    expect((await view()).account).toBe("oauth2");
    const id = (await view()).id;
    const r = await request.put(`/api/vault/${id}/grants`, { data: { agentIds: [root.id] }, headers: { [CSRF]: csrf } });
    expect([r.status(), await r.json()]).toEqual([400, { error: "bad_request", code: "token_scope", reason: "unreachable" }]);
    await page.reload();
    await page.getByTestId(`vault-open-${service}`).click();
    await expect(page.getByTestId(`vault-sudocheck-${service}`)).toContainText("couldn't reach the GitLab server");
    expect(await page.evaluate((c) => document.documentElement.outerHTML.includes(c), GLPAT)).toBe(false);

    const gitAsks = async (a: { id: string; dmId: string }) => {
      const before = (await turns()).at(-1)?.seq ?? 0;
      expect((await srv.control("POST", "/api/test/script", { replies: [{ text: "done", tools: [{ name: "git_credential", args: { host: HOST } }] }] })).status).toBe(200);
      expect((await request.post(`/api/conversations/${a.dmId}/messages`, { data: { text: `push ${uniq()}`, clientMessageId: `gl-${uniq()}` }, headers: { [CSRF]: csrf } })).ok()).toBe(true);
      let t: Turn | undefined;
      await expect.poll(async () => { t = (await turns()).find((x) => x.seq > before && x.agentId === a.id && (x.toolResults?.length ?? 0) === 1); return t !== undefined; }, { timeout: 15_000 }).toBe(true);
      return t!.toolResults![0]!;
    };
    expect(await gitAsks(plain)).toEqual({ name: "git_credential", ok: true, out: "credential for oauth2" });
    expect(await gitAsks(root)).toEqual({ name: "git_credential", ok: false, out: "no credential: token_scope:unreachable" });
    expect(JSON.stringify(await (await request.get("/api/audit?kind=codehost.use")).json())).not.toContain(GLPAT);
  });
});
