import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #558 gap 7b (queue Q21): a model the probe has not judged (no toolsOk entry, e.g. an endpoint stored before the probe
// covered it) reads "not verified" on the Local model card, never "tools OK". e2e has no local model server, so the endpoint
// list is stubbed, as in p558-local-providers-ui.spec.ts. [automapal-orcie-fe-2]

const WORDS = {
  en: { ok: "tools OK", no: "no tool calls", unverified: "not verified" },
  "zh-CN": { ok: "工具可用", no: "不支持工具调用", unverified: "未验证" },
} as const;
const lab = {
  id: "acct_lab", providerId: "local", label: "Lab", signedIn: true, kind: "key", addedAt: "2026-12-20T00:00:00Z",
  baseUrl: "http://10.0.0.5:11434", hasKey: false, models: ["llama", "tiny", "fresh"], toolsOk: { llama: true, tiny: false },
  lastCheck: "2026-12-21T10:00:00Z",
};

for (const loc of ["en", "zh-CN"] as const) for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`#558 7b: an unjudged local model reads "not verified" (${loc} ${width})`, async ({ page }, info) => {
    const W = WORDS[loc];
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    // The card shows only when the server lists a set-up local provider; e2e's server has none, so list it here.
    await page.route("**/api/providers", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await route.fulfill({ json: { providers: [{ id: "local", signedIn: false }] } });
    });
    await page.route("**/api/models", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await route.fulfill({ json: { providers: [
        { id: "claude", name: "Claude", signedIn: false, models: ["sonnet"], defaultModel: "sonnet" },
        { id: "local", name: "Local model", signedIn: true, models: [], defaultModel: "" },
      ], models: ["sonnet"] } });
    });
    await page.route("**/api/resources", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await route.fulfill({ json: { cpus: 2, memoryMb: 4096, cpusMin: 1, cpusMax: 4, memoryMinMb: 1024, memoryMaxMb: 8192, presets: [] } });
    });
    await page.route("**/api/providers/local/accounts", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      await route.fulfill({ json: { accounts: [lab] } });
    });
    await page.goto("/settings/providers");
    await expect(page.getByTestId("local-endpoint-acct_lab")).toBeVisible();
    await expect(page.getByTestId("local-chip-acct_lab-llama")).toHaveText(W.ok);
    await expect(page.getByTestId("local-chip-acct_lab-tiny")).toHaveText(W.no);
    const fresh = page.getByTestId("local-chip-acct_lab-fresh");
    await expect(fresh).toHaveText(W.unverified);
    await expect(fresh).toHaveClass(/\bunverified\b/);
    // Told apart from "tools OK" by more than colour: a dashed border.
    expect(await fresh.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe("dashed");
    await page.getByTestId("local-card").screenshot({ path: info.outputPath(`local-card-${loc}-${width}.png`) });
  });
}
