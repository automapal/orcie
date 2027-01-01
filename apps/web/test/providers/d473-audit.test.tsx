// #473 acceptance audit [automapal-orcie-fe]: Settings → AI providers shows one card per provider, each with its icon (owner #487;
// done in PR 492). One test per point of the issue. Two gaps, marked it.fails:
//  - 4b: the sign-in status is coloured text (.provider-state), not a chip (no padding, border, background or rounded edge);
//  - 8: the new test id provider-icon-<id> is not listed in docs/spec/08 §1.2.
// Both closed by Q105 [automapal-orcie-fe-3]: .provider-state is now a rounded, padded chip; spec 08 §1.2 lists provider-icon-<id>.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProvidersSection } from "../../src/Providers";
import { setLocale } from "../../src/i18n";
import type { Api } from "../../src/api";

const repo = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");
const css = src("apps/web/src/styles.css");
const rule = (sel: string) => css.split("\n").find((l) => l.startsWith(`${sel} {`)) ?? "";
const FIVE = ["claude", "openai", "gemini", "deepseek", "openrouter"];
const LIST = [...FIVE.map((id) => ({ id, label: id, signedIn: id === "claude" })), { id: "zed", label: "Zed AI", signedIn: false }];
const show = async () => {
  render(<ProvidersSection api={{ providers: vi.fn(async () => LIST) } as unknown as Api} onSignedOut={() => undefined} />);
  await screen.findByTestId("provider-state-claude");
};

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

describe("#473 audit: provider cards with icons", () => {
  it("1. a grid of cards: 2 columns by default (1280), 1 column under 700px (390)", async () => {
    expect(rule(".provider-list")).toMatch(/display: grid;.*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
    expect(css).toMatch(/@media \(max-width: 700px\) \{ \.provider-list \{ grid-template-columns: minmax\(0, 1fr\); \} \}/);
    expect(rule(".provider-row")).toMatch(/border: 1px solid var\(--line\); border-radius: 8px/);
    await show();
    expect(screen.getAllByRole("listitem").filter((li) => li.classList.contains("provider-row"))).toHaveLength(LIST.length);
  });

  it("2. Claude, OpenAI, Gemini, DeepSeek and OpenRouter each get their own local SVG mark, with no remote fetch", async () => {
    await show();
    const paths = new Set<string>();
    for (const id of FIVE) {
      const icon = screen.getByTestId(`provider-icon-${id}`);
      expect(screen.getByTestId(`provider-${id}`)).toContainElement(icon);
      expect(icon).toHaveAttribute("data-mark", id);
      const svg = icon.querySelector("svg")!;
      expect(svg).not.toBeNull();
      expect(svg.querySelector("image, use, [href]")).toBeNull();
      paths.add(svg.innerHTML);
    }
    expect(paths.size).toBe(FIVE.length);
    const icons = src("apps/web/src/Icons.tsx");
    expect(icons).toMatch(/export function ProviderIcon/);
    expect(icons).not.toMatch(/https?:\/\//);
  });

  it("3. a provider with no mark gets a neutral letter mark", async () => {
    await show();
    const zed = screen.getByTestId("provider-icon-zed");
    expect(zed).toHaveAttribute("data-mark", "letter");
    expect(zed.querySelector("svg")).toBeNull();
    expect(zed).toHaveTextContent(/^Z$/);
  });

  it("4a. each card shows its icon, name, status and the same actions as before", async () => {
    await show();
    const card = screen.getByTestId("provider-claude");
    expect(card).toHaveTextContent(/Claude/);
    expect(card).toContainElement(screen.getByTestId("provider-state-claude"));
    expect(card).toContainElement(screen.getByTestId("provider-signout-claude"));
    expect(screen.queryByTestId("provider-signout-openai")).toBeNull();
    expect(screen.getByTestId("provider-openai")).toContainElement(screen.getByTestId("provider-signin-openai"));
  });

  // Closed by Q105 [automapal-orcie-fe-3]
  it("4b. gap: the sign-in status is shown as a chip", () => {
    // .provider-state only sets a font size and a colour: it reads as plain text, not a chip.
    expect(rule(".provider-state")).toMatch(/border-radius/);
    expect(rule(".provider-state")).toMatch(/padding/);
  });

  it("5. en and zh-CN: the status reads in the chosen language", async () => {
    const zh = JSON.parse(src("apps/web/src/i18n/zh-CN.json")) as Record<string, string>;
    act(() => setLocale("zh-CN"));
    await show();
    expect(screen.getByTestId("provider-state-claude")).toHaveTextContent(zh["settings.providers.state.signedIn"]!);
    expect(screen.getByTestId("provider-state-openai")).toHaveTextContent(zh["settings.providers.state.notSignedIn"]!);
    expect(screen.getByTestId("provider-signout-claude")).toHaveTextContent(zh["settings.providers.signOut"]!);
  });

  it("6. no layout shift when the status changes: the card head reserves the Sign out button's height", () => {
    expect(rule(".provider-head")).toMatch(/min-height: 44px/);
    expect(rule(".provider-icon")).toMatch(/flex: none; width: 40px; height: 40px/);
    expect(css).toMatch(/\.provider-head \.provider-signout \{[^}]*min-height: 32px/);
    expect(css).toMatch(/@media \(max-width: 700px\) \{ \.provider-head \.provider-signout, \.provider-confirm button \{ min-height: 44px; \} \}/);
  });

  it("7. tests: a web card test and an e2e screenshot at 1280 and 390 in en and zh-CN", () => {
    expect(src("apps/web/test/providers/p473-provider-cards.test.tsx")).toMatch(/letter mark/);
    const e2e = src("packages/e2e/tests/provider-cards-ui.spec.ts");
    expect(e2e).toMatch(/\["en", "zh-CN"\]/);
    expect(e2e).toMatch(/\[\[1280, 800, 2\], \[390, 844, 1\]\]/);
    expect(e2e).toMatch(/page\.screenshot\(/);
  });

  // Closed by Q105 [automapal-orcie-fe-3]
  it("8. gap: the new test id provider-icon-<id> is listed in docs/spec/08 §1.2", () => {
    expect(src("docs/spec/08-clients-web-and-mobile.md")).toMatch(/provider-icon-/);
  });
});
