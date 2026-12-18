import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Owner's home-network address is plain http, an insecure context: there `crypto.randomUUID` does not exist. The page must
// still open, send a message and show the reply. The function is deleted before any page script runs.
// Author: automapal-orcie-frontend-2.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`a message sends and is answered with no crypto.randomUUID at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.addInitScript(() => { delete (crypto as { randomUUID?: unknown }).randomUUID; Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true }); });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
    const echo = agents.find((a) => a.id === "echo")!;
    await page.goto(`/c/${echo.dmId}`);
    expect(await page.evaluate(() => typeof crypto.randomUUID)).toBe("undefined");
    await page.getByTestId("composer-input").fill("hello without randomUUID");
    await page.getByTestId("composer-input").press("Enter");
    await expect(page.getByTestId("message").filter({ hasText: "hello without randomUUID" }).first()).toBeVisible();
    await expect(page.getByTestId("message").nth(1)).toBeVisible({ timeout: 20_000 });
    expect(errors).toEqual([]);
  });
}
