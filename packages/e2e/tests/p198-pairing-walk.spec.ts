import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { startLocalCloud, type LocalCloud } from "./local-cloud";
import { ownServer, type OwnServer } from "./own-server";

// #198: the host invites an Orcie it is not paired with by identifier. The room's share menu shows "Pairing requested with <identifier>"
// as a pending row; B's owner accepts the pairing and then the room invite, and A's menu turns the row into a member ("Shared with
// <org>"). Two real instances on the local cloud; the walk is read in A's page at 1280 and 390, in en and zh-CN. [automapal-orcie-fe-2]
type Owner = { request: APIRequestContext; csrf: string; cookies: Parameters<import("@playwright/test").BrowserContext["addCookies"]>[0] };
const POLL = { ORCIE_TEST_PAIRING_POLL_MS: "200" };
const post = (o: Owner, route: string, data: unknown = {}) => o.request.post(route, { data, headers: { "x-csrf-token": o.csrf } });
const getJson = async <T>(o: Owner, route: string) => (await (await o.request.get(route)).json()) as T;
const IDENT = "p198-bravo.user.orcie.automapal.com";
const TEXT = {
  en: { pairing: "Pairing requested with p198-bravo.user.orcie.automapal.com", shared: "Shared with p198-bravo" },
  "zh-CN": { pairing: "已请求与 p198-bravo.user.orcie.automapal.com 配对", shared: "已与 p198-bravo 共享" },
} as const;

test.describe("#198: an unpaired invite's pairing row becomes a member once paired", () => {
  test.describe.configure({ mode: "serial" });
  let lc: LocalCloud, a: OwnServer, b: OwnServer, A: Owner, B: Owner, roomId = "";
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    lc = await startLocalCloud();
    a = ownServer("p198-pw-a", { ...lc.env(), ...POLL }); b = ownServer("p198-pw-b", { ...lc.env(), ...POLL });
    await a.setup(); await b.setup();
    A = await a.owner(); B = await b.owner();
    await lc.link(a, "p198-alpha", {}, A); await lc.link(b, "p198-bravo", {}, B);
    const ag = await post(A, "/api/agents", { name: "Alvin", providerId: "fake" });
    expect(ag.status(), await ag.text()).toBe(201);
    const agentId = ((await ag.json()) as { id: string }).id;
    const room = await post(A, "/api/rooms", { title: "P198 pairing walk", agentIds: [agentId] });
    expect(room.status(), await room.text()).toBe(201);
    roomId = ((await room.json()) as { id: string }).id;
  });
  test.afterAll(async () => { await a?.teardown(); await b?.teardown(); await lc?.stop(); });

  const openMenu = async (page: Page, locale: keyof typeof TEXT, w: number) => {
    await page.context().addCookies(A.cookies);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    await page.goto(`${a.base()}/c/${roomId}`);
    await page.getByTestId("room-share").click();
    await expect(page.getByTestId("room-share-menu")).toBeVisible();
  };
  const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  test("A invites the unpaired Orcie: the menu shows the pairing row, in both languages and widths", async ({ page }) => {
    await openMenu(page, "en", 1280);
    await page.getByTestId("share-invite-identifier").fill(IDENT);
    await page.getByTestId("share-invite-send").click();
    await expect(page.getByTestId("share-invite-pending")).toHaveAttribute("data-identifier", IDENT);
    await expect(page.getByTestId("share-invite-pending")).toContainText(TEXT.en.pairing);
    await expect(page.getByTestId("share-org")).toHaveCount(0);
    for (const [locale, w] of [["en", 390], ["zh-CN", 1280], ["zh-CN", 390]] as const) {
      const p2 = await page.context().newPage();
      await openMenu(p2, locale, w);
      await expect(p2.getByTestId("share-invite-pending")).toContainText(TEXT[locale].pairing);
      await noOverflow(p2);
      await p2.close();
    }
  });

  test("B accepts the pairing and then the room invite: the row becomes a member of the room", async ({ page }) => {
    await expect.poll(async () => (await getJson<{ invites: { direction: string; state: string }[] }>(B, "/api/peers/invites")).invites.find((i) => i.direction === "in")?.state, { timeout: 30_000 }).toBe("code");
    const inB = (await getJson<{ invites: { id: string; direction: string }[] }>(B, "/api/peers/invites")).invites.find((i) => i.direction === "in")!;
    expect((await post(B, `/api/peers/invites/${inB.id}/accept`)).status()).toBeLessThan(300);
    await expect.poll(async () => (await getJson<{ peers: { state: string }[] }>(A, "/api/peers")).peers.map((p) => p.state).join(), { timeout: 30_000 }).toMatch(/active/);
    // The invite goes out once the pairing is active (the host's next sweep, at most 30 s).
    await expect.poll(async () => (await getJson<{ pending: { kind: string; roomId: string }[] }>(B, "/api/peers/rooms/pending")).pending.some((p) => p.kind === "invite" && p.roomId === roomId), { timeout: 60_000 }).toBe(true);
    // The held invite went out, so A's room already lists B's org as shared (invited); the pairing row is gone.
    await openMenu(page, "en", 1280);
    await expect(page.getByTestId("share-org")).toContainText(TEXT.en.shared);
    await expect(page.getByTestId("share-invite-pending")).toHaveCount(0);
    const inv = (await getJson<{ pending: { id: number; kind: string; roomId: string }[] }>(B, "/api/peers/rooms/pending")).pending.find((p) => p.kind === "invite" && p.roomId === roomId)!;
    expect((await post(B, `/api/peers/rooms/pending/${inv.id}/answer`, { accept: true })).status()).toBeLessThan(300);
    // B's answer keeps B's org a member of the room.
    await expect(page.getByTestId("share-org")).toContainText(TEXT.en.shared, { timeout: 30_000 });
    await expect(page.getByTestId("share-invite-pending")).toHaveCount(0);
    await expect(page.getByTestId("share-invite-sent")).toHaveCount(0);
    for (const [locale, w] of [["en", 390], ["zh-CN", 1280], ["zh-CN", 390]] as const) {
      const p2 = await page.context().newPage();
      await openMenu(p2, locale, w);
      await expect(p2.getByTestId("share-org")).toContainText(TEXT[locale].shared);
      await expect(p2.getByTestId("share-invite-pending")).toHaveCount(0);
      await noOverflow(p2);
      await p2.close();
    }
  });
});
