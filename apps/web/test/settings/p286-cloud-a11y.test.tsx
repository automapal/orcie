// #286 [automapal-orcie-fe-2]: Settings → Cloud. A busy Connect stays focusable and sends once, a failed Connect keeps focus on
// Connect, and the copy and name-check answers each have a live region that is there before they change.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CloudSection } from "../../src/CloudSection";
import { ApiError, type CloudStatus } from "../../src/api";
import { NAME_DOMAIN } from "../../src/contract";

function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: unknown) => void; const p = new Promise<T>((r, j) => { resolve = r; reject = j; }); return { p, resolve, reject }; }
const fresh: CloudStatus = { offered: true, registered: false, signInReady: false };
const ADDR = `https://ann.${NAME_DOMAIN}`;

describe("#286 Settings → Cloud a11y", () => {
  it("a busy Connect is aria-disabled, keeps focus, sends once; a refusal leaves focus on Connect", async () => {
    const d = deferred<string>();
    const api = { cloudStatus: vi.fn(async () => fresh), cloudRegister: vi.fn(() => d.p), cloudClaimName: vi.fn() };
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    const go = await screen.findByTestId("cloud-connect");
    go.focus(); fireEvent.click(go);
    await waitFor(() => expect(screen.getByTestId("cloud-connect")).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("cloud-connect")).not.toBeDisabled();
    expect(screen.getByTestId("cloud-connect")).toHaveFocus();
    fireEvent.click(screen.getByTestId("cloud-connect"));
    expect(api.cloudRegister).toHaveBeenCalledTimes(1);
    await act(async () => { d.reject(new ApiError(503, "cloud_unreachable")); await d.p.catch(() => undefined); });
    await waitFor(() => expect(screen.getByTestId("cloud-connect")).toHaveAttribute("aria-disabled", "false"));
    expect(screen.getByTestId("cloud-connect")).toHaveFocus();
  });

  it("the address copy answer has a status region from the start, and Copy keeps its name", async () => {
    const api = { cloudStatus: vi.fn(async (): Promise<CloudStatus> => ({ offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: ADDR, tunnel: "on" })), cloudRegister: vi.fn(), cloudClaimName: vi.fn() };
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    const status = await screen.findByTestId("cloud-address-copied");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    expect(status).toHaveClass("sr-only");
    fireEvent.click(screen.getByTestId("cloud-address-copy"));
    await waitFor(() => expect(screen.getByTestId("cloud-address-copied")).toHaveTextContent("Copied"));
    expect(screen.getByTestId("cloud-address-copy")).toHaveTextContent("Copy");
  });

  it("the cloud's name answer is read out in its own status region; the typing hint is not", async () => {
    const nameAvailability = vi.fn(async (n: string) => (n === "free1" ? { available: true as const } : { available: false as const, reason: "taken" as const }));
    const status: CloudStatus = { offered: true, registered: true, signInReady: true, nameState: "none" };
    render(<CloudSection api={{ cloudStatus: vi.fn(async () => status), cloudRegister: vi.fn(), cloudClaimName: vi.fn(), nameAvailability }} onSignedOut={() => undefined} pollMs={0} />);
    const field = await screen.findByTestId("cloud-name");
    expect(screen.getByTestId("cloud-name-avail")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("cloud-name-avail")).toHaveTextContent("");
    expect(screen.getByTestId("cloud-name-hint")).not.toHaveAttribute("role", "status");
    fireEvent.change(field, { target: { value: "taken1" } });
    await waitFor(() => expect(screen.getByTestId("cloud-name-avail")).toHaveTextContent("That name is taken."));
    fireEvent.change(field, { target: { value: "free1" } });
    await waitFor(() => expect(screen.getByTestId("cloud-name-avail")).toHaveTextContent("That name is free."));
  });
});
