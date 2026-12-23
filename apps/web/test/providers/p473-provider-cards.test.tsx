// #473: each provider is a card with its own local icon (a letter mark for one with none), name, status chip and actions.
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProvidersSection } from "../../src/Providers";
import type { Api } from "../../src/api";

describe("Settings → AI providers: cards with icons (#473)", () => {
  it("every provider card has an icon, a name and a status; an unknown provider gets a letter mark", async () => {
    const list = [
      { id: "claude", label: "claude", signedIn: true }, { id: "openai", label: "openai", signedIn: false },
      { id: "gemini", label: "gemini", signedIn: false }, { id: "deepseek", label: "deepseek", signedIn: false },
      { id: "openrouter", label: "openrouter", signedIn: false }, { id: "zed", label: "Zed AI", signedIn: false },
    ];
    render(<ProvidersSection api={{ providers: vi.fn(async () => list) } as unknown as Api} onSignedOut={() => undefined} />);
    await screen.findByTestId("provider-state-claude");
    for (const id of ["claude", "openai", "gemini", "deepseek", "openrouter"]) {
      const card = screen.getByTestId(`provider-${id}`);
      expect(card.tagName).toBe("LI");
      const icon = screen.getByTestId(`provider-icon-${id}`);
      expect(card).toContainElement(icon);
      expect(icon.getAttribute("data-mark")).toBe(id);
      expect(icon.querySelector("svg")).not.toBeNull();
      expect(icon).toHaveAttribute("aria-hidden", "true");
    }
    const zed = screen.getByTestId("provider-icon-zed");
    expect(zed).toHaveAttribute("data-mark", "letter");
    expect(zed).toHaveTextContent("Z");
    expect(screen.getByTestId("provider-signout-claude")).toBeInTheDocument();
  });
});
