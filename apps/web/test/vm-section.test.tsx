import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VmSection } from "../src/VmSection";
import { ApiError } from "../src/api";
import { normalizeVmStatus } from "../src/vm";
import type { VmStatus } from "../src/contract";

// D75: Settings → Docker VM, against a fake API shaped like the contract (packages/contract/src/system-vm.ts).

const detail = {
  host: { cpus: 10, memGiB: 32 },
  vm: { cpus: 4, memGiB: 8, diskGiB: 100, memUsedGiB: 5.2, diskUsedGiB: 90 },
  defaults: { cpus: 4, memGiB: 12, diskGiB: 200 },
  recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
  agentsCeiling: { cpus: 12, memGiB: 20 },
  alsoStops: [{ kind: "orcie-stack" as const, name: "acceptance", count: 3 }, { kind: "container" as const, name: "postgres-dev" }],
};
const ok = (o: Partial<VmStatus> = {}): VmStatus => ({ runtime: "colima", state: "ok", warnings: [], diskFreeGiB: 10, detail, ...o });

function fake(states: VmStatus[], resize: () => Promise<{ restartAt: string; alsoStops: [] }> = async () => ({ restartAt: "2026-12-06T10:00:00Z", alsoStops: [] })) {
  let i = 0;
  return { vmStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!), vmResize: vi.fn(resize) };
}

