import { expect, test, type Page } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// #558: the Local model card on Settings → AI providers, local models in Hire and Resources, the model_not_for_provider
// refusal shown in Resources, and forgetting an endpoint. The server routes are on main, but adding or checking an
// endpoint probes its base URL (probeLocal) and e2e has no local model server, so the endpoint routes are stubbed here.
// Author: automapal-orcie-fe-4 [automapal-orcie-fe-4].

type LocalEndpoint = {
  id: string; providerId: "local"; label: string; signedIn: boolean; kind: "key"; addedAt: string;
  baseUrl: string; hasKey: boolean; models: string[]; toolsOk: Record<string, boolean>; lastCheck: string;
};
const LAB_ID = "acct_lab";
const OFFICE_ID = "acct_office";
const endpoint = (id: string, label: string, baseUrl: string, models: string[], toolsOk: Record<string, boolean>, hasKey: boolean): LocalEndpoint => ({
  id, providerId: "local", label, signedIn: true, kind: "key", addedAt: "2026-12-20T00:00:00Z",
  baseUrl, hasKey, models, toolsOk, lastCheck: "2026-12-21T10:00:00Z",
});

const LOCALES = ["en", "zh-CN"] as const;
const WIDTHS = [[1280, 800], [390, 844]] as const;
const WORDS = {
  en: {
    hasKey: "key set", modelCount: (n: number) => `${n} models`, toolsOk: "tools OK", toolsNo: "no tool calls",
    usage: "Local models are free: priced at 0.", tiny: "tiny (no tool calls)",
    added: "Added Office GPU.", removed: "Removed Office GPU.",
    modelNotForProvider: "That model isn't one of this agent's provider's models. Nothing was changed.",
  },
  "zh-CN": {
    hasKey: "已设置密钥", modelCount: (n: number) => `${n} 个模型`, toolsOk: "工具可用", toolsNo: "不支持工具调用",
    usage: "本地模型免费：按 0 计价。", tiny: "tiny（不支持工具调用）",
    added: "已添加 Office GPU。", removed: "已移除 Office GPU。",
    modelNotForProvider: "这个模型不属于该智能体的服务商。没有做任何更改。",
  },
} as const;

/** A tiny stateful local-endpoints API: one endpoint already there; the add flow registers another. */
async function stubLocalProviders(page: Page, endpoints: LocalEndpoint[]) {
  const added: unknown[] = [];
  const deleted: string[] = [];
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
  await page.route("**/api/providers/local/accounts**", async (route) => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname;
    if (path === "/api/providers/local/accounts") {
      if (method === "GET") return route.fulfill({ json: { accounts: endpoints } });
      if (method === "POST") {
        const body = req.postDataJSON() as { label?: unknown; baseUrl?: unknown; key?: unknown };
        added.push(body);
        const created = endpoint(OFFICE_ID, String(body.label ?? ""), String(body.baseUrl ?? ""),
          ["qwen2.5-coder:7b", "org/model", "tiny"], { "qwen2.5-coder:7b": true, "org/model": true, tiny: false }, typeof body.key === "string" && body.key !== "");
        endpoints.push(created);
        return route.fulfill({ json: { account: created } });
      }
    }
    const m = /^\/api\/providers\/local\/accounts\/([^/]+?)(\/check)?$/.exec(path);
    if (m) {
      const id = decodeURIComponent(m[1]!);
      const at = endpoints.findIndex((e) => e.id === id);
      if (method === "DELETE" && !m[2]) {
        deleted.push(id);
        if (at >= 0) endpoints.splice(at, 1);
        return route.fulfill({ status: 204 });
      }
      if (method === "POST" && m[2]) {
        if (at < 0) return route.fulfill({ status: 404, json: { error: "account_unknown", code: "account_unknown" } });
        return route.fulfill({ json: { account: endpoints[at] } });
      }
    }
    return route.fallback();
  });
  return { added, deleted };
}

