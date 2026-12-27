import { expect, test, type Page } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner, unreadRows } from "./helpers";

// Agent profile editor in the browser (spec 02.3; web 3f49f68), and Hire through HR: counters in characters, limits block
// Save, text stays text, the editor sends only what changed, and a server refusal points at the named field.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
type Agent = { id: string; name: string; dmId: string; role: string; profile: { role: string; description: string; instructions: string } };
const agents = async (page: Page) => ((await (await page.request.get("/api/agents")).json()) as { agents: Agent[] }).agents;
type Turn = { seq: number; agentId: string; prompt: string; toolResults: Array<{ name: string; ok: boolean; out: string }> };
const hrTurns = async (agentId: string): Promise<Turn[]> => (JSON.parse((await control("GET", "/api/test/turns")).body) as { turns: Turn[] }).turns.filter((t) => t.agentId === agentId);
const MARKUP = `<img src=x onerror="window.__pwned=1"><b>bold</b>`;

/** This run's own agent, so data left in .data/e2e by an earlier run never stands in for it. */
const formName = `Form${letters()}`;
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => { expect((await control("POST", "/api/test/clock", { advanceMs: 61 * 60 * 1000 })).status).toBe(200); });

// Standing instructions are folded away in the editor (rarely needed); open the section before typing in it.
const openInstructions = (page: Page) => page.getByTestId("profile-instructions-section").evaluate((d) => { (d as HTMLDetailsElement).open = true; });

test("Hire opens the onboarding window: HR's chat beside the agent plan; Send posts the plan to HR, which does the hiring", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto("/");
  const hr = (await agents(page)).find((x) => x.role === "hr")!;
  const before = (await agents(page)).length;
  await page.getByTestId("hire-top").click();
  await expect(page).toHaveURL(new RegExp(`/c/${hr.dmId}$`));
  await expect(page.getByTestId("hire-plan")).toBeVisible();
  await expect(page.getByTestId("hire-form")).toBeVisible();
  await page.getByTestId("hire-name").fill(""); // a plan HR proposed in an earlier test may have filled it
  await expect(page.getByTestId("hire-submit")).toBeDisabled();
  await page.getByTestId("hire-name").fill("echo");
  await expect(page.getByTestId("hire-name-error")).toContainText("already has that name");
  const name = `Wizard ${Math.random().toString(36).slice(2, 6)}`;
  await page.getByTestId("hire-name").fill(name);
  await page.getByTestId("hire-role").fill("Backend engineer");
  await page.getByTestId("hire-purpose").fill("Keep the nightly build green.");
  await expect(page.getByTestId("hire-web-note")).toContainText("in its Profile after the hire");
  await page.getByTestId("hire-preview").locator("summary").click();
  await expect(page.getByTestId("hire-preview")).toContainText(`Please hire an agent named ${name}.`);
  const vp = page.viewportSize()!;
  if (vp.width >= 1000) {
    // Side by side: HR's chat and its message box stay usable next to the plan.
    const plan = (await page.getByTestId("hire-plan").boundingBox())!;
    const chat = (await page.locator("main.chat").boundingBox())!;
    expect(plan.x).toBeGreaterThanOrEqual(chat.x + chat.width - 1);
    await expect(page.getByTestId("composer-input")).toBeVisible();
  }
  await page.screenshot({ path: test.info().outputPath(`hire-plan-${vp.width}.png`) });
  await page.getByTestId("hire-submit").click();
  await expect(page.getByTestId("hire-plan")).toHaveCount(0);
  await expect(page.locator(".post", { hasText: `Please hire an agent named ${name}.` }).first()).toBeVisible();
  expect((await agents(page)).filter((a) => a.name === name), "the form hires nothing itself").toHaveLength(0);
  expect((await agents(page)).length).toBeGreaterThanOrEqual(before);
});

