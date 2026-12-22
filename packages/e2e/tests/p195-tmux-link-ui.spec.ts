import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer, type OwnServer } from "./own-server";

// #195 on the page, stubbing only the tmux routes a Linux test machine doesn't have: Hire → "Link an existing tmux session"
// lists GET /api/host/tmux-sessions and posts {name, session, model?} to /api/host/links; a linked agent shows its session and
// Unlink (POST /api/agents/:id/host-unlink, body {}, session keeps running); tmux_session_linked / tmux_session_gone and the
// host.link_lost stopped state read plainly in en and zh-CN. [automapal-orcie-fe-4]
const FAKE_CLAUDE = `sk-ant-oat01-${"H".repeat(12)}tmuxLink${"k".repeat(12)}`;
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

let srv: OwnServer;
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  srv = ownServer("p195-tmux-link-ui", { ORCIE_HR: "1" });
  await srv.setup();
  fs.mkdirSync(path.join(srv.home(), "site"), { recursive: true });
  const o = await srv.owner();
  expect((await o.request.put("/api/providers/claude", { data: { token: FAKE_CLAUDE }, headers: { [CSRF]: o.csrf } })).status()).toBe(204);
  expect((await o.request.put("/api/safety/host-agents", { data: { on: true }, headers: { [CSRF]: o.csrf } })).status()).toBe(200);
});
test.afterAll(async () => { await srv?.teardown(); });

test("link, see the linked session, host.link_lost, and unlink while the session keeps running (en, 1280)", async ({ page }) => {
  const { request, csrf, cookies } = await srv.owner();
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width: 1280, height: 800 });
  const folder = path.join(srv.home(), "site");
  let linkedId: string | undefined;
  let linkedSession: string | undefined;
  let createdDm: string | undefined;
  let linkLost = false;
  const linkBodies: Array<Record<string, unknown>> = [];
  const unlinkBodies: Array<Record<string, unknown>> = [];
  const sessions = [{ name: "work", windows: 2, attached: true, folder, command: "claude" },
    { name: "busy", windows: 1, attached: false, folder: path.join(srv.home(), "other"), command: "claude", linkedTo: "some-agent" }];

  await page.route("**/api/host/tmux-sessions", async (route) => {
    const out = sessions.map((x) => ({ ...x, ...(linkedSession === x.name && linkedId ? { linkedTo: linkedId } : {}) }));
    await route.fulfill({ json: { sessions: out } });
  });
  await page.route("**/api/agents", async (route) => {
    if (route.request().method() !== "GET" || new URL(route.request().url()).search) return route.fallback();
    const real = await (await request.get("/api/agents")).json() as { agents: Array<Record<string, unknown> & { id: string; host?: Record<string, unknown> }> };
    const agents = real.agents.map((a) => linkedId && a.id === linkedId && linkedSession
      ? { ...a, host: { ...(a.host ?? {}), folder, tmuxSession: linkedSession, noHook: true, state: linkLost ? "stopped" : "running" } } : a);
    await route.fulfill({ json: { agents } });
  });
  await page.route("**/api/host/links", async (route) => {
    const body = (await route.request().postDataJSON()) as { name: string; session: string; model?: string };
    linkBodies.push(body);
    const made = await request.post("/api/agents", { data: { name: body.name, providerId: "claude", ...(body.model ? { model: body.model } : {}), host: { folder } }, headers: { [CSRF]: csrf } });
    const madeText = await made.text();
    expect(made.status(), madeText).toBe(201);
    const real = JSON.parse(madeText) as Record<string, unknown> & { id: string; dmId: string; host: Record<string, unknown> };
    linkedId = real.id; linkedSession = body.session; createdDm = real.dmId;
    await route.fulfill({ status: 201, json: { ...real, host: { ...real.host, tmuxSession: body.session, noHook: true, state: "running" } } });
  });
  await page.route("**/api/agents/*/host-unlink", async (route) => {
    expect(route.request().method()).toBe("POST");
    unlinkBodies.push((await route.request().postDataJSON()) as Record<string, unknown>);
    const session = linkedSession;
    linkedId = undefined; linkedSession = undefined;
    await route.fulfill({ json: { unlinked: true, ...(session ? { session } : {}) } });
  });

  await page.goto(`${srv.base()}/`);
  await page.getByTestId("hire-top").click();
  const form = page.getByTestId("hire-form");
  await form.getByTestId("hire-where-host").waitFor();
  const linkCard = form.getByTestId("hire-where-link");
  await expect(linkCard).toContainText("Link an existing tmux session");
  await linkCard.click();
  const select = form.getByTestId("hire-host-session");
  await expect(select).toHaveValue("work");
  await expect(select.getByRole("option", { name: /busy/ })).toBeDisabled();
  await expect(form.getByTestId("hire-host-folder")).toHaveCount(0);
  await expect(form.getByTestId("hire-account")).toHaveCount(0);
  await expect(form.getByTestId("hire-host-warn")).toContainText("never starts, restarts or stops that session");
  await form.getByTestId("hire-name").fill("LinkedMac");
  await form.getByTestId("hire-role").fill("Web developer");
  await expect(form.getByTestId("hire-submit")).toHaveText("Link it to this session");
  expect(await noOverflow(page)).toBe(0);
  await form.getByTestId("hire-submit").click();

  await expect.poll(() => createdDm).toBeTruthy();
  await expect(page).toHaveURL(new RegExp(`/c/${createdDm}$`));
  expect(linkBodies).toHaveLength(1);
  expect(Object.keys(linkBodies[0]!).every((k) => ["name", "session", "model"].includes(k))).toBe(true);
  expect(linkBodies[0]).toMatchObject({ name: "LinkedMac", session: "work" });
  expect(linkedId).toBeTruthy();
  await expect(page.getByTestId("host-agent-session")).toContainText('Linked to tmux session "work"');
  await expect(page.getByTestId("host-agent-nohook")).toContainText("approval checks");
  await expect(page.getByTestId("host-agent-unlink")).toHaveText("Unlink");
  expect(await noOverflow(page)).toBe(0);
  await page.screenshot({ path: test.info().outputPath("host-linked-1280.png") });

  // host.link_lost: the linked session vanished; the view reads stopped in plain words and still offers Unlink.
  linkLost = true;
  await page.reload();
  await expect(page.getByTestId("host-agent-gone")).toContainText("Its tmux session has ended, and Orcie won't start it again");
  await expect(page.getByTestId("host-agent-session")).toContainText('Linked to tmux session "work"');
  await expect(page.getByTestId("host-agent-restart")).toHaveCount(0);
  expect(await noOverflow(page)).toBe(0);

  await page.getByTestId("host-agent-unlink").click();
  await expect(page.getByTestId("host-agent-unlink")).toHaveCount(0);
  await expect(page.getByTestId("host-agent-session")).toHaveCount(0);
  await expect(page.getByTestId("host-agent-gone")).toHaveCount(0);
  expect(unlinkBodies).toEqual([{}]);
  // The tmux session itself is still there, now unlinked.
  const after = await page.evaluate(async () => (await (await fetch("/api/host/tmux-sessions")).json()) as { sessions: Array<{ name: string; linkedTo?: string }> });
  expect(after.sessions.map((x) => x.name)).toEqual(["work", "busy"]);
  expect(after.sessions[0]?.linkedTo).toBeUndefined();
});

