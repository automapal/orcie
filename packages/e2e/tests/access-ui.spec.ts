import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D78 on the page: a person who signed in on the public address and is waiting shows on Needs you, at phone size. The server has its
// own tests for the routes (member-pending); here the two list routes are answered with bodies shaped like its, so the page's layout
// and the owner's choices are checked without a public address.
test.use({ viewport: { width: 390, height: 844 } });

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const waiting = [
  { id: "p_ann", displayName: "Ann Lee", email: "ann@example.test", requestedAt: when(-3_600_000), expiresAt: when(13 * 86_400_000) },
  { id: "p_bob", displayName: "Bob", email: "bob@example.test", requestedAt: when(-60_000), expiresAt: when(14 * 86_400_000) },
];
const tall = async (page: import("@playwright/test").Page, testId: string) => {
  for (const box of await page.getByTestId(testId).all()) expect((await box.boundingBox())!.height, testId).toBeGreaterThanOrEqual(44);
};

test("access requests at 390: choices start empty, targets are 44 px, approve sends only what was ticked", async ({ page }) => {
  await signInAsOwner(page.request);
  let left = [...waiting];
  const sent: { path: string; body: unknown }[] = [];
  await page.route("**/api/people/requests", (r) => r.fulfill({ json: { requests: left, full: false } }));
  await page.route(/\/api\/people\/[^/]+\/(approve|deny)$/, async (r) => {
    const url = new URL(r.request().url());
    sent.push({ path: url.pathname, body: r.request().postDataJSON() as unknown });
    left = left.filter((q) => !url.pathname.includes(q.id));
    return r.fulfill({ json: {} });
  });
  await page.goto("/needs");
  await expect(page.getByTestId("access-requests")).toBeVisible();
  await expect(page.getByTestId("access-card")).toHaveCount(2);
  await tall(page, "access-approve");
  await tall(page, "access-deny");

  await page.getByTestId("access-approve").first().click();
  await expect(page.getByTestId("access-picker")).toBeVisible();
  await expect(page.getByTestId("access-role-viewer")).toBeChecked();
  for (const box of await page.getByTestId("access-agent").all()) await expect(box).not.toBeChecked();
  await expect(page.getByTestId("access-nothing")).toBeVisible();
  for (const label of await page.locator(".access-picker label").all()) expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: test.info().outputPath("access-390.png"), fullPage: true });

  await page.getByTestId("access-approve-confirm").click();
  await expect(page.getByTestId("access-card")).toHaveCount(1);
  expect(sent).toEqual([{ path: "/api/people/p_ann/approve", body: { role: "viewer", rooms: [], agents: [] } }]);

  await page.getByTestId("access-deny").click();
  await expect(page.getByTestId("access-deny-box")).toContainText("7 days");
  await page.getByTestId("access-deny-confirm").click();
  await expect(page.getByTestId("access-requests")).toHaveCount(0);
  expect(sent.at(-1)).toEqual({ path: "/api/people/p_bob/deny", body: {} });
});

test("Invites on People at 390: lined up with the page, before Sign-ins, a full-width email field", async ({ page }) => {
  await signInAsOwner(page.request);
  const invites = [
    { id: "aa11aa11aa11aa11", email: "a-very-long-address-for-a-person@example.test", status: "open", createdAt: when(-86_400_000), expiresAt: when(13 * 86_400_000) },
    { id: "bb22bb22bb22bb22", email: "used@example.test", status: "used", createdAt: when(-5 * 86_400_000), expiresAt: when(9 * 86_400_000) },
  ];
  await page.route("**/api/invites", (r) => r.fulfill({ json: { invites } }));
  await page.goto("/people");
  await expect(page.getByTestId("invites")).toBeVisible();
  const left = async (loc: import("@playwright/test").Locator) => (await loc.boundingBox())!.x;
  expect(await left(page.getByRole("heading", { name: "Invites" }))).toBe(await left(page.getByRole("heading", { name: "Sign-ins" })));
  const top = async (loc: import("@playwright/test").Locator) => (await loc.boundingBox())!.y;
  expect(await top(page.getByTestId("invites"))).toBeLessThan(await top(page.getByRole("heading", { name: "Sign-ins" })));
  await page.getByTestId("invite-new").click();
  const box = (await page.getByTestId("invite-email").boundingBox())!;
  expect(box.width).toBeGreaterThan(390 - 80);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await expect(page.getByTestId("invite-email")).toHaveAttribute("type", "email");
  await expect(page.getByTestId("invite-email")).toHaveAttribute("autocomplete", "off");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("D84 return at 390: the confirm question shows the email as text, 44 px buttons, no sideways scroll, and the code leaves the address", async ({ page }) => {
  await signInAsOwner(page.request);
  let confirmed = 0;
  await page.route("**/api/cloud/connect", (r) => r.request().method() === "GET" ? r.fulfill({ json: { email: "a-long-owner-address-that-wraps@example.test" } }) : r.fulfill({ status: 404, json: { error: "not found" } }));
  await page.route("**/api/cloud/connect/confirm", (r) => { confirmed++; return r.fulfill({ status: 204 }); });
  await page.goto("/settings?connect=confirm");
  await expect(page.getByTestId("connect-confirm-box")).toBeVisible();
  await expect(page.getByTestId("connect-email")).toHaveText("a-long-owner-address-that-wraps@example.test");
  expect(new URL(page.url()).search).toBe("");
  await tall(page, "connect-confirm");
  await tall(page, "connect-cancel");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  expect(confirmed).toBe(0);
  await page.getByTestId("connect-confirm").click();
  await expect(page.getByTestId("connect-done")).toBeVisible();
  expect(confirmed).toBe(1);
});
