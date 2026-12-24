import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { VmSection } from "../../src/VmSection";
import { ApiError } from "../../src/api";
import { normalizeVmStatus } from "../../src/vm";
import type { VmDetail, VmStatus } from "../../src/contract";

// D75: Settings → Docker VM, against a fake API shaped like the contract (packages/contract/src/system-vm.ts).

const detail = {
  host: { cpus: 10, memGiB: 32 },
  vm: { cpus: 4, memGiB: 8, diskGiB: 100, memUsedGiB: 5.2, diskUsedGiB: 90 },
  defaults: { cpus: 4, memGiB: 12, diskGiB: 200 },
  recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
  agentsCeiling: { cpus: 12, memGiB: 20 },
  alsoStops: [{ kind: "orcie-stack" as const, name: "acceptance", count: 3 }, { kind: "container" as const, name: "postgres-dev" }],
  others: [] as VmDetail["others"], browsers: 0, suggestedMemGiB: 0,
};
const ok = (o: Partial<VmStatus> = {}): VmStatus => ({ runtime: "colima", state: "ok", warnings: [], diskFreeGiB: 10, detail, ...o });

function fake(states: VmStatus[], resize: () => Promise<{ restartAt: string; alsoStops: [] }> = async () => ({ restartAt: "2026-12-06T10:00:00Z", alsoStops: [] })) {
  let i = 0;
  return { vmStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!), vmResize: vi.fn(resize) };
}

