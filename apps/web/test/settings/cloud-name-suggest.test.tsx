// Owner's small-UX item: the name step starts from a random, readable word-word-NN that says nothing about the owner, with
// "get another"; a suggestion the cloud says is taken is swapped by itself; a typed name is kept as typed.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CloudSection } from "../../src/CloudSection";
import { NAME_ADJECTIVES, NAME_NOUNS, suggestCloudName } from "../../src/cloudName";
import { checkName } from "../../src/contract";
import type { CloudStatus } from "../../src/api";

const pickStep: CloudStatus = { offered: true, registered: true, signInReady: true, tunnel: "on" } as CloudStatus;
const api = (extra: Record<string, unknown> = {}) => ({ cloudStatus: vi.fn(async () => pickStep), cloudRegister: vi.fn(), cloudClaimName: vi.fn(async () => ({ state: "pending" as const })), ...extra });

describe("random cloud name", () => {
  it("is word-word-NN, always a valid name, from the word lists only", () => {
    for (let i = 0; i < 500; i++) {
      const n = suggestCloudName();
      expect(n).toMatch(/^[a-z]+-[a-z]+-[1-9][0-9]$/);
      expect(checkName(n)).toBe("ok");
      const [a, b] = n.split("-");
      expect(NAME_ADJECTIVES).toContain(a);
      expect(NAME_NOUNS).toContain(b);
    }
    expect(suggestCloudName((max) => max - 1)).toBe(`${NAME_ADJECTIVES.at(-1)}-${NAME_NOUNS.at(-1)}-99`);
    expect(new Set(Array.from({ length: 50 }, () => suggestCloudName())).size).toBeGreaterThan(40);
  });
  it("prefills the name step, and 'Get another' changes it", async () => {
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
    await waitFor(() => expect(field.value).not.toBe(first), { timeout: 15_000 });
    fireEvent.change(field, { target: { value: "ann" } });
    await waitFor(() => expect(screen.getByTestId("cloud-name-hint")).toHaveTextContent("That name is taken."), { timeout: 15_000 });
    expect(field.value).toBe("ann");
    expect(screen.getByTestId("cloud-name-suggest")).toHaveTextContent("Suggest one");
  });
});
