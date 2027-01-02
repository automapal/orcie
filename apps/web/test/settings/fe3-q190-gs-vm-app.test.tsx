// @vitest-environment jsdom
// Q190 [automapal-orcie-fe-3]: the App wiring of Get started's Docker VM line. With GET /api/session features.vm on, Home shows
// the VM's size and "Change the size" opens Settings → System; with it off, Home never reads /api/system/vm. en + zh-CN.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { Api, ApiError } from "../../src/api";
import { setLocale } from "../../src/i18n";
import zh from "../../src/i18n/zh-CN.json";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); window.history.pushState({}, "", "/"); });

const detail = {
  host: { cpus: 10, memGiB: 32 }, vm: { cpus: 4, memGiB: 8, diskGiB: 100, memUsedGiB: 5.2, diskUsedGiB: 40 },
  defaults: { cpus: 4, memGiB: 12, diskGiB: 200 }, recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 }, agentsCeiling: { cpus: 4, memGiB: 6 },
  alsoStops: [], others: [], browsers: 0, suggestedMemGiB: 0,
};

function appApi(vm: boolean) {
  const known: Record<string, unknown> = {
    session: vi.fn(async () => ({ personId: "p1", displayName: "Sam", role: "owner", secondFactorPassed: true, csrfToken: "t", features: { requests: true, vm } })),
    conversations: vi.fn(async () => [{ id: "dm-w1", kind: "owner-dm", title: "Writer", unread: 0, lastSeq: 0, lastMessageAt: null }]),
    messages: vi.fn(async () => []), agents: vi.fn(async () => [{ id: "w1", name: "Writer", dmId: "dm-w1", status: "idle" }]),
    people: vi.fn(async () => []), requests: vi.fn(async () => ({ requests: [], openCount: 0 })), promises: vi.fn(async () => []),
    accessRequests: vi.fn(async () => ({ requests: [] })), vaultList: vi.fn(async () => []),
    pauseState: vi.fn(async () => ({ paused: false })), providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })),
    csrfToken: () => "t", version: vi.fn(async () => undefined), logout: vi.fn(async () => undefined),
    activity: vi.fn(async () => ({ entries: [] })),
    vmStatus: vi.fn(async () => ({ runtime: "colima", state: "ok", warnings: [], diskFreeGiB: 60, detail })),
  };
  // Settings → System reads more than Home does; any other Api method answers 404, as a server without it would. Fields (such as
  // scopedOwner) stay undefined.
  const proto = Api.prototype as unknown as Record<string, unknown>;
  return new Proxy(known, { get: (o, k: string) => (k in o ? o[k] : typeof proto[k] === "function" ? vi.fn(async () => { throw new ApiError(404, "not_found"); }) : undefined) }) as unknown as Api;
}

describe("Q190: Get started's VM line in the App", () => {
  it.each(["en", "zh-CN"] as const)("features.vm on: Home names the VM's size and its link opens Settings → System (%s)", async (lang) => {
    setLocale(lang);
    const api = appApi(true);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    const line = await screen.findByTestId("gs-vm-size");
    expect(line).toHaveTextContent(lang === "en"
      ? "Docker VM: 4 CPUs, 8 GB memory, 100 GB disk."
      : zh["gs.vm.size"].replace("{cpus}", "4").replace("{mem}", "8 GB").replace("{disk}", "100 GB"));
    // The link comes once GET /api/people says this is a full owner (ownerPages).
    fireEvent.click(await screen.findByTestId("gs-vm-open"));
    await waitFor(() => expect(window.location.pathname).toBe("/settings/system"));
    expect(await screen.findByTestId("settings-nav-system")).toHaveAttribute("aria-current", "page");
  });

  it("features.vm off: no VM line and no read of /api/system/vm", async () => {
    const api = appApi(false);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("get-started");
    await new Promise((r) => setTimeout(r, 60));
    expect(screen.queryByTestId("gs-vm-size")).toBeNull();
    expect(api.vmStatus).not.toHaveBeenCalled();
  });
});
