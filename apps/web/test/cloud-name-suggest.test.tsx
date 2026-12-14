// D118: the name step starts from a random, readable word-word-NN that says nothing about the owner, with "New suggestion";
// a suggestion the cloud says is taken is rolled again quietly (at most 3 times per click); a typed name is kept as typed.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CloudSection } from "../src/CloudSection";
import { suggestCloudName } from "../src/cloudName";
import { checkName, NAME_SUGGEST_ADJECTIVES as NAME_ADJECTIVES, NAME_SUGGEST_NOUNS as NAME_NOUNS } from "../src/contract";
import type { CloudStatus } from "../src/api";

const pickStep: CloudStatus = { offered: true, registered: true, signInReady: true, tunnel: "on" } as CloudStatus;
const api = (extra: Record<string, unknown> = {}) => ({ cloudStatus: vi.fn(async () => pickStep), cloudRegister: vi.fn(), cloudClaimName: vi.fn(async () => ({ state: "pending" as const })), ...extra });

describe("random cloud name", () => {
  it("is word-word-NN, 1000 picks all pass checkName, from the contract word lists only, by crypto not Math.random", () => {
    for (const w of [...NAME_ADJECTIVES, ...NAME_NOUNS]) expect(w).toMatch(/^[a-z]{3,8}$/);
    const mathRandom = vi.spyOn(Math, "random");
    const crypto = vi.spyOn(globalThis.crypto, "getRandomValues");
    for (let i = 0; i < 1000; i++) {
      const n = suggestCloudName();
      expect(n).toMatch(/^[a-z]+-[a-z]+-[1-9][0-9]$/);
      expect(checkName(n)).toBe("ok");
      const [a, b] = n.split("-");
      expect(NAME_ADJECTIVES).toContain(a);
      expect(NAME_NOUNS).toContain(b);
    }
    expect(mathRandom).not.toHaveBeenCalled();
    expect(crypto).toHaveBeenCalled();
    mathRandom.mockRestore(); crypto.mockRestore();
    expect(suggestCloudName((max) => max - 1)).toBe(`${NAME_ADJECTIVES.at(-1)}-${NAME_NOUNS.at(-1)}-99`);
    expect(new Set(Array.from({ length: 50 }, () => suggestCloudName())).size).toBeGreaterThan(40);
  });
  it("prefills the name step, and 'New suggestion' changes it", async () => {
    render(<CloudSection api={api() as never} onSignedOut={() => undefined} pollMs={0} />);
    const field = await screen.findByTestId("cloud-name") as HTMLInputElement;
    const first = field.value;
    expect(checkName(first)).toBe("ok");
    expect(screen.getByTestId("cloud-name-suggested")).toHaveTextContent("says nothing about you");
    for (let i = 0; i < 5 && field.value === first; i++) fireEvent.click(screen.getByTestId("cloud-name-suggest"));
    expect(field.value).not.toBe(first);
  });
  it("swaps a taken suggestion by itself, but keeps a typed name", async () => {
    const nameAvailability = vi.fn(async (n: string) => (n === "ann" || nameAvailability.mock.calls.length === 1 ? { available: false as const, reason: "taken" as const } : { available: true as const }));
    render(<CloudSection api={api({ nameAvailability }) as never} onSignedOut={() => undefined} pollMs={0} />);
    const field = await screen.findByTestId("cloud-name") as HTMLInputElement;
    const first = field.value;
    await waitFor(() => expect(field.value).not.toBe(first), { timeout: 3000 });
    fireEvent.change(field, { target: { value: "ann" } });
    expect(await screen.findByText("That name is taken.", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(field.value).toBe("ann");
    expect(screen.getByTestId("cloud-name-suggested")).toHaveTextContent("Want a random name");
    expect(screen.getByTestId("cloud-name-suggest")).toHaveTextContent("New suggestion");
  });
  it("rolls a taken suggestion again at most 3 times per click", async () => {
    const nameAvailability = vi.fn(async () => ({ available: false as const, reason: "taken" as const }));
    render(<CloudSection api={api({ nameAvailability }) as never} onSignedOut={() => undefined} pollMs={0} />);
    await screen.findByTestId("cloud-name");
    await waitFor(() => expect(nameAvailability).toHaveBeenCalledTimes(4), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 1200));
    expect(nameAvailability).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByTestId("cloud-name-suggest"));
    await waitFor(() => expect(nameAvailability).toHaveBeenCalledTimes(8), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 1200));
    expect(nameAvailability).toHaveBeenCalledTimes(8);
  }, 15000);
});
