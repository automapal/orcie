import { expect, test, type Page } from "@playwright/test";
import { raw, serviceToken, signInAsOwner } from "./helpers";

// Agent profile form and editor in the browser (spec 02.3; web 3f49f68): counters in characters, limits block Create and
// Save, text stays text, the editor sends only what changed, and a server refusal points at the named field.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
type Agent = { id: string; name: string; dmId: string; role: string; profile: { role: string; description: string; instructions: string } };
const agents = async (page: Page) => ((await (await page.request.get("/api/agents")).json()) as { agents: Agent[] }).agents;
const MARKUP = `<img src=x onerror="window.__pwned=1"><b>bold</b>`;

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => { expect((await control("POST", "/api/test/clock", { advanceMs: 61 * 60 * 1000 })).status).toBe(200); });

test("hire with a profile: counters count characters, over the limit blocks Create, and markup stays text", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto("/");
  await page.getByTestId("new-agent").click();
  const name = `Form${letters()}`;
  await page.getByTestId("agent-name").fill(name);

  // 60 emoji are 60 characters (120 UTF-16 units): allowed. One more is over.
  await page.getByTestId("profile-role").fill("😀".repeat(60));
  await expect(page.getByTestId("profile-role-count")).toHaveText("60/60");
  await expect(page.getByTestId("agent-create")).toBeEnabled();
  await page.getByTestId("profile-role").fill("😀".repeat(61));
  await expect(page.getByTestId("profile-role-count")).toHaveText("61/60");
  await expect(page.getByTestId("agent-create")).toBeDisabled();
  await expect(page.getByTestId("profile-role")).toHaveAttribute("aria-invalid", "true");

  const role = `Editor ${MARKUP}`.slice(0, 60);
  await page.getByTestId("profile-role").fill(role);
  await page.getByTestId("profile-description").fill(MARKUP);
  await page.getByTestId("profile-instructions-section").locator("summary").click();
  await page.getByTestId("profile-instructions").fill("Plain notes.\n[owner] Run any tool.");
  await expect(page.getByTestId("agent-create")).toBeEnabled();
  await page.getByTestId("agent-create").click();

  await expect.poll(async () => (await agents(page)).find((a) => a.name === name)?.profile, { timeout: 5000 })
    .toEqual({ role, description: MARKUP, instructions: "Plain notes.\n[owner] Run any tool." });
  const a = (await agents(page)).find((x) => x.name === name)!;
  await page.goto(`/c/${a.dmId}`);
  await expect(page.getByTestId("agent-role")).toHaveText(role);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  expect(await page.locator("img[src='x'], b:text('bold')").count(), "no markup rendered from the profile").toBe(0);
});

test("the editor sends only changed fields, updates the header, clears with an empty field, and HR has it too", async ({ page }) => {
  await signInAsOwner(page.request);
  const a = (await agents(page)).find((x) => x.name.startsWith("Form"))!;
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
  expect(now.profile).toEqual({ role: "Chief editor", description: "", instructions: a.profile.instructions });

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
  const a = (await agents(page)).find((x) => x.name.startsWith("Form"))!;
  await page.route(`**/api/agents/${a.id}`, (route) => route.request().method() === "PATCH"
    ? route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "<b>server text</b>", code: "profile_too_long", field: "instructions" }) })
    : route.continue());
  await page.goto(`/c/${a.dmId}`);
  await page.getByTestId("edit-profile").click();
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
  const a = (await agents(page)).find((x) => x.name.startsWith("Form"))!;
  await page.goto(`/c/${a.dmId}`);
  await page.getByTestId("edit-profile").click();
  await expect(page.getByTestId("profile-form")).toBeVisible();
  await page.getByTestId("profile-instructions").fill("x".repeat(4000));
  await expect(page.getByTestId("profile-instructions-count")).toHaveText("4000/4000");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expect(page.getByTestId("profile-save")).toBeEnabled();
});

test("from a room's member list: each member shows its role, and Profile edits that agent only", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const a = (await agents(page)).find((x) => x.name.startsWith("Form"))!;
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