for (const loc of LOCALES) for (const [width, height] of WIDTHS) {
  test(`Local model provider: register, hire with it, model_not_for_provider, forget (${loc} ${width})`, async ({ page }) => {
    const W = WORDS[loc];
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    const endpoints = [endpoint(LAB_ID, "Lab", "http://10.0.0.5:11434", ["llama"], { llama: true }, false)];
    const { added, deleted } = await stubLocalProviders(page, endpoints);

    // 1. Settings → AI providers: the Local model card lists the existing endpoint, registers a new one via Add.
    await page.goto("/settings/providers");
    const card = page.getByTestId("local-card");
    await expect(card).toBeVisible();
    await expect(page.getByTestId(`local-endpoint-${LAB_ID}`)).toContainText("Lab");
    await page.getByTestId("local-add").click();
    await page.getByTestId("local-add-label").fill("Office GPU");
    await page.getByTestId("local-add-url").fill("http://192.168.1.20:8000");
    await page.getByTestId("local-add-key").fill("sk-local-test-secret");
    await page.getByTestId("local-add-save").click();
    await expect(page.getByTestId(`local-endpoint-${OFFICE_ID}`)).toBeVisible();
    await expect.poll(() => added).toEqual([{ label: "Office GPU", baseUrl: "http://192.168.1.20:8000", key: "sk-local-test-secret" }]);
    await expect(page.getByTestId("providers-note")).toHaveText(W.added);
    await expect(page.getByTestId(`local-url-${OFFICE_ID}`)).toContainText("http://192.168.1.20:8000");
    await expect(page.getByTestId(`local-url-${OFFICE_ID}`)).toContainText(W.hasKey);
    const officeRow = page.getByTestId(`local-endpoint-${OFFICE_ID}`);
    await expect(officeRow).toContainText(W.modelCount(3));
    await expect(page.getByTestId(`local-chip-${OFFICE_ID}-qwen2.5-coder:7b`)).toHaveText(W.toolsOk);
    await expect(page.getByTestId(`local-chip-${OFFICE_ID}-org/model`)).toHaveText(W.toolsOk);
    await expect(page.getByTestId(`local-chip-${OFFICE_ID}-tiny`)).toHaveText(W.toolsNo);
    await expect(page.getByTestId(`local-badnote-${OFFICE_ID}`)).toBeVisible();
    expect(await page.locator("body").innerText(), "the key is never shown back").not.toContain("sk-local-test-secret");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`p558-local-card-${loc}-${width}.png`), fullPage: true });

    // 2. Hire: pick the local endpoint and its model; the request sent to HR names the provider, endpoint and model.
    await page.goto("/");
    await page.getByTestId("hire-top").click();
    const form = page.getByTestId("hire-form");
    await expect(form).toBeVisible();
    await form.getByTestId("hire-ai-local").click();
    await expect(form.getByTestId("hire-ai-local")).toHaveClass(/\bon\b/);
    const epPick = form.getByTestId("hire-local-endpoint");
    await expect(epPick).toBeVisible();
    await expect(epPick).toHaveValue(LAB_ID);
    await epPick.selectOption(OFFICE_ID);
    const modelPick = form.getByTestId("hire-model");
    await expect(modelPick).toHaveValue("qwen2.5-coder:7b");
    await expect(modelPick.locator("option")).toHaveText(["qwen2.5-coder:7b", "org/model", W.tiny]);
    await expect(form.getByTestId("hire-local-usage")).toHaveText(W.usage);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`p558-local-hire-${loc}-${width}.png`), fullPage: true });
    // #94: the other locales and widths check text and layout up to here; hire, refusal and forget run once, in en at 1280. [automapal-orcie-frontend]
    if (loc !== LOCALES[0] || width !== 1280) return;
    const hireName = `LocalHire ${loc} ${width} ${Date.now().toString(36)}`.slice(0, 40);
    await form.getByTestId("hire-name").fill(hireName);
    await form.getByTestId("hire-role").fill("GPU runner");
    await expect(form.getByTestId("hire-submit")).toBeEnabled();
    await form.getByTestId("hire-submit").click();
    await expect(form).toHaveCount(0);
    const post = page.locator(".post", { hasText: `Please hire an agent named ${hireName}.` }).first();
    await expect(post).toContainText("AI provider: Local model (local)");
    await expect(post).toContainText("Model: qwen2.5-coder:7b");
    await expect(post).toContainText("Local endpoint: Office GPU");

    // 3. Resources: moving an agent to a local endpoint's `qwen2.5-coder:7b` sends {providerId, model,
    //    providerAccountId} and a server model_not_for_provider refusal is shown in the dialog's language.
    const seededName = `LocalRes ${loc} ${width} ${Date.now().toString(36)}`.slice(0, 40);
    const seeded = await page.request.post("/api/test/seed-agent", { data: { name: seededName, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
    expect(seeded.status()).toBe(201);
    const agent = await seeded.json() as { id: string; dmId: string };
    let sent: unknown;
    await page.route(`**/api/agents/${agent.id}/resources`, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      sent = route.request().postDataJSON();
      await route.fulfill({ status: 400, json: { error: "model_not_for_provider", code: "model_not_for_provider" } });
    });
    await page.goto(`/c/${agent.dmId}`);
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("menu-resources").click();
    const dlg = page.getByTestId("resources-dialog");
    await expect(dlg).toBeVisible();
    const providerPick = dlg.getByTestId("resources-provider-pick");
    await expect(providerPick).toHaveValue("claude");
    await providerPick.selectOption("local");
    const accountPick = dlg.getByTestId("resources-account-pick");
    await expect(accountPick).toHaveValue(LAB_ID);
    await accountPick.selectOption(OFFICE_ID);
    await expect(dlg.getByTestId("resources-model")).toHaveValue("qwen2.5-coder:7b");
    await expect(dlg.getByTestId("resources-local-usage")).toHaveText(W.usage);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(dlg.getByTestId("resources-save")).toBeEnabled();
    await dlg.getByTestId("resources-save").click();
    await expect(dlg.getByTestId("resources-error")).toHaveText(W.modelNotForProvider);
    expect(sent).toEqual({ providerId: "local", model: "qwen2.5-coder:7b", providerAccountId: OFFICE_ID });
    await page.screenshot({ path: test.info().outputPath(`p558-local-refusal-${loc}-${width}.png`), fullPage: true });

    // 4. Forget: Remove asks first, DELETE removes only that endpoint, and the card reloads without it.
    await page.goto("/settings/providers");
    await expect(page.getByTestId(`local-endpoint-${OFFICE_ID}`)).toBeVisible();
    await page.getByTestId(`local-remove-${OFFICE_ID}`).click();
    await expect(page.getByTestId(`local-remove-ask-${OFFICE_ID}`)).toBeVisible();
    expect(deleted).toEqual([]);
    await page.getByTestId(`local-remove-confirm-${OFFICE_ID}`).click();
    await expect(page.getByTestId(`local-endpoint-${OFFICE_ID}`)).toHaveCount(0);
    await expect(page.getByTestId(`local-endpoint-${LAB_ID}`)).toBeVisible();
    await expect(page.getByTestId("providers-note")).toHaveText(W.removed);
    await expect.poll(() => deleted).toEqual([OFFICE_ID]);
  });
}
