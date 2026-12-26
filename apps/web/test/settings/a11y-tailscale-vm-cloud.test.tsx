// [automapal-orcie-frontend] a11y pass on Settings → Docker VM and Automapal cloud: when the page itself swaps what is shown (the
// poll, or Check again hiding itself), focus that was on the part that went does not fall to the page. In English and Chinese.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VmSection } from "../../src/VmSection";
import { CloudSection } from "../../src/CloudSection";
import type { CloudStatus, LanLink } from "../../src/api";
import type { VmDetail, VmStatus } from "../../src/contract";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); });

const detail: VmDetail = {
  host: { cpus: 10, memGiB: 32 },
  vm: { cpus: 4, memGiB: 8, diskGiB: 100, memUsedGiB: 5.2, diskUsedGiB: 90 },
  defaults: { cpus: 4, memGiB: 12, diskGiB: 200 },
  recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
  agentsCeiling: { cpus: 12, memGiB: 20 },
  alsoStops: [], others: [], browsers: 0, suggestedMemGiB: 0,
};
const ok = (o: Partial<VmStatus> = {}): VmStatus => ({ runtime: "colima", state: "ok", warnings: [], diskFreeGiB: 10, detail, ...o });
function vmApi(states: VmStatus[]) {
  let i = 0;
  return { vmStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!), vmResize: vi.fn(async () => ({ restartAt: "2026-12-06T10:00:00Z", alsoStops: [] as [] })) };
}
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;

const LINK = "https://orcie.automapal.com/link";
const APPROVE = "https://orcie.automapal.com/approve/r1";
const notLinked: CloudStatus = { offered: true, registered: false, signInReady: false };
const lanWaiting: LanLink = { state: "waiting", userCode: "WDJB-MJHT", linkUrl: LINK };
const lanConfirm = (codeNeeded: boolean): LanLink => ({ state: "confirm", email: "ann@example.com", name: "ann-home", codeNeeded, twoStep: codeNeeded });
function cloudApi(states: CloudStatus[], links: LanLink[] = [{ state: "none" }]) {
  let i = 0, j = 0;
  return {
    cloudStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!),
    cloudRegister: vi.fn(async () => APPROVE), cloudClaimName: vi.fn(),
    lanLinkStart: vi.fn(async () => ({ userCode: "WDJB-MJHT", linkUrl: LINK, expiresIn: 600 })),
    lanLink: vi.fn(async () => links[Math.min(j++, links.length - 1)]!),
    lanLinkConfirm: vi.fn(async () => undefined), lanLinkCancel: vi.fn(async () => undefined),
  };
}

describe.each(["en", "zh-CN"] as const)("focus when the section changes by itself (%s)", (locale) => {
  it("VM: the restart ends, focus on the restarting line goes to the line that says how it ended", async () => {
    act(() => setLocale(locale));
    render(<VmSection api={vmApi([ok(), ok({ state: "restarting" }), ok({ state: "restarting" }), ok()])} onSignedOut={() => undefined} pollMs={10} slowMs={60_000} />);
    fireEvent.click(await screen.findByTestId("vm-cpus-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    fireEvent.click(await screen.findByTestId("vm-resize-now"));
    expect(await screen.findByTestId("vm-restarting")).toBeInTheDocument();
    await screen.findByTestId("vm-note");
    expect(screen.queryByTestId("vm-restarting")).toBeNull();
    await waitFor(() => expect(focused()).toBe("vm-note"));
  });

  it("VM: Check again hides itself; focus goes to the restarting line, not the page", async () => {
    act(() => setLocale(locale));
    render(<VmSection api={vmApi([ok(), ok({ state: "restarting" })])} onSignedOut={() => undefined} pollMs={10} slowMs={40} />);
    fireEvent.click(await screen.findByTestId("vm-cpus-more"));
    fireEvent.click(screen.getByTestId("vm-resize"));
    fireEvent.click(await screen.findByTestId("vm-resize-now"));
    const retry = await screen.findByTestId("vm-retry");
    retry.focus();
    fireEvent.click(retry);
    expect(retry.isConnected).toBe(false);
    expect(focused()).toBe("vm-restarting");
  });

  it("cloud: approved at the cloud, focus on the approve link goes to the name box", async () => {
    act(() => setLocale(locale));
    const waiting = { ...notLinked, approveUrl: APPROVE };
    render(<CloudSection api={cloudApi([waiting, waiting, waiting, { offered: true, registered: true, signInReady: true, nameState: "none" }])} onSignedOut={() => undefined} pollMs={10} />);
    (await screen.findByTestId("cloud-approve")).focus();
    await waitFor(() => expect(screen.queryByTestId("cloud-approve")).toBeNull());
    await waitFor(() => expect(focused()).toBe("cloud-name"));
  });

  it.each([[false, "cloud-lan-confirm-yes"], [true, "cloud-lan-code"]] as const)("cloud, home network: the code typed at the cloud (code needed: %s), focus goes to %s", async (codeNeeded, to) => {
    act(() => setLocale(locale));
    render(<CloudSection api={cloudApi([notLinked], [lanWaiting, lanWaiting, lanWaiting, lanConfirm(codeNeeded)])} onSignedOut={() => undefined} pollMs={10} lan />);
    (await screen.findByTestId("cloud-lan-open")).focus();
    await screen.findByTestId("cloud-lan-confirm");
    await waitFor(() => expect(focused()).toBe(to));
  });

  it("cloud: focus the owner put elsewhere stays there", async () => {
    act(() => setLocale(locale));
    const waiting = { ...notLinked, approveUrl: APPROVE };
    const outside = document.createElement("button");
    document.body.append(outside);
    render(<CloudSection api={cloudApi([waiting, waiting, { offered: true, registered: true, signInReady: true, nameState: "none" }])} onSignedOut={() => undefined} pollMs={10} />);
    await screen.findByTestId("cloud-approve");
    outside.focus();
    await screen.findByTestId("cloud-name");
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});
