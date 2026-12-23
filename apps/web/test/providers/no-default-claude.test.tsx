// Owner: "no need to default to claude". Hire lists the signed-in providers first and preselects the first of them; Claude is
// never picked because of its name. A provider that isn't signed in says "Sign in first" and leads to Settings → AI providers.
// The Resources dialog keeps the agent's own provider, then the signed-in ones, then the rest. Author: automapal-orcie-frontend.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderModels } from "../../src/api";
import { HireForm } from "../../src/HireForm";
import { setLocale } from "../../src/i18n";
import { ResourcesDialog } from "../../src/ResourcesDialog";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
// The server's order, Claude first, as the providers list sends it; Claude not signed in.
const PROVIDERS: ProviderModels[] = [
  { id: "claude", name: "Claude", signedIn: false, models: ["sonnet", "opus"], defaultModel: "sonnet" },
  { id: "deepseek", name: "DeepSeek", signedIn: true, models: ["deepseek-chat"], defaultModel: "deepseek-chat" },
  { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" },
];
const hire = (providers = PROVIDERS, onOpenSettings = vi.fn()) => {
  render(<HireForm agents={[]} takenNames={[]} loadProviders={async () => providers} onOpenSettings={onOpenSettings} onDone={vi.fn()} onSkip={() => undefined} onCancel={() => undefined} />);
  return { onOpenSettings };
};
const cards = () => [...document.querySelectorAll<HTMLElement>("[data-testid^=hire-ai-]")].filter((e) => e.tagName === "LABEL").map((e) => e.dataset.testid!.slice("hire-ai-".length));

describe("Hire: no default to Claude", () => {
  // The order is the contract's PROVIDERS key order (claude, openai, openrouter, deepseek, gemini), signed-in first, the same
  // as HR's server pick; the server's list order (here Claude, DeepSeek, OpenAI) doesn't decide it.
  it("preselects the first signed-in provider in the contract's order, not Claude, and lists the signed-in ones first", async () => {
    hire();
    await screen.findByTestId("hire-model");
    expect(screen.getByTestId("hire-ai-claude").querySelector("input")).not.toBeChecked();
    expect(screen.getByTestId("hire-ai-openai").querySelector("input")).toBeChecked();
    expect(screen.getByTestId("hire-provider-name")).toHaveTextContent("OpenAI");
    expect((screen.getByTestId("hire-model") as HTMLSelectElement).value).toBe("gpt-5.5");
    expect(cards()).toEqual(["openai", "deepseek", "claude"]);
  });
  it("a provider that isn't signed in says Sign in first, and that leads to Settings → AI providers", async () => {
    const { onOpenSettings } = hire();
    await screen.findByTestId("hire-model");
    expect(screen.getByTestId("hire-ai-claude").querySelector("input")).toBeDisabled();
    fireEvent.click(screen.getByTestId("hire-ai-signin-claude"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
  it("the Sign in first link is at full opacity; only the card's name and radio are dimmed", async () => {
    // The real stylesheet: opacity on the card or any box around the link would dim the link with it.
    const style = document.createElement("style");
    style.textContent = readFileSync(join(__dirname, "../..", "src", "styles.css"), "utf8");
    document.head.append(style);
    try {
      hire();
      await screen.findByTestId("hire-model");
      const card = screen.getByTestId("hire-ai-claude");
      const op = (e: Element) => Number(getComputedStyle(e).opacity || "1");
      for (let e: Element | null = screen.getByTestId("hire-ai-signin-claude"); e && e !== card.parentElement; e = e.parentElement) expect(op(e), e.className || e.tagName).toBe(1);
      expect(op(card.querySelector(".ai-card-name")!)).toBeLessThan(1);
      expect(op(card.querySelector("input")!)).toBeLessThan(1);
    } finally { style.remove(); }
  });
  it("Claude is preselected only when it is signed in and first", async () => {
    hire(PROVIDERS.map((p) => ({ ...p, signedIn: true })));
    await screen.findByTestId("hire-model");
    expect(screen.getByTestId("hire-ai-claude").querySelector("input")).toBeChecked();
  });
  it("in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    hire();
    await screen.findByTestId("hire-model");
    expect(screen.getByTestId("hire-ai-signin-claude")).toHaveTextContent("请先登录");
  });
});

describe("Resources: the agent's own provider, then the signed-in ones", () => {
  const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 8, memoryMinMb: 1024, memoryMaxMb: 12288, presets: [] };
  const cur = { cpus: 1, memoryMb: 2048, model: "deepseek-chat" };
  const load = async () => ({ host, models: ["deepseek-chat"], providerName: "DeepSeek", providerId: "deepseek", providers: PROVIDERS });
  it("keeps its own provider picked, puts Claude (not signed in) last with Sign in first, and links to Settings", async () => {
    const onOpenProviders = vi.fn(), onClose = vi.fn();
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={vi.fn(async () => undefined)} onClose={onClose} onOpenProviders={onOpenProviders} />);
    const pick = await screen.findByTestId("resources-provider-pick") as HTMLSelectElement;
    expect(pick.value).toBe("deepseek");
    // Its own provider first, then the signed-in ones and the rest, each in the contract's order.
    expect([...pick.options].map((o) => [o.value, o.disabled, o.textContent])).toEqual([["deepseek", false, "DeepSeek (now)"], ["openai", false, "OpenAI"], ["claude", true, "Claude (sign in first)"]]);
    expect(screen.getByTestId("resources-provider-signin")).toHaveTextContent("To move to Claude, sign in under Settings → AI providers first.");
    fireEvent.click(screen.getByTestId("resources-provider-settings"));
    expect(onClose).toHaveBeenCalled();
    expect(onOpenProviders).toHaveBeenCalled();
  });
  it("in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={vi.fn(async () => undefined)} onClose={() => undefined} />);
    expect(await screen.findByTestId("resources-provider-signin")).toHaveTextContent("要改用 Claude，请先在“设置 → AI 服务商”中登录。");
  });
});