describe("VmSection (D75)", () => {
  it("without two-step sign-in: the low-disk warning and the free disk show, sizes and Resize don't", async () => {
    const onNeed = vi.fn();
    const { detail: _d, ...noDetail } = ok({ warnings: ["low_disk"], diskFreeGiB: 9.5 });
    render(<VmSection api={fake([noDetail])} onSignedOut={() => undefined} onNeedTwoFactor={onNeed} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-warning-low-disk").textContent).toContain("9.5 GB free"));
    expect(screen.getByTestId("vm-section").textContent).toContain("9.5 GB of disk free");
    expect(screen.getByTestId("vm-2fa").textContent).toContain("Turn on two-step sign-in to see the full sizes and to resize");
    expect(screen.queryByTestId("vm-facts")).toBeNull();
    expect(screen.queryByTestId("vm-resize")).toBeNull();
    fireEvent.click(screen.getByTestId("vm-2fa-setup"));
    expect(onNeed).toHaveBeenCalled();
  });

  it("steppers are whole numbers capped at the recommended maximum, and the disk can't go below its size", async () => {
    render(<VmSection api={fake([ok()])} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-facts").textContent).toContain("10 CPUs, 32 GB memory"));
    expect(screen.getByTestId("vm-resize")).toBeDisabled();
    expect(screen.getByTestId("vm-disk-less")).toBeDisabled();
    for (let n = 0; n < 10; n++) fireEvent.click(screen.getByTestId("vm-cpus-more"));
    expect(screen.getByTestId("vm-cpus-value").textContent).toBe("8 ");
    expect(screen.getByTestId("vm-cpus-more")).toBeDisabled();
    fireEvent.click(screen.getByTestId("vm-disk-more"));
    expect(screen.getByTestId("vm-disk-value").textContent).toBe("101 GB");
    expect(screen.getByTestId("vm-resize")).toBeEnabled();
  });

  it("Resize confirms first, naming what else stops, then sends the new size with confirm and follows the restart to ok", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const api = fake([ok(), ok({ state: "restarting" }), ok({ detail: { ...detail, vm: { ...detail.vm, memGiB: 9 } } })]);
      render(<VmSection api={api} onSignedOut={() => undefined} />);
      await waitFor(() => expect(screen.getByTestId("vm-resize")).toBeInTheDocument());
      fireEvent.click(screen.getByTestId("vm-mem-more"));
      fireEvent.click(screen.getByTestId("vm-resize"));
      const items = [...screen.getByTestId("vm-also-stops").querySelectorAll("li")].map((li) => li.textContent);
      expect(items).toEqual(["Orcie stack acceptance (3 containers)", "Container postgres-dev"]);
      expect(api.vmResize).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId("vm-resize-now"));
      await waitFor(() => expect(screen.getByTestId("vm-restarting")).toBeInTheDocument());
      expect(api.vmResize).toHaveBeenCalledWith({ cpus: 4, memGiB: 9, diskGiB: 100 });
      await act(async () => { vi.advanceTimersByTime(5_000); });
      expect(screen.getByTestId("vm-restarting")).toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(5_000); });
      await waitFor(() => expect(screen.getByTestId("vm-note").textContent).toContain("restarted with its new size"));
      expect(screen.queryByTestId("vm-restarting")).toBeNull();
      expect(screen.getByTestId("vm-mem-value").textContent).toBe("9 GB");
    } finally { vi.useRealTimers(); }
  });

  it("a restart that ends failed says why; one that runs past five minutes says Still restarting with a way to check again", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      const api = fake([ok(), ok({ state: "restarting" })]);
      render(<VmSection api={api} onSignedOut={() => undefined} />);
      await waitFor(() => expect(screen.getByTestId("vm-resize")).toBeInTheDocument());
      fireEvent.click(screen.getByTestId("vm-cpus-more"));
      fireEvent.click(screen.getByTestId("vm-resize"));
      fireEvent.click(screen.getByTestId("vm-resize-now"));
      await waitFor(() => expect(screen.getByTestId("vm-restarting")).toBeInTheDocument());
      await act(async () => { vi.advanceTimersByTime(5 * 60_000 + 5_000); });
      await waitFor(() => expect(screen.getByTestId("vm-restarting").textContent).toContain("Still restarting"));
      api.vmStatus.mockResolvedValue(ok({ state: "failed", reason: "colima didn't start" }));
      fireEvent.click(screen.getByTestId("vm-retry"));
      await act(async () => { vi.advanceTimersByTime(5_000); });
      await waitFor(() => expect(screen.getByTestId("vm-note").textContent).toBe("Resizing didn't finish: colima didn't start."));
    } finally { vi.useRealTimers(); }
  });

  it("an ok from before the restart began isn't reported as done; the page waits for restarting or the new size", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const api = fake([ok(), ok(), ok({ state: "restarting" }), ok({ detail: { ...detail, vm: { ...detail.vm, cpus: 5 } } })]);
      render(<VmSection api={api} onSignedOut={() => undefined} />);
      await waitFor(() => expect(screen.getByTestId("vm-resize")).toBeInTheDocument());
      fireEvent.click(screen.getByTestId("vm-cpus-more"));
      fireEvent.click(screen.getByTestId("vm-resize"));
      fireEvent.click(screen.getByTestId("vm-resize-now"));
      await waitFor(() => expect(screen.getByTestId("vm-restarting")).toBeInTheDocument());
      await act(async () => { vi.advanceTimersByTime(5_000); }); // still the old "ok": not done
      expect(screen.getByTestId("vm-restarting")).toBeInTheDocument();
      expect(screen.queryByTestId("vm-note")).toBeNull();
      await act(async () => { vi.advanceTimersByTime(5_000); }); // restarting
      await act(async () => { vi.advanceTimersByTime(5_000); }); // ok with the new size
      await waitFor(() => expect(screen.getByTestId("vm-note").textContent).toContain("restarted with its new size"));
    } finally { vi.useRealTimers(); }
  });

  it("odd sizes from the runtime start as whole numbers in range, and a size above the maximum says so", async () => {
    const odd = { ...detail, vm: { ...detail.vm, cpus: 10, memGiB: 7.8, diskGiB: 99.5 } };
    render(<VmSection api={fake([ok({ detail: odd })])} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-cpus-value").textContent).toBe("8 "));
    expect(screen.getByTestId("vm-mem-value").textContent).toBe("8 GB");
    expect(screen.getByTestId("vm-disk-value").textContent).toBe("100 GB");
    expect(screen.getByTestId("vm-cpus-above").textContent).toBe("Now 10, above the recommended maximum; resizing sets it to 8.");
    expect(screen.queryByTestId("vm-mem-above")).toBeNull();
    expect(screen.getByTestId("vm-disk-less")).toBeDisabled();
  });

  it("a refused resize says why in plain words and doesn't start following", async () => {
    const api = fake([ok()], async () => { throw new ApiError(409, "busy"); });
    render(<VmSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-resize")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("vm-cpus-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    fireEvent.click(screen.getByTestId("vm-resize-now"));
    await waitFor(() => expect(screen.getByTestId("vm-note").textContent).toBe("A resize is already running. Wait for it to finish."));
    expect(screen.queryByTestId("vm-restarting")).toBeNull();
  });

  it("not Colima: sizes show, Resize doesn't", async () => {
    render(<VmSection api={fake([ok({ runtime: "docker-desktop" })])} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-not-colima")).toBeInTheDocument());
    expect(screen.queryByTestId("vm-resize")).toBeNull();
  });
});

describe("normalizeVmStatus", () => {
  it("drops unknown warnings, a reason when not failed, and a half-filled detail; rejects a missing runtime", () => {
    const v = normalizeVmStatus({ runtime: "colima", state: "ok", reason: "x", warnings: ["low_disk", "evil"], diskFreeGiB: 3, detail: { host: { cpus: 1 } } });
    expect(v).toEqual({ runtime: "colima", state: "ok", warnings: ["low_disk"], diskFreeGiB: 3 });
    expect(normalizeVmStatus({ state: "ok", warnings: [], diskFreeGiB: 3 })).toBeUndefined();
    expect(normalizeVmStatus({ ...ok(), detail: { ...detail, alsoStops: [{ kind: "x", name: "a" }, { kind: "container", name: "" }] } })?.detail?.alsoStops).toEqual([]);
  });
});

describe("VmHomeBanner (D75)", () => {
  it("shows the warnings with a way to Settings, and nothing when there are none", async () => {
    const { VmHomeBanner } = await import("../src/VmSection");
    const open = vi.fn();
    const { detail: _d, ...noDetail } = ok({ warnings: ["low_disk", "overcommit"], diskFreeGiB: 4 });
    const r = render(<VmHomeBanner api={fake([noDetail])} onOpenSettings={open} everyMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-warning-low-disk").textContent).toContain("4 GB free"));
    expect(screen.getByTestId("vm-warning-overcommit")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("vm-home-open"));
    expect(open).toHaveBeenCalled();
    r.unmount();
    render(<VmHomeBanner api={fake([ok()])} everyMs={0} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId("vm-home-banner")).toBeNull();
  });
});
