import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D103 on the page (web side; the server's Google exchange has its own tests on backend-dev-2/d103-gemini): Settings → AI
// providers shows Gemini with "Sign in with Google", links to Google's page in a new tab, sends the pasted code once and never
// shows it, at 390 and 1280. The provider list and the sign-in routes are answered by route mocks here.
const URL_OK = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&response_type=code";
const CODE = "4/0AgeminiCanary";

for (const w of [390, 1280]) {
  test(`Gemini sign-in with Google at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    let signedIn = false; let put: unknown; const consoleLines: string[] = [];
    page.on("console", (m) => consoleLines.push(m.text()));
    await page.route("**/api/providers", async (r) => {
      if (r.request().method() !== "GET") return r.fallback();
      const res = await r.fetch(); const body = await res.json() as { providers: unknown[] };
      await r.fulfill({ response: res, json: { ...body, providers: [...body.providers.filter((p) => (p as { id: string }).id !== "gemini"), { id: "gemini", label: "Gemini", signedIn, ...(signedIn ? { kind: "google" } : {}) }] } });
    });
    await page.route("**/api/providers/gemini/signin", async (r) => {
      const m = r.request().method();
      if (m === "POST") return r.fulfill({ json: { url: URL_OK } });
      if (m === "PUT") { put = r.request().postDataJSON(); signedIn = true; return r.fulfill({ status: 204, body: "" }); }
      return r.fulfill({ status: 204, body: "" });
    });
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    await page.goto("/settings/providers");
    const row = page.getByTestId("provider-gemini");
    await expect(row).toContainText("Not signed in");
    await row.getByTestId("gemini-signin-start").click();
    const link = page.getByTestId("gemini-signin-open");
    await expect(link).toHaveAttribute("href", URL_OK);
    await expect(link).toHaveAttribute("target", "_blank");
    await page.getByTestId("gemini-code").fill(CODE);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await row.screenshot({ path: test.info().outputPath(`gemini-card-${w}.png`) });
    await page.getByTestId("gemini-code-save").click();
    await expect(row.getByTestId("provider-state-gemini")).toHaveText("Signed in with Google");
    expect(put).toEqual({ code: CODE });
    const leak = await page.evaluate((c) => document.body.innerText.includes(c) || document.documentElement.outerHTML.includes(c) || JSON.stringify({ ...localStorage, ...sessionStorage }).includes(c) || location.href.includes(c), CODE);
    expect(leak).toBe(false);
    expect(consoleLines.some((l) => l.includes(CODE))).toBe(false);
    await expect(row.getByTestId("provider-signout-gemini")).toBeVisible();
  });
}