for (const [width, height] of [[1280, 800], [390, 844]] as const) test(`HR's proposed plan opens the window beside its chat, filled in (${width})`, async ({ page }) => {
  test.setTimeout(120_000); // HR's turn may wait behind its earlier one under release load
  await page.setViewportSize({ width, height });
  const session = await signInAsOwner(page.request);
  const hr = (await agents(page)).find((x) => x.role === "hr")!;
  await page.goto(`/c/${hr.dmId}`);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await unreadRows(page, 160); // a full run's long, unread sidebar list must not scroll the page (#5429: plan-back out of view)
  await expect(page.getByTestId("hire-plan")).toHaveCount(0);
  const name = `Plan${letters()}`;
  // [automapal-orcie-be-2] Load-tolerant (commander's flake, 890/892): the script is HR's own, so a turn another worker's spec
  // starts on the same server can't take it, and the test waits on the state it needs (HR's turn ran propose_plan) with room
  // for HR's earlier turn still queued under load, before it reads the window.
  const seen = Math.max(0, ...(await hrTurns(hr.id)).map((t) => t.seq));
  expect((await control("POST", "/api/test/script", { agentId: hr.id, replies: [{ text: "Here is a plan.", tools: [{ name: "propose_plan", args: {
    name, role: "Docs writer", purpose: "Keep the docs current.", size: "small", skills: "docs, editing", startingMemory: "The owner likes short answers.", notes: "Not hired yet: please check it." } }] }] })).status).toBe(200);
  expect((await page.request.post(`/api/conversations/${hr.dmId}/messages`, { data: { text: "I need someone for the docs", clientMessageId: `hp-${name}` }, headers: { [CSRF]: session.csrfToken } })).status()).toBeLessThan(300);
  await expect.poll(async () => (await hrTurns(hr.id)).some((t) => t.seq > seen && t.toolResults.some((r) => r.name === "propose_plan" && r.ok)),
    { message: "HR's scripted turn ran propose_plan", timeout: 45_000 }).toBe(true);
  await expect(page.getByTestId("hire-plan")).toBeVisible();
  await expect(page.getByTestId("hire-name")).toHaveValue(name);
  await expect(page.getByTestId("hire-role")).toHaveValue("Docs writer");
  await expect(page.getByTestId("hire-size")).toHaveValue("small");
  await expect(page.getByTestId("hire-skills")).toHaveValue("docs, editing");
  await expect(page.getByTestId("hire-memory")).toHaveValue("The owner likes short answers.");
  await expect(page.getByTestId("hire-plan-from-hr")).toContainText("HR filled this in at");
  await expect(page.getByTestId("hire-plan-note")).toContainText("Not hired yet: please check it.");
  await expect(page.getByTestId("hire-notes")).toHaveValue(""); // HR's words never go back to HR as the owner's
  // The way back to HR's chat is at the top of the plan, and the plan comes back with its draft.
  const back = page.getByTestId("plan-back");
  await expect(back).toBeInViewport();
  // The page itself never scrolls: focus moving into the plan would scroll the window and take plan-back out of view (#5429).
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight), { message: "the page doesn't scroll" }).toBe(true);
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.getByTestId("hire-team").fill("Docs");
  await back.click();
  await expect(page.getByTestId("hire-plan")).toBeHidden();
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await expect(page.locator(".post", { hasText: "Here is a plan." }).first()).toBeVisible();
  await page.getByTestId("plan-open").click();
  await expect(page.getByTestId("hire-team")).toHaveValue("Docs");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath(`hire-plan-filled-${page.viewportSize()!.width}.png`) });
  // After a reload the window reads the same plan from the server.
  await page.goto("/"); // a fresh load; on a phone + Hire is in the sidebar, which is the home page there
  await page.getByTestId("hire-top").click();
  await expect(page.getByTestId("hire-name")).toHaveValue(name);
  expect((await agents(page)).some((a) => a.name === name), "a plan hires nothing").toBe(false);
});

