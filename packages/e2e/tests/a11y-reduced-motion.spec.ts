import { expect, test, type Page } from "@playwright/test";
import { ECHO_DM, raw, serviceToken, signInAsOwner } from "./helpers";

// #463: with the system's Reduce motion on, nothing in the app moves: no pulse, ring or busy dots while an agent works, no
// fade when a row or button is hovered, nothing in any ::before or ::after. Without it they run (so the check can see them).
// Author: automapal-orcie-fe-3.
const control = (method: string, route: string) => raw(method, route, { authorization: `Bearer ${serviceToken()}` });
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

/** Every animation and transition running now, and every element whose style would start one. */
const motion = (page: Page) => page.evaluate(() => {
  const running = document.getAnimations().map((a) => (a as CSSAnimation).animationName ?? `transition ${(a as CSSTransition).transitionProperty ?? ""}`);
  const styled: string[] = [];
  for (const el of Array.from(document.querySelectorAll("*"))) for (const pseudo of [null, "::before", "::after"]) {
    const s = getComputedStyle(el, pseudo);
    const moving = s.animationName !== "none" || s.transitionDuration.split(",").some((d) => parseFloat(d) > 0);
    if (moving) styled.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}${pseudo ?? ""}`);
  }
  return { running, styled: [...new Set(styled)] };
});

test.describe.configure({ mode: "serial" });
test.afterEach(async () => { await control("POST", "/api/test/release"); });

for (const reduce of [false, true]) {
  test(`${reduce ? "Reduce motion: nothing moves" : "motion on: the working pulse and fades run"} while an agent works`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
    await page.goto(`/c/${ECHO_DM}`);
    await expect(page.getByTestId("composer-input")).toBeVisible();
    expect((await control("POST", "/api/test/block")).status).toBe(200);
    await page.getByTestId("composer-input").fill(`move ${letters()}`);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("stop")).toBeVisible({ timeout: 5000 });
    await page.getByTestId("open-home").hover(); // a row's background fade
    const m = await motion(page);
    if (reduce) {
      expect(m.running, "animations running").toEqual([]);
      expect(m.styled, "elements styled to move").toEqual([]);
    } else {
      expect(m.running.length, "the check sees motion when it's allowed").toBeGreaterThan(0);
    }
  });
}
