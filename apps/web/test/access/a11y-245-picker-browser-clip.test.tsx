// #245 a11y pass [automapal-orcie-fe]: AgentPicker and Settings → Browser, for what earlier tests leave open (ClipText: d750 covers it).
// The picker's role describes its checkbox (two agents can share a name). A failed save in Settings → Browser is tied to Save
// by aria-describedby, and the "saved" status is mounted before it fills, so a screen reader says it. In en and zh-CN.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentPicker, type PickableAgent } from "../../src/AgentPicker";
import { BrowserSettingsSection } from "../../src/BrowserSettingsSection";
import { ApiError } from "../../src/api";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

const twins: PickableAgent[] = [
  { id: "a1", name: "Scout", role: "Researcher", status: "idle" },
  { id: "a2", name: "Scout", role: "Reviewer", status: "idle" },
  { id: "a3", name: "Dev", status: "idle" },
];

type Cap = { maxMb: number; limitMb: number };
const cap = (set: (n: number) => Promise<number> = async (n) => n) => ({
  browserDownloadCap: vi.fn(async (): Promise<Cap> => ({ maxMb: 100, limitMb: 10240 })), setBrowserDownloadCap: vi.fn(set),
});

describe.each(["en", "zh-CN"] as const)("#245 in %s", (loc) => {
  it("AgentPicker: each checkbox is described by its role, so two agents named alike differ", () => {
    act(() => setLocale(loc));
    render(<AgentPicker agents={twins} checked={() => false} onToggle={vi.fn()} testId="pick" idPrefix="p" />);
    const boxes = screen.getAllByRole("checkbox", { name: "Scout" });
    expect(boxes).toHaveLength(2);
    expect(boxes.map((b) => (b as HTMLInputElement).dataset.agent)).toEqual(["a1", "a2"]);
    expect(boxes[0]).toHaveAccessibleDescription("Researcher");
    expect(boxes[1]).toHaveAccessibleDescription("Reviewer");
    expect(screen.getByRole("checkbox", { name: "Dev" })).not.toHaveAttribute("aria-describedby");
  });

  it("Settings → Browser: a failed save is the description of Save, and clears with the next edit", async () => {
    act(() => setLocale(loc));
    render(<BrowserSettingsSection api={cap(async () => { throw new ApiError(500, "internal"); })} onSignedOut={vi.fn()} />);
    const input = await screen.findByTestId("browser-cap");
    fireEvent.change(input, { target: { value: "500" } });
    const save = screen.getByTestId("browser-cap-save");
    fireEvent.click(save);
    const note = await screen.findByTestId("browser-cap-note");
    expect(note).toHaveAttribute("role", "alert");
    await waitFor(() => expect(save).toHaveAttribute("aria-describedby", note.id));
    expect(save).toHaveAccessibleDescription(note.textContent ?? "");
    fireEvent.change(input, { target: { value: "600" } });
    expect(save).not.toHaveAttribute("aria-describedby");
  });

  it("Settings → Browser: the saved status is in the page before it fills, and fills in this language", async () => {
    act(() => setLocale(loc));
    let done: (n: number) => void = () => {};
    render(<BrowserSettingsSection api={cap(() => new Promise((r) => { done = r; }))} onSignedOut={vi.fn()} />);
    const input = await screen.findByTestId("browser-cap");
    const status = screen.getByRole("status");
    expect(status).toBeEmptyDOMElement();
    fireEvent.change(input, { target: { value: "500" } });
    fireEvent.click(screen.getByTestId("browser-cap-save"));
    await act(async () => { done(500); });
    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveTextContent(loc === "en" ? "Saved" : "已保存");
    expect(status).toHaveAttribute("data-testid", "browser-cap-note");
  });
});