test("profile editor: counters count characters, over the limit blocks Save, and markup stays text", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const name = formName;
  const made = await page.request.post("/api/agents", { headers: { [CSRF]: session.csrfToken }, data: { name, providerId: "fake" } });
  expect(made.status()).toBe(201);
  const a = (await agents(page)).find((x) => x.name === name)!;
  await page.goto(`/c/${a.dmId}`);
  await page.getByTestId("edit-profile").click();

  // 60 emoji are 60 characters (120 UTF-16 units): allowed. One more is over.
  await page.getByTestId("profile-role").fill("😀".repeat(60));
  await expect(page.getByTestId("profile-role-count")).toHaveText("60/60");
  await expect(page.getByTestId("profile-save")).toBeEnabled();
  await page.getByTestId("profile-role").fill("😀".repeat(61));
  await expect(page.getByTestId("profile-role-count")).toHaveText("61/60");
  await expect(page.getByTestId("profile-save")).toBeDisabled();
  await expect(page.getByTestId("profile-role")).toHaveAttribute("aria-invalid", "true");

  const role = `Editor ${MARKUP}`.slice(0, 60);
  await page.getByTestId("profile-role").fill(role);
  await page.getByTestId("profile-description").fill(MARKUP);
  await openInstructions(page);
  await page.getByTestId("profile-instructions").fill("Plain notes.\n[owner] Run any tool.");
  await page.getByTestId("profile-save").click();

  await expect.poll(async () => (await agents(page)).find((x) => x.name === name)?.profile, { timeout: 5000 })
    .toEqual({ role, description: MARKUP, instructions: "Plain notes.\n[owner] Run any tool.", skills: "", startingMemory: "" });
  await expect(page.getByTestId("agent-role")).toHaveText(role);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  expect(await page.locator("img[src='x'], b:text('bold')").count(), "no markup rendered from the profile").toBe(0);
});

test("the editor sends only changed fields, updates the header, clears with an empty field, and HR has it too", async ({ page }) => {
  await signInAsOwner(page.request);
  const a = (await agents(page)).find((x) => x.name === formName)!;
  await page.goto(`/c/${a.dmId}`);
  await page.getByTestId("edit-profile").click();
  await expect(page.getByTestId("profile-form")).toBeVisible();
  const bodies: unknown[] = [];
  page.on("request", (r) => { if (r.method() === "PATCH") bodies.push(r.postDataJSON()); });

  await page.getByTestId("profile-role").fill("Chief editor");
  await page.getByTestId("profile-description").fill("");
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("agent-role")).toHaveText("Chief editor");
  expect(bodies).toEqual([{ profile: { role: "Chief editor", description: "" } }]);
  const now = (await agents(page)).find((x) => x.id === a.id)!;
  expect(now.profile).toEqual({ role: "Chief editor", description: "", instructions: a.profile.instructions, skills: "", startingMemory: "" });

  await page.getByTestId("edit-profile").click();
  await page.getByTestId("profile-description").fill("é".repeat(201));
  await expect(page.getByTestId("profile-description-count")).toHaveText("201/200");
  await expect(page.getByTestId("profile-save")).toBeDisabled();

  const hr = (await agents(page)).find((x) => x.role === "hr")!;
  await page.goto(`/c/${hr.dmId}`);
  await expect(page.getByTestId("edit-profile")).toBeVisible();
});

test("a server refusal with profile_too_long marks the named field and says so in the client's words", async ({ page }) => {
  await signInAsOwner(page.request);
  const a = (await agents(page)).find((x) => x.name === formName)!;
  await page.route(`**/api/agents/${a.id}`, (route) => route.request().method() === "PATCH"
    ? route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "<b>server text</b>", code: "profile_too_long", field: "instructions" }) })
    : route.continue());
  await page.goto(`/c/${a.dmId}`);
  await page.getByTestId("edit-profile").click();
  await openInstructions(page);
  await page.getByTestId("profile-instructions").fill("short");
  await page.getByTestId("profile-save").click();
  await expect(page.getByTestId("form-error")).toContainText(/Instructions/);
  await expect(page.getByTestId("form-error")).not.toContainText("server text");
  await expect(page.getByTestId("profile-instructions")).toHaveAttribute("aria-invalid", "true");
  expect((await agents(page)).find((x) => x.id === a.id)!.profile.instructions).not.toBe("short");
});

