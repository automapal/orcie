// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SharedNameSection, SHARED_NAME_TEXT } from "../../src/SharedNameSection";
import { Api, ApiError } from "../../src/api";

const fake = (over: Partial<Record<"sharedName" | "setSharedName", unknown>>) => ({ sharedName: vi.fn().mockResolvedValue(""), setSharedName: vi.fn(), ...over }) as unknown as Api;

describe("Your name in shared rooms (D105)", () => {
  it("is empty by default, shows the own-name placeholder, and Save is off until something changes", async () => {
    render(<SharedNameSection api={fake({})} onSignedOut={vi.fn()} />);
    const input = await screen.findByTestId("shared-name-input") as HTMLInputElement;
    expect(input.value).toBe(""); expect(input.placeholder).toBe("Your own name");
    expect((screen.getByTestId("shared-name-save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId("shared-name-clear")).toBeNull();
    expect(screen.getByText(SHARED_NAME_TEXT.help)).toBeTruthy();
  });
  it("saves the trimmed name and shows what the server stored", async () => {
    const set = vi.fn().mockResolvedValue("Sam");
    render(<SharedNameSection api={fake({ setSharedName: set })} onSignedOut={vi.fn()} />);
    fireEvent.change(await screen.findByTestId("shared-name-input"), { target: { value: "  Sam  " } });
    fireEvent.click(screen.getByTestId("shared-name-save"));
    await waitFor(() => expect(set).toHaveBeenCalledWith("Sam"));
    expect((await screen.findByTestId("shared-name-note")).textContent).toBe(SHARED_NAME_TEXT.saved);
    expect(screen.getByTestId("shared-name-clear")).toBeTruthy();
  });
  it("Clear sends an empty name and says posts use the owner's own name", async () => {
    const set = vi.fn().mockResolvedValue("");
    render(<SharedNameSection api={fake({ sharedName: vi.fn().mockResolvedValue("Sam"), setSharedName: set })} onSignedOut={vi.fn()} />);
    fireEvent.click(await screen.findByTestId("shared-name-clear"));
    await waitFor(() => expect(set).toHaveBeenCalledWith(""));
    expect((await screen.findByTestId("shared-name-note")).textContent).toBe(SHARED_NAME_TEXT.cleared);
  });
  it("over 60 characters: says so and won't save", async () => {
    const set = vi.fn();
    render(<SharedNameSection api={fake({ setSharedName: set })} onSignedOut={vi.fn()} />);
    fireEvent.change(await screen.findByTestId("shared-name-input"), { target: { value: "x".repeat(61) } });
    expect(screen.getByTestId("shared-name-long").textContent).toBe(SHARED_NAME_TEXT.tooLong);
    expect((screen.getByTestId("shared-name-save") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("shared-name-input"), { target: { value: "x".repeat(60) } });
    expect(screen.queryByTestId("shared-name-long")).toBeNull();
  });
  it("puts the server's refusals in words (bad_name, 2fa_setup_required)", async () => {
    for (const [code, text] of [["bad_name", SHARED_NAME_TEXT.bad], ["name_too_long", SHARED_NAME_TEXT.tooLong], ["2fa_setup_required", SHARED_NAME_TEXT.needs2fa]] as const) {
      const { unmount } = render(<SharedNameSection api={fake({ setSharedName: vi.fn().mockRejectedValue(new ApiError(code === "2fa_setup_required" ? 403 : 400, code)) })} onSignedOut={vi.fn()} />);
      fireEvent.change(await screen.findByTestId("shared-name-input"), { target: { value: "sam@example.org" } });
      fireEvent.click(screen.getByTestId("shared-name-save"));
      expect((await screen.findByTestId("shared-name-note")).textContent).toBe(text);
      unmount();
    }
  });
  it("shows nothing when the server doesn't serve the setting", async () => {
    const sharedName = vi.fn().mockResolvedValue(undefined);
    const { container } = render(<SharedNameSection api={fake({ sharedName })} onSignedOut={vi.fn()} />);
    await waitFor(() => expect(sharedName).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
  it("api: GET and PUT /api/settings/room-name with exactly {name}; null reads as unset; 404 reads as not served", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    let first = true;
    const f = vi.fn(async (u: RequestInfo | URL, i?: RequestInit) => { calls.push([String(u), i]); if (String(u) === "/api/session") return json({ csrfToken: "t" });
      if (i?.method === "PUT") return json({ name: "Sam" }); if (first) { first = false; return json({ error: "nf" }, 404); } return json({ name: calls.filter(([u]) => u === "/api/settings/room-name").length > 2 ? null : "Sam" }); });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.sharedName()).toBeUndefined();
    expect(await api.sharedName()).toBe("Sam");
    expect(await api.setSharedName("Sam")).toBe("Sam");
    const put = calls.find(([, i]) => i?.method === "PUT")!;
    expect(put[0]).toBe("/api/settings/room-name");
    expect(JSON.parse(String(put[1]!.body))).toEqual({ name: "Sam" });
    expect(await api.sharedName()).toBe("");
  });
});
