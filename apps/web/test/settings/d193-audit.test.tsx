// #193 acceptance audit (Q177), web parts [automapal-orcie-be-2]: one test per criterion of the issue, against main as it is. A
// plain `it` is a criterion main meets; an `it.fails` is a gap, with the reason on the line above it. The web setup step is read
// from the setup sources (GetStarted, ProviderSetup); Settings → Docker VM and the doctor row are rendered with a fake API shaped
// like the contract. The server parts are in packages/server/test/ops/d193-audit.test.ts. (This file sits in test/settings/, not
// test/, because test-groups.test.ts keeps test/ free of loose files.)
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VmSection } from "../../src/VmSection";
import { GetStarted, type GetStartedState } from "../../src/GetStarted";
import { doctorWords } from "../../src/doctorText";
import type { DoctorCheck } from "../../src/api";
import { setLocale } from "../../src/i18n";
import zh from "../../src/i18n/zh-CN.json";
import type { VmDetail, VmStatus } from "../../src/contract";

afterEach(() => { cleanup(); act(() => setLocale("en")); });

const ROOT = resolve(__dirname, "../../../..");
const src = (p: string) => readFileSync(resolve(ROOT, p), "utf8");
const SETUP = ["apps/web/src/GetStarted.tsx", "apps/web/src/ProviderSetup.tsx"].map(src).join("\n");

const detail = {
  host: { cpus: 10, memGiB: 32 },
  vm: { cpus: 4, memGiB: 8, diskGiB: 100, memUsedGiB: 5.2, diskUsedGiB: 40 },
  defaults: { cpus: 4, memGiB: 12, diskGiB: 200 },
  recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
  agentsCeiling: { cpus: 4, memGiB: 6 },
  alsoStops: [] as VmDetail["alsoStops"], others: [] as VmDetail["others"], browsers: 0, suggestedMemGiB: 0,
};
const GS: GetStartedState = { twoFactorEnrolled: undefined, workers: 0, hasHr: true, roomsWithAgents: 0, roomsWithMessages: 0 };
const ok = (o: Partial<VmStatus> = {}): VmStatus => ({ runtime: "colima", state: "ok", warnings: [], diskFreeGiB: 60, detail, ...o });

describe("#193 audit (web): the Docker VM's size", () => {
  // Gap: the web setup has no VM step. GetStarted and ProviderSetup never read or set the VM (no vmStatus, no vmResize), so
  // setup in the browser can't ask for CPUs, memory and disk; the CLI picks the size itself (see the server audit's test 1).
  it.fails("1: the setup step asks for the VM's CPUs, memory and disk", () => {
    expect(SETUP).toMatch(/vmResize\(/);
  });

  // Q190 [automapal-orcie-fe-3]: met. Get started reads GET /api/system/vm and names the VM's CPUs, memory and disk.
  it("2: the setup step shows the VM's size afterwards", () => {
    expect(SETUP).toMatch(/vmStatus\(/);
  });

  it("2a: Get started shows the VM's size, in English and Chinese, and links to Settings", async () => {
    const onOpenSettings = vi.fn();
    const api = { vmStatus: vi.fn(async () => ok()) };
    const { unmount } = render(<GetStarted state={GS} actions={{}} vm={{ api, onOpenSettings }} />);
    expect(await screen.findByTestId("gs-vm-size")).toHaveTextContent("Docker VM: 4 CPUs, 8 GB memory, 100 GB disk.");
    fireEvent.click(screen.getByTestId("gs-vm-open"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    unmount();
    act(() => setLocale("zh-CN"));
    render(<GetStarted state={GS} actions={{}} vm={{ api }} />);
    const zhLine = await screen.findByTestId("gs-vm-size");
    expect(zhLine).toHaveTextContent(zh["gs.vm.size"].replace("{cpus}", "4").replace("{mem}", "8 GB").replace("{disk}", "100 GB"));
    expect(screen.queryByTestId("gs-vm-open")).toBeNull();
  });

  it("2b: no size line without the two-step detail, while the VM restarts, or when the read fails", async () => {
    for (const vmStatus of [async () => ok({ detail: undefined }), async () => ok({ state: "restarting" }), async () => { throw new Error("down"); }]) {
      const api = { vmStatus: vi.fn(vmStatus) };
      const { unmount } = render(<GetStarted state={GS} actions={{}} vm={{ api }} />);
      await waitFor(() => expect(api.vmStatus).toHaveBeenCalled());
      await act(async () => { await Promise.resolve(); });
      expect(screen.queryByTestId("gs-vm-size")).toBeNull();
      unmount();
    }
  });

  it("3: Settings → Docker VM resizes: a bigger memory, confirmed, is sent to the server and the new size shows", async () => {
    let i = 0;
    const states = [ok(), ok({ state: "restarting" }), ok({ detail: { ...detail, vm: { ...detail.vm, memGiB: 9 } } })];
    const api = { vmStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!), vmResize: vi.fn(async () => ({ restartAt: "2027-01-02T10:00:00Z", alsoStops: [] })) };
    render(<VmSection api={api} onSignedOut={() => undefined} pollMs={10} />);
    await waitFor(() => expect(screen.getByTestId("vm-resize")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("vm-mem-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    expect(api.vmResize).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("vm-resize-now"));
    await waitFor(() => expect(api.vmResize).toHaveBeenCalledWith({ cpus: 4, memGiB: 9, diskGiB: 100 }));
    await waitFor(() => expect(screen.getByTestId("vm-note").textContent).toContain("restarted with its new size"));
    expect(screen.getByTestId("vm-mem-value").textContent).toBe("9 GB");
  });

  it("4: the doctor's warning that the VM is too small for the agents shows in plain words with its fix, in English and Chinese", () => {
    // In English the page keeps the server's words (the server audit's test 4 checks them); another language builds them from the code.
    const detailEn = "2 CPUs, 1 GB memory, 60 GB disk (50.0 GB free); the agents together may use more memory than the VM has";
    const fixEn = "Give the VM more memory in Settings → Docker VM, or lower some agents' memory.";
    const row: DoctorCheck = { id: "vm", name: "Docker VM", level: "warn", code: "vm.warnings", detail: detailEn, fix: fixEn,
      params: { cpus: 2, memGiB: 1, diskGiB: 60, diskFreeGiB: 50, warnings: ["overcommit"] } };
    expect(doctorWords(row)).toMatchObject({ detail: detailEn, fix: fixEn });
    act(() => setLocale("zh-CN"));
    const words = doctorWords(row);
    expect(words.detail).toContain(zh["doctor.detail.vm.overcommit"]);
    expect(words.fix).toBe(zh["doctor.fix.vm.overcommit"]);
  });
});
