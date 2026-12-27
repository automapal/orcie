import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// D128 part 2 on the page (Author: automapal-frontend-dev). A shared room mirrored from another Orcie, answered by route mocks (the
// server's delivery has its own tests; the two-Orcie walk is the commander's gate): the owner's stored post that the host hasn't
// taken shows "Not sent" with the reason, Retry and Delete; a pending one shows the clock. Retry repeats the POST with the same
// clientMessageId and the line is fetched again; Delete asks first, then the line goes. At 1280 and 390.
type Line = Record<string, unknown> & { seq: number; delivery?: string; deliveryFailure?: string };
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) {
  test(`a failed post to a shared room: reason, Retry, Delete, at ${w}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    const session = await signInAsOwner(page.request);
    // Its own empty room: the first room on a shared e2e server depends on which specs ran before (#232).
    const made = await page.request.post("/api/rooms", { data: { title: `D128 delivery ${w} ${Date.now().toString(36)}`, agentIds: ["echo"] }, headers: { [CSRF]: session.csrfToken } });
    expect(made.status()).toBe(201);
    const id = ((await made.json()) as { id: string }).id;
    await page.route("**/api/conversations", async (r) => {
      if (r.request().method() !== "GET") return r.fallback();
      const res = await r.fetch();
      const body = await res.json() as { conversations: { id: string }[] };
      await r.fulfill({ response: res, json: { ...body, conversations: body.conversations.map((c) => (c.id === id ? { ...c, mirror: { hostOrg: "Acme", hostActivity: [], state: "active", agents: [] } } : c)) } });
    });
    const at = "2026-12-16T10:00:00.000Z";
    const line = (seq: number, text: string, cmid: string, extra: Partial<Line>): Line =>
      ({ conversationId: id, seq, senderId: "owner", senderName: "Owner", senderRole: "owner", text, createdAt: at, attachments: [], lastReplyAt: null, clientMessageId: cmid, ...extra });
    let failed: Line | undefined = line(900001, "Ship it on Friday?", "cm-failed", { delivery: "failed", deliveryFailure: "room_post_rate" });
    const pending = line(900002, "And the notes too.", "cm-pending", { delivery: "pending" });
    let fetches = 0;
    await page.route(`**/api/conversations/${id}/messages*`, async (r) => {
      if (r.request().method() === "GET") {
        fetches++;
        const res = await r.fetch();
        const body = await res.json() as { messages: Line[] };
        await r.fulfill({ response: res, json: { ...body, messages: [...body.messages, ...(failed ? [failed] : []), pending] } });
        return;
      }
      if (r.request().method() === "POST") {
        const b = r.request().postDataJSON() as { text: string; clientMessageId: string };
        if (b.clientMessageId !== "cm-failed") return r.fallback();
        expect(b.text).toBe("Ship it on Friday?");
        failed = { ...failed!, delivery: "failed", deliveryFailure: "not_shared" }; // the host answers again: no longer shared
        await r.fulfill({ status: 200, json: { message: { ...failed, delivery: "pending", deliveryFailure: undefined } } });
        return;
      }
      return r.fallback();
    });
    let deleted: string | undefined;
    await page.route(`**/api/conversations/${id}/messages/900001`, async (r) => {
      if (r.request().method() !== "DELETE") return r.fallback();
      deleted = r.request().headers()["x-csrf-token"] ? "with csrf" : "no csrf";
      failed = undefined;
      await r.fulfill({ status: 204, body: "" });
    });

    await page.goto(`/c/${id}`);
    const bad = page.getByTestId("delivery-failed");
    await expect(bad.getByTestId("delivery-reason")).toHaveText("Not sent. Too many messages to this shared room. Wait a minute, then retry.");
    await expect(page.getByTestId("delivery-pending")).toHaveText("Sending to the host's Orcie…");
    await bad.scrollIntoViewIfNeeded();
    expect(await noOverflow(page)).toBe(0);
    if (w < 700) for (const b of ["delivery-retry", "delivery-delete"]) expect((await bad.getByTestId(b).boundingBox())!.height, b).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: test.info().outputPath(`d128-delivery-${w}.png`) });

    // Retry: the same clientMessageId; the refetch then shows the host's new answer, which can't be retried.
    const before = fetches;
    await bad.getByTestId("delivery-retry").click();
    await expect.poll(() => fetches).toBeGreaterThan(before);
    await expect(bad.getByTestId("delivery-reason")).toHaveText("Not sent. The host no longer shares this room with your Orcie.");
    await expect(bad.getByTestId("delivery-retry")).toHaveCount(0);

    // Delete asks first (No keeps it), then removes the line.
    page.once("dialog", (d) => { expect(d.message()).toContain("keeps its copy"); void d.dismiss(); });
    await bad.getByTestId("delivery-delete").click();
    await expect(page.getByTestId("delivery-failed")).toHaveCount(1);
    expect(deleted).toBeUndefined();
    page.once("dialog", (d) => void d.accept());
    await page.getByTestId("delivery-delete").click();
    await expect(page.getByTestId("delivery-failed")).toHaveCount(0);
    expect(deleted).toBe("with csrf");
    await expect(page.getByTestId("delivery-pending")).toHaveCount(1);
  });
}