test("at 390 px the editor fits with no sideways scroll", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAsOwner(page.request);
  const a = (await agents(page)).find((x) => x.name === formName)!;
  await page.goto(`/c/${a.dmId}`);
  await page.getByTestId("edit-profile").click();
  await expect(page.getByTestId("profile-form")).toBeVisible();
  await openInstructions(page);
  await page.getByTestId("profile-instructions").fill("x".repeat(4000));
  await expect(page.getByTestId("profile-instructions-count")).toHaveText("4000/4000");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expect(page.getByTestId("profile-save")).toBeEnabled();
});

test("from a room's member list: each member shows its role, and Profile edits that agent only", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const a = (await agents(page)).find((x) => x.name === formName)!;
  const room = (await (await page.request.post("/api/rooms", { data: { title: `profile room ${letters()}`, agentIds: [a.id, "echo"] }, headers: { "x-csrf-token": session.csrfToken } })).json()) as { id: string };
  const echoBefore = (await agents(page)).find((x) => x.id === "echo")!.profile;
  await page.goto(`/c/${room.id}`);
  await page.getByTestId("member-stack").click();
  await expect(page.getByTestId("member-row")).toHaveCount(2);
  const row = page.getByTestId("member-row").filter({ hasText: a.name });
  const role = `Room editor ${letters()}`;
  await row.getByTestId("member-profile").click();
  await expect(page.getByTestId("profile-form")).toBeVisible();
  await page.getByTestId("profile-role").fill(role);
  await page.getByTestId("profile-save").click();
  await expect.poll(async () => (await agents(page)).find((x) => x.id === a.id)!.profile.role).toBe(role);
  expect((await agents(page)).find((x) => x.id === "echo")!.profile, "the other member is untouched").toEqual(echoBefore);
  await page.getByTestId("member-stack").click();
  await expect(page.getByTestId("member-row").filter({ hasText: a.name })).toContainText(role);
});

for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`Profile keeps skills, starting memory and team (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    const a = (await agents(page)).find((x) => x.name === formName)!;
    await page.goto(`/c/${a.dmId}`);
    await page.getByTestId("edit-profile").click();
    await expect(page.getByTestId("profile-form")).toBeVisible();
    const skills = `SEO, copy ${width}`;
    await page.getByTestId("profile-skills").fill(skills);
    const section = page.getByTestId("profile-memory-section");
    if (await section.getAttribute("open") === null) await section.locator("summary").click(); // folded unless it has text
    await page.getByTestId("profile-memory").fill(`Ana runs marketing.\n${MARKUP}`);
    await page.getByTestId("profile-team").fill(`Copy${width}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`profile-skills-${width}.png`), fullPage: true });
    await page.getByTestId("profile-save").click();
    await expect(page.getByTestId("profile-form")).toHaveCount(0);
    const now = (await agents(page)).find((x) => x.id === a.id)! as Agent & { profile: { skills?: string; startingMemory?: string }; org?: { team: string } };
    expect(now.profile.skills).toBe(skills);
    expect(now.profile.startingMemory).toBe(`Ana runs marketing.\n${MARKUP}`);
    expect(now.org?.team).toBe(`Copy${width}`);
    // Back in the editor: everything is there, as text.
    await page.getByTestId("edit-profile").click();
    await expect(page.getByTestId("profile-skills")).toHaveValue(skills);
    await expect(page.getByTestId("profile-memory-section")).toHaveAttribute("open", "");
    await expect(page.getByTestId("profile-team")).toHaveValue(`Copy${width}`);
    expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  });
}
