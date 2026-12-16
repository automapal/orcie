import { expect, test } from "@playwright/test";
import { FILE_NAME_HEADER } from "@orcie/contract";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// Members opening files in rooms granted to them (GAPS row, web side; Author: automapal-frontend-dev). Real routes, a server of
// its own. The owner posts an image and a text file in #General; Pat joins with read-and-send on #General and sees the image
// inline and the text file as a download card, both served to them; there is no way to attach a file. At 1280 and 390.
// A 240x140 bar chart, drawn for this test.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAPAAAACMCAIAAADN17N/AAAB9ElEQVR42u3SsQkAIAwEQJdxMse3V+wcwUIFMQffP59can2IfJPkBAK0CNAiQIsALUCLAC0C" +
  "tAjQIkAL0CJAiwAtArQI0AK0yGZyqZcCtAAtArQI0AI00AI00AK0CNAiQAvQQAvQQAvQIkAL0EAL0EB7sL1AAw20AA20AA000EADDbS9QAMNtAANNNBAAw00" +
  "0EADDbQADbQADTTQQAMNNNDvg/Zge4H2YHuBBhpoD7YXaA+2F2gPthdoD7YXaKCB9mB7gfZge4H2YHuB9mB7gbYXaA+2F2gPthdoD7YXaA+2F2h7gfZge4H2" +
  "YHuB9uBze6P1Ag000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EvQ0QYDDTTQQAMNNNBAAw000EDrBRpooIEGGmiggQYa" +
  "aKCBBlov0EADDTTQQAMNNNBAAw000EADDTTQQAMNNNBAAw000EADDbRD6wXaofUC7cF6gdarF2i9QDu0XqAdWi/QevUCrVcv0HqBdmi9QDu0XqD16gVar16g" +
  "9QLt0HqBdmi9QOvVC7RevUDrBdqh9QLt0HqB1qsXaL16gdYLtEPrBdqh9QKtVy/QevUCrRdoh9YLtAfrBVqvXqD1Au3QeoF2aL1Ae7BeoPXqBVpvxN4JgSq9" +
  "/F0uTBYAAAAASUVORK5CYII=", "base64");

for (const w of [1280, 390]) {
  const srv = ownServer(`fe-member-files-${w}`);
  test.describe(`a member opens files in a room at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`image inline and a download card, no attach, at ${w}`, async ({ page, browser }) => {
      const size = { width: w, height: w === 390 ? 844 : 800 };
      const { request, csrf, cookies } = await srv.owner();
      const headers = { [CSRF]: csrf };
      const general = ((await (await request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string }[] }).conversations.find((c) => c.kind === "room")!;
      const up = async (name: string, data: Buffer, type: string) => {
        const r = await request.post(`/api/files?conversationId=${general.id}`, { data, headers: { ...headers, [FILE_NAME_HEADER]: encodeURIComponent(name), "content-type": type } });
        expect(r.status(), name).toBe(201);
        return (await r.json()) as { id: string; url: string };
      };
      const img = await up("chart.png", PNG, "image/png");
      const txt = await up("notes.txt", Buffer.from("launch notes\n"), "text/plain");
      const sent = await request.post(`/api/conversations/${general.id}/messages`, { data: { text: "The chart and the notes", clientMessageId: `mf-${w}`, attachmentIds: [img.id, txt.id] }, headers });
      expect(sent.status()).toBe(201);

      // Pat joins through a one-person link with read-and-send on #General.
      await page.context().addCookies(cookies);
      await page.setViewportSize(size);
      await page.goto(`${srv.base()}/people`);
      const links = page.getByTestId("invite-links");
      await links.getByTestId("link-new").click();
      await links.getByTestId("access-role-member").click();
      await links.getByTestId("access-room").first().check();
      await links.getByTestId("link-create").click();
      const path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
      await links.getByTestId("link-done").click();
      const ctx = await browser.newContext({ viewport: size });
      const m = await ctx.newPage();
      await m.goto(`${srv.base()}${path}`);
      await m.getByTestId("join-password-email").fill(`pat${w}@example.test`);
      await m.getByTestId("join-password-password").fill("member long password");
      await m.getByTestId("join-password-submit").click();
      await expect(m.getByTestId("conversation-list")).toBeVisible();

      await m.goto(`${srv.base()}/c/${general.id}`);
      const files = m.getByTestId("attachment");
      await expect(files).toHaveCount(2);
      const pic = files.first().locator("img");
      await expect(pic).toBeVisible();
      await expect.poll(() => pic.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBeGreaterThan(0);
      expect(await pic.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight])).toEqual([240, 140]);
      await expect(files.first()).toContainText("chart.png");
      await expect(files.nth(1)).toContainText("notes.txt");
      await expect(files.nth(1)).toContainText("Download");
      await expect(m.locator('[data-testid$="-attach"]')).toHaveCount(0); // a member can't upload

      // The member's session gets the bytes; the text file downloads as an attachment.
      const got = await m.request.get(`${srv.base()}${img.url}`);
      expect(got.status()).toBe(200);
      expect(Buffer.compare(await got.body(), PNG)).toBe(0);
      const t = await m.request.get(`${srv.base()}${txt.url}`);
      expect(t.status()).toBe(200);
      expect(t.headers()["content-disposition"]).toMatch(/^attachment; /);
      expect(await t.text()).toBe("launch notes\n");
      // A file in a conversation the member wasn't granted (the owner's DM with an agent) is a 404 for them.
      const dm = ((await (await request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string }[] }).conversations.find((c) => c.kind === "owner-dm")!;
      const hidden = await request.post(`/api/files?conversationId=${dm.id}`, { data: PNG, headers: { ...headers, [FILE_NAME_HEADER]: "secret.png", "content-type": "image/png" } });
      expect(hidden.status()).toBe(201);
      expect((await m.request.get(`${srv.base()}${((await hidden.json()) as { url: string }).url}`)).status()).toBe(404);

      expect(await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await m.screenshot({ path: test.info().outputPath(`member-files-${w}.png`) });
      await ctx.close();
    });
  });
}
