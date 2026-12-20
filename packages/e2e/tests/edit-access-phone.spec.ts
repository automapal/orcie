import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// The owner's People page at phone size, with one approved member answered by the page's own route mock. The server side of
// PUT /api/people/:id/access has its own tests; this checks the page: the scope line, a tappable Edit access, Save, and no sideways scroll.
test.use({ viewport: { width: 390, height: 844 } });

test("the owner can open Edit access for a person on a phone, change it, and see Saved", async ({ page }) => {
  await signInAsOwner(page.request);
  const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; title: string }[] };
  const room = list.conversations.find((c) => c.kind === "room");
  test.skip(!room, "this server has no room");
  let saved: unknown;
  const mia = { id: "p-mia-0000000000000001", displayName: "Mia", email: "mia@example.com", state: "approved", role: "member", createdAt: "2026-12-04T10:00:00Z", googleLinked: true, canSend: false, grants: { rooms: [room!.id], agents: [] } };
  await page.route("**/api/people", async (r) => {
    if (r.request().method() !== "GET") return r.fallback();
    const res = await r.fetch();
    const body = await res.json() as { people: unknown[] };
    await r.fulfill({ response: res, json: { people: [...body.people, mia] } });
  });
  await page.route(`**/api/people/${mia.id}/access`, async (r) => { saved = r.request().postDataJSON(); await r.fulfill({ json: { id: mia.id } }); });
  await page.goto("/people");
  const row = page.getByTestId("person-row").filter({ hasText: "Mia" });
  await expect(row.getByTestId("person-scope")).toContainText(room!.title);
  await expect(row.getByTestId("person-scope")).toContainText("read only");
  const edit = row.getByTestId("person-edit-access");
  expect((await edit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await edit.click();
  await expect(row.getByTestId("person-disable")).toHaveCount(0);
  expect((await row.getByTestId("edit-access-form").boundingBox())!.width).toBeGreaterThan(300);
  await row.getByTestId("access-role-member").check();
  const save = row.getByTestId("edit-access-save");
  expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await save.click();
  await expect(row.getByTestId("person-saved")).toBeVisible();
  expect(saved).toMatchObject({ role: "member", canSend: true, rooms: [room!.id] });
  // D116: agents are offered here, so the body carries the member's agent list (none ticked: empty).
  expect(saved).toHaveProperty("agents", []);
});

// #284 (owner report on HR's DM) changed the agent status line on purpose: it now takes its own line and wraps in full instead
// of being cut with an ellipsis, so this checks the current contract: the subtitle wraps and neither it nor the line clips.
test("the header subtitle wraps in full on a phone, and the status line around it is not clipped", async ({ page }) => {
  await signInAsOwner(page.request);
  const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string }[] };
  const room = list.conversations.find((c) => c.kind === "room");
  test.skip(!room, "this server has no room");
  await page.goto(`/c/${room!.id}`);
  const status = page.locator(".chat-header .chat-status").first();
  await expect(status).toBeVisible();
  const line = status.locator(".subtitle-line");
  await expect(line).toHaveCount(1);
  const css = async (l: typeof status, prop: string) => l.evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);
  expect(await css(status, "overflow")).not.toBe("hidden");
  expect(await css(status, "white-space")).not.toBe("nowrap");
  expect(await css(line, "white-space")).toBe("normal");
  expect(await css(line, "overflow")).not.toBe("hidden");
  expect(await css(line, "text-overflow")).toBe("clip");
  expect(await css(line, "overflow-wrap")).toBe("anywhere");
});
