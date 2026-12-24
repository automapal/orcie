// #308 [automapal-orcie-fe-2]: Settings → Connections (Tailscale, home network) and System (Docker VM) a11y: a status while each
// loads, named sections, VM steppers as named groups whose limits keep focus, and the resize confirm as an alertdialog with
// Escape = Cancel, focus on Cancel when it opens and back on Resize when it closes, and one send while busy.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeLan, normalizeTailscale, type Api } from "../../src/api";
import { TailscaleSection } from "../../src/TailscaleSection";
import { LanSection } from "../../src/LanSection";
import { VmSection } from "../../src/VmSection";
import type { VmDetail, VmStatus } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => setLocale("en"));

const detail = {
  host: { cpus: 10, memGiB: 32 },
  vm: { cpus: 4, memGiB: 8, diskGiB: 100, memUsedGiB: 5.2, diskUsedGiB: 90 },
  defaults: { cpus: 4, memGiB: 12, diskGiB: 200 },
  recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
  agentsCeiling: { cpus: 12, memGiB: 20 },
  alsoStops: [{ kind: "container" as const, name: "postgres-dev" }],
  others: [] as VmDetail["others"], browsers: 0, suggestedMemGiB: 0,
};
const ok: VmStatus = { runtime: "colima", state: "ok", warnings: [], diskFreeGiB: 10, detail };

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe("#308 Tailscale and home network", () => {
  it("Tailscale: a status while loading, then the section named by its heading", async () => {
    const d = deferred<unknown>();
    const api = { tailscale: vi.fn(async () => normalizeTailscale(await d.promise)) } as unknown as Api;
    render(<TailscaleSection api={api} onSignedOut={() => undefined} />);
    expect(screen.getByTestId("tailscale-loading")).toHaveAttribute("role", "status");
    expect(screen.getByRole("region", { name: "Tailscale" })).toBeInTheDocument();
    await act(async () => { d.resolve({ on: false }); });
    expect(await screen.findByTestId("tailscale-off")).toBeInTheDocument();
    expect(screen.queryByTestId("tailscale-loading")).toBeNull();
  });

  it("home network: a status while loading (in zh-CN too), gone once the answer is in", async () => {
    setLocale("zh-CN");
    const d = deferred<unknown>();
    const api = { lan: vi.fn(async () => normalizeLan(await d.promise)), doctor: vi.fn(async () => undefined) } as unknown as Api;
    render(<LanSection api={api} onSignedOut={() => undefined} />);
    const loading = screen.getByTestId("lan-loading");
    expect(loading).toHaveAttribute("role", "status");
    expect(loading.textContent).not.toBe("Loading…");
    expect(screen.getByRole("region", { name: "家庭网络" })).toBeInTheDocument();
    await act(async () => { d.resolve({ on: false }); });
    expect(await screen.findByTestId("lan-off")).toBeInTheDocument();
    expect(screen.queryByTestId("lan-loading")).toBeNull();
  });
});

describe("#308 Docker VM", () => {
  type Accepted = Awaited<ReturnType<Api["vmResize"]>>;
  const mk = (resize: () => Promise<Accepted> = async () => ({ restartAt: "2026-12-06T10:00:00Z", alsoStops: [] })) =>
    ({ vmStatus: vi.fn(async () => ok), vmResize: vi.fn(resize) });

  it("a status while loading; nothing if the load fails", async () => {
    const d = deferred<VmStatus>();
    const r = render(<VmSection api={{ vmStatus: () => d.promise, vmResize: vi.fn() }} onSignedOut={() => undefined} pollMs={0} />);
    expect(screen.getByTestId("vm-loading")).toHaveAttribute("role", "status");
    await act(async () => { d.resolve(ok); });
    expect(screen.getByRole("region", { name: "Docker VM" })).toBeInTheDocument();
    expect(screen.queryByTestId("vm-loading")).toBeNull();
    r.unmount();
    render(<VmSection api={{ vmStatus: async () => { throw new Error("down"); }, vmResize: vi.fn() }} onSignedOut={() => undefined} pollMs={0} />);
    await waitFor(() => expect(screen.queryByTestId("vm-loading")).toBeNull());
    expect(screen.queryByTestId("vm-section")).toBeNull();
  });

  it("each stepper is a group named by its label and described by its cap; + at the cap keeps focus and does nothing", async () => {
    render(<VmSection api={mk()} onSignedOut={() => undefined} pollMs={0} />);
    const group = await screen.findByTestId("vm-cpus");
    expect(group).toHaveAttribute("role", "group");
    expect(group).toHaveAccessibleName("CPUs");
    expect(group).toHaveAccessibleDescription(/8/);
    const more = screen.getByTestId("vm-cpus-more");
    more.focus();
    for (let n = 0; n < 6; n++) fireEvent.click(more);
    expect(screen.getByTestId("vm-cpus-value").textContent).toBe("8 ");
    expect(more).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(more);
    fireEvent.click(more);
    expect(screen.getByTestId("vm-cpus-value").textContent).toBe("8 ");
  });

  it("Resize while unchanged does nothing; the confirm is an alertdialog, focus on Cancel, Escape back to Resize", async () => {
    const api = mk();
    render(<VmSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    const resize = await screen.findByTestId("vm-resize");
    fireEvent.click(resize);
    expect(screen.queryByTestId("vm-confirm")).toBeNull();
    fireEvent.click(screen.getByTestId("vm-mem-more"));
    screen.getByTestId("vm-resize").focus();
    fireEvent.click(screen.getByTestId("vm-resize"));
    const dlg = screen.getByRole("alertdialog", { name: "Resize…" });
    expect(dlg).toHaveAccessibleDescription(/Resizing restarts the Docker VM.*postgres-dev/);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("vm-resize-cancel")));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("vm-confirm")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("vm-resize")));
    expect(api.vmResize).not.toHaveBeenCalled();
  });

  it("Restart and resize sends once while busy, Escape and Cancel wait, then focus goes to the restarting line", async () => {
    const d = deferred<Accepted>();
    const api = mk(() => d.promise);
    render(<VmSection api={api} onSignedOut={() => undefined} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("vm-mem-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    const now = screen.getByTestId("vm-resize-now");
    now.focus();
    fireEvent.click(now);
    fireEvent.click(now);
    expect(api.vmResize).toHaveBeenCalledTimes(1);
    expect(now).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("vm-resize-cancel")).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(now, { key: "Escape" });
    fireEvent.click(screen.getByTestId("vm-resize-cancel"));
    expect(screen.getByTestId("vm-confirm")).toBeInTheDocument();
    expect(document.activeElement).toBe(now);
    await act(async () => { d.resolve({ restartAt: "2026-12-06T10:00:00Z", alsoStops: [] }); });
    expect(screen.queryByTestId("vm-confirm")).toBeNull();
    expect(screen.getByTestId("vm-restarting")).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("vm-restarting")));
  });
});