test("tmux_session_linked and tmux_session_gone read plainly in zh-CN, posting only {name, session, model?} (390)", async ({ page }) => {
  const { cookies } = await srv.owner();
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
  let postError: "tmux_session_linked" | "tmux_session_gone" | undefined = "tmux_session_linked";
  const bodies: Array<Record<string, unknown>> = [];
  await page.route("**/api/host/tmux-sessions", (route) => route.fulfill({ json: { sessions: [{ name: "work", windows: 1, attached: true, folder: path.join(srv.home(), "site"), command: "claude" }] } }));
  await page.route("**/api/host/links", (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ status: 409, json: { error: "refused", code: postError } });
  });
  await page.goto(`${srv.base()}/`);
  await page.getByTestId("hire-top").click();
  const form = page.getByTestId("hire-form");
  await form.getByTestId("hire-where-link").click();
  await expect(form.getByTestId("hire-host-session")).toHaveValue("work");
  await expect(form.getByTestId("hire-host-warn")).toContainText("不经过 HR");
  await form.getByTestId("hire-name").fill("MacZh");
  await expect(form.getByTestId("hire-submit")).toHaveText("将智能体关联到该会话");
  await form.getByTestId("hire-submit").click();
  await expect(form.getByTestId("hire-host-error")).toContainText("已关联到另一个智能体");
  expect(Object.keys(bodies[0]!).every((k) => ["name", "session", "model"].includes(k))).toBe(true);
  expect(bodies[0]).toMatchObject({ name: "MacZh", session: "work" });
  await expect(form.getByTestId("hire-host-sessions-loading")).toHaveCount(0);
  postError = "tmux_session_gone";
  await form.getByTestId("hire-submit").click();
  const error = form.getByTestId("hire-host-error");
  await expect(error).toContainText("已不在这台 Mac 上运行");
  expect(await noOverflow(page)).toBe(0);
  // The form is taller than a phone screen inside the scrolling plan panel: scroll the error fully into view and take a
  // viewport shot (an element shot of the tall form produced a blank band with the hidden skip link and cut the error off).
  await form.getByTestId("hire-cancel").scrollIntoViewIfNeeded();
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(form.getByTestId("hire-submit")).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("host-link-error-zh-390.png") });
});