describe("VmSection (D75)", () => {
  it("without sizes from the server: the low-disk warning and the free disk show, sizes and Resize don't, and nothing asks for two-step sign-in (D94)", async () => {
    const { detail: _d, ...noDetail } = ok({ warnings: ["low_disk"], diskFreeGiB: 9.5 });
    render(<VmSection api={fake([noDetail])} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-warning-low-disk").textContent).toContain("9.5 GB free"));
    expect(screen.getByTestId("vm-section").textContent).toContain("9.5 GB of disk free");
    expect(screen.getByTestId("vm-section").textContent).not.toMatch(/two-step/i);
    expect(screen.queryByTestId("vm-facts")).toBeNull();
    expect(screen.queryByTestId("vm-resize")).toBeNull();
  });

  it("steppers are whole numbers capped at the recommended maximum, and the disk can't go below its size", async () => {
    render(<VmSection api={fake([ok()])} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-facts").textContent).toContain("10 CPUs, 32 GB memory"));
    expect(screen.getByTestId("vm-resize")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("vm-disk-less")).toHaveAttribute("aria-disabled", "true");
    for (let n = 0; n < 10; n++) fireEvent.click(screen.getByTestId("vm-cpus-more"));
    expect(screen.getByTestId("vm-cpus-value").textContent).toBe("8 ");
    expect(screen.getByTestId("vm-cpus-more")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByTestId("vm-disk-more"));
    expect(screen.getByTestId("vm-disk-value").textContent).toBe("101 GB");
    expect(screen.getByTestId("vm-resize")).toHaveAttribute("aria-disabled", "false");
  });

  it("Resize confirms first, naming what else stops, then sends the new size with confirm and follows the restart to ok", async () => {
    // Real timers at a fast pace: fake setInterval with waitFor was flaky under CI load.
    const api = fake([ok(), ok({ state: "restarting" }), ok({ detail: { ...detail, vm: { ...detail.vm, memGiB: 9 } } })]);
    render(<VmSection api={api} onSignedOut={() => undefined} pollMs={10} />);
    await waitFor(() => expect(screen.getByTestId("vm-resize")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("vm-mem-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    const items = [...screen.getByTestId("vm-also-stops").querySelectorAll("li")].map((li) => li.textContent);
    expect(items).toEqual(["Orcie stack acceptance (3 containers)", "Container postgres-dev"]);
    expect(api.vmResize).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("vm-resize-now"));
    await waitFor(() => expect(api.vmResize).toHaveBeenCalledWith({ cpus: 4, memGiB: 9, diskGiB: 100 }));
    await waitFor(() => expect(screen.getByTestId("vm-note").textContent).toContain("restarted with its new size"));
    expect(screen.queryByTestId("vm-restarting")).toBeNull();
    expect(screen.getByTestId("vm-mem-value").textContent).toBe("9 GB");
  });

  it("a restart that ends failed says why; one that runs past five minutes says Still restarting with a way to check again", async () => {
    // Real timers at a fast pace (poll 10 ms, "slow" after 60 ms): faking Date and setInterval together made waitFor flaky.
    const api = fake([ok(), ok({ state: "restarting" })]);
    render(<VmSection api={api} onSignedOut={() => undefined} pollMs={10} slowMs={60} />);
    await waitFor(() => expect(screen.getByTestId("vm-resize")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("vm-cpus-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    fireEvent.click(screen.getByTestId("vm-resize-now"));
    await waitFor(() => expect(screen.getByTestId("vm-restarting")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("vm-restarting").textContent).toContain("Still restarting"));
    api.vmStatus.mockResolvedValue(ok({ state: "failed", reason: "colima didn't start" }));
    fireEvent.click(screen.getByTestId("vm-retry"));
    await waitFor(() => expect(screen.getByTestId("vm-note").textContent).toBe("Resizing didn't finish: colima didn't start."));
    expect(screen.queryByTestId("vm-restarting")).toBeNull();
  });

  it("an ok from before the restart began isn't reported as done; the page waits for restarting or the new size", async () => {
    // Each answer records whether success was already shown; it may show only once "restarting" or the new size was seen.
    const seq = [ok(), ok(), ok(), ok({ state: "restarting" }), ok({ detail: { ...detail, vm: { ...detail.vm, cpus: 5 } } })];
    const shownAt: boolean[] = [];
    let i = 0;
    const api = fake([ok()]);
    api.vmStatus.mockImplementation(async () => { shownAt.push(screen.queryByTestId("vm-note") !== null); return seq[Math.min(i++, seq.length - 1)]!; });
    render(<VmSection api={api} onSignedOut={() => undefined} pollMs={10} />);
    await waitFor(() => expect(screen.getByTestId("vm-resize")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("vm-cpus-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    fireEvent.click(screen.getByTestId("vm-resize-now"));
    await waitFor(() => expect(screen.getByTestId("vm-note").textContent).toContain("restarted with its new size"));
    expect(shownAt.slice(0, 5)).toEqual([false, false, false, false, false]); // not after the old "ok"s, only after the new size
  });

  it("odd sizes start rounded down like the server reads them; a size above the maximum stays unless lowered, so a disk-only grow keeps it", async () => {
    const odd = { ...detail, vm: { ...detail.vm, cpus: 10, memGiB: 7.8, diskGiB: 99.6 } };
    const api = fake([ok({ detail: odd })]);
    render(<VmSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-cpus-value").textContent).toBe("10 "));
    expect(screen.getByTestId("vm-mem-value").textContent).toBe("7 GB");
    expect(screen.getByTestId("vm-disk-value").textContent).toBe("99 GB");
    expect(screen.getByTestId("vm-cpus-above").textContent).toBe("Now 10, above the recommended maximum of 8. It stays as is unless you lower it.");
    expect(screen.getByTestId("vm-cpus-more")).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByTestId("vm-mem-above")).toBeNull();
    expect(screen.getByTestId("vm-disk-less")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("vm-resize")).toHaveAttribute("aria-disabled", "true");
    // Above the maximum: − goes straight to the maximum and + straight back, never 9.
    fireEvent.click(screen.getByTestId("vm-cpus-less"));
    expect(screen.getByTestId("vm-cpus-value").textContent).toBe("8 ");
    fireEvent.click(screen.getByTestId("vm-cpus-more"));
    expect(screen.getByTestId("vm-cpus-value").textContent).toBe("10 ");
    fireEvent.click(screen.getByTestId("vm-disk-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    fireEvent.click(screen.getByTestId("vm-resize-now"));
    await waitFor(() => expect(api.vmResize).toHaveBeenCalledWith({ cpus: 10, memGiB: 7, diskGiB: 100 }));
  });

  it("no_change: says the VM already has this size and loads it again", async () => {
    const api = fake([ok()], async () => { throw new ApiError(409, "no_change"); });
    render(<VmSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-resize")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("vm-cpus-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    const calls = api.vmStatus.mock.calls.length;
    fireEvent.click(screen.getByTestId("vm-resize-now"));
    await waitFor(() => expect(screen.getByTestId("vm-note").textContent).toBe("The VM already has this size. The page has been refreshed."));
    expect(api.vmStatus.mock.calls.length).toBe(calls + 1);
    expect(screen.queryByTestId("vm-confirm")).toBeNull();
  });

  it("D94: a stray 2fa_required on resize is not worded as a two-step prompt", async () => {
    const api = fake([ok()], async () => { throw new ApiError(403, "2fa_required"); });
    render(<VmSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-resize")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("vm-cpus-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    fireEvent.click(screen.getByTestId("vm-resize-now"));
    await waitFor(() => expect(screen.getByTestId("vm-note")).toBeInTheDocument());
    expect(screen.getByTestId("vm-note").textContent).not.toMatch(/two-step|two-factor/i);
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

describe("#641 other VMs and the suggested memory", () => {
  it("lists each other VM with its memory and stop command, the suggested size, and the Mac-memory warning", async () => {
    const d = { ...detail, others: [{ name: "colima", memGiB: 32, cpus: 8, stop: "colima stop" }, { name: "colima-dev", memGiB: 8, stop: "colima stop dev" }], browsers: 2, suggestedMemGiB: 25 };
    render(<VmSection api={fake([ok({ warnings: ["host_mem_tight"], detail: d })])} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-others")).toBeInTheDocument());
    const items = [...screen.getByTestId("vm-others").querySelectorAll("li")];
    expect(items.map((li) => li.textContent)).toEqual(["colima, 32 GB memory. Stop it with colima stop", "colima-dev, 8 GB memory. Stop it with colima stop dev"]);
    expect(items[1]!.querySelector("code")?.textContent).toBe("colima stop dev");
    expect(screen.getByTestId("vm-mem-suggested").textContent).toBe("25 GB suggested (20 GB of agent limits, 2 GB for each of 2 browsers, 1 GB to spare). The VM has 8 GB.");
    expect(screen.getByTestId("vm-section").textContent).toContain("more than 75% of its memory");
  });

  it("an older server: no list, no suggestion; bad others are dropped", async () => {
    render(<VmSection api={fake([ok()])} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("vm-facts")).toBeInTheDocument());
    expect(screen.queryByTestId("vm-others")).toBeNull();
    expect(screen.queryByTestId("vm-mem-suggested")).toBeNull();
    const { others: _o, browsers: _b, suggestedMemGiB: _s, ...old } = detail;
    expect(normalizeVmStatus({ ...ok(), detail: old })?.detail).toMatchObject({ others: [], browsers: 0, suggestedMemGiB: 0 });
    const bad = [{ name: "a;rm -rf", memGiB: 1, stop: "colima stop" }, { name: "ok", memGiB: 1, stop: "rm -rf /" }, { name: "x", stop: "colima stop x" }, { name: "dev", memGiB: 4, cpus: 2.5, stop: "colima stop dev" }];
    expect(normalizeVmStatus({ ...ok(), detail: { ...detail, others: bad } })?.detail?.others).toEqual([{ name: "dev", memGiB: 4, cpus: 2, stop: "colima stop dev" }]);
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
    const { VmHomeBanner } = await import("../../src/VmSection");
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

describe("features.vm (D75)", () => {
  it("counts only when literally true, so the page never asks a server that doesn't serve the route (no 404 in the console)", async () => {
    const { Api } = await import("../../src/api");
    expect(Api.features({ features: { vm: "true" } } as never).vm).toBe(false);
    expect(Api.features({} as never).vm).toBe(false);
    expect(Api.features({ features: { vm: true } } as never).vm).toBe(true);
  });
});
