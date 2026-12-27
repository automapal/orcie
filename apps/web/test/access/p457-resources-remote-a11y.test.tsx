// #457 [automapal-orcie-fe-4] ResourcesDialog and RemoteAgents a11y, in English and 简体中文: each Resources dialog is named by its
// own title, and is busy while a change is saved; each CPU and memory control is described by its range (after the invalid line,
// when shown) and the memory slider says its unit; reading the limits is announced. In a DM with a peer's agent, the list of
// messages is named by its title, and a refused send describes the message box (focus going back to it is #198's test).
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";
import { RemoteDmView } from "../../src/RemoteAgents";
import { ResourcesDialog } from "../../src/ResourcesDialog";

const noop = () => undefined;
const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 8, memoryMinMb: 1024, memoryMaxMb: 12288, presets: [] };
const cur = { cpus: 2, memoryMb: 4096, model: "sonnet" };
const load = async () => ({ host, models: ["sonnet"] });
const ids = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
const REX = { ref: "r_AbC123", name: "Rex", role: "Researcher" };
const AT = "2026-12-24T10:00:00.000Z";
const MSGS = [{ dmId: "00000000-0000-4000-8000-000000000001", from: "me", text: "Hi", at: AT, state: "answered" },
  { dmId: "00000000-0000-4000-8000-000000000001", from: "agent", text: "Hello", at: AT, state: "answered" }];

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#457 Resources and remote agents a11y (%s)", (lang) => {
  beforeEach(() => { act(() => setLocale(lang)); });

  it("two Resources dialogs are each named by their own title, and reading is announced", async () => {
    const a = render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={async () => undefined} onClose={noop} />);
    expect(a.getByTestId("resources-reading")).toHaveAttribute("role", "status");
    const b = render(<ResourcesDialog name="Bo" current={cur} load={load} onSave={async () => undefined} onClose={noop} />);
    // Wait for each dialog's own load: a.findAllBy* searches the whole body, so it could return once only Ada's had loaded.
    await within(a.container).findByTestId("resources-cpus");
    await within(b.container).findByTestId("resources-cpus");
    const [one, two] = screen.getAllByRole("dialog");
    expect(one).toHaveAccessibleName(t("res.title", { name: "Ada" }));
    expect(two).toHaveAccessibleName(t("res.title", { name: "Bo" }));
    expect(within(b.container).queryByTestId("resources-reading")).toBeNull();
  });

  it("each CPU and memory control is described by its range, and the memory slider says GB", async () => {
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={async () => undefined} onClose={noop} />);
    const cpus = await screen.findByTestId("resources-cpus");
    const cpuRange = t("res.range", { min: 1, max: 8 }), memRange = t("res.range", { min: 1, max: 12 });
    expect(screen.getByTestId("resources-cpus-range")).toHaveAccessibleDescription(cpuRange);
    expect(cpus).toHaveAccessibleDescription(cpuRange);
    expect(screen.getByTestId("resources-memory-range")).toHaveAccessibleDescription(memRange);
    expect(screen.getByTestId("resources-memory")).toHaveAccessibleDescription(memRange);
    expect(screen.getByTestId("resources-memory-range")).toHaveAttribute("aria-valuetext", t("res.gb", { gb: 4 }));
    fireEvent.change(cpus, { target: { value: "99" } });
    expect(document.getElementById(ids(cpus)[0]!)).toBe(screen.getByTestId("resources-invalid"));
    expect(cpus).toHaveAccessibleDescription(`${t("res.invalid")} ${cpuRange}`);
  });

  it("the dialog is busy while Save runs, and not after a refusal", async () => {
    let fail!: (e: unknown) => void;
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={() => new Promise((_, no) => { fail = no; })} onClose={noop} />);
    fireEvent.change(await screen.findByTestId("resources-cpus"), { target: { value: "3" } });
    const box = screen.getByRole("dialog");
    expect(box).not.toHaveAttribute("aria-busy");
    await act(async () => { fireEvent.click(screen.getByTestId("resources-save")); });
    expect(box).toHaveAttribute("aria-busy", "true");
    await act(async () => { fail(new ApiError(500, "x")); });
    expect(box).not.toHaveAttribute("aria-busy");
  });

  it("a DM's messages are named by its title, and a refused send describes the message box", async () => {
    const api = { remoteDm: vi.fn(async () => ({ messages: MSGS })), sendRemoteDm: vi.fn(async () => { throw new ApiError(503, "peer_offline"); }) };
    render(<RemoteDmView api={api as unknown as Api} peerId="peer_1" agent={REX} onClose={noop} onSignedOut={noop} />);
    const list = await screen.findByTestId("remote-dm-list");
    expect(list).toHaveAccessibleName(t("remoteDm.title", { name: "Rex" }));
    const text = screen.getByTestId("remote-dm-text");
    expect(text).not.toHaveAttribute("aria-describedby");
    fireEvent.change(text, { target: { value: "hello" } });
    await act(async () => { fireEvent.click(screen.getByTestId("remote-dm-send")); });
    const err = await screen.findByTestId("remote-dm-error");
    expect(err).toHaveTextContent(t("remoteDm.err.offline"));
    expect(screen.getByTestId("remote-dm-text")).toHaveAccessibleDescription(err.textContent!);
  });
});
