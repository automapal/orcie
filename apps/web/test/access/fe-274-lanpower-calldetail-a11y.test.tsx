// #274 [automapal-orcie-frontend]: the home-network owner-power note and a tool call's "Input and output" detail for a
// screen-reader and keyboard user, in en and zh-CN: names on every control, commands as lang="en" code, status and errors
// announced and tied to their control, focus on open and close.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LanPowerNote } from "../../src/LanPowerNote";
import { CallDetail, DetailLoader } from "../../src/CallDetail";
import { localHintText, LAN_REFUSAL_TEXT } from "../../src/notEncrypted";
import { setLocale, t } from "../../src/i18n";
import type { ActivityDetail } from "../../src/api";

afterEach(() => act(() => setLocale("en")));
const described = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const detail = (): ActivityDetail => ({ input: '{"q":"x"}', inputBytes: 9, inputTruncated: false, output: "ok", outputBytes: 2, outputTruncated: false, withheld: false });
const mount = (load: (id: number | string) => Promise<ActivityDetail | undefined>, describedBy?: string) => render(
  <DetailLoader.Provider value={load}><p id="row">row</p><CallDetail id={7} tool="WebFetch" hasDetail tainted={false} {...(describedBy ? { describedBy } : {})} /></DetailLoader.Provider>);

describe.each(["en", "zh-CN"] as const)("#274 LanPowerNote (%s)", (lang) => {
  it("reads word for word as before, with the address and both commands as English code", () => {
    act(() => setLocale(lang));
    render(<LanPowerNote id="n" testId="note" />);
    const hint = screen.getByTestId("note-hint");
    expect(hint.textContent).toBe(localHintText());
    const codes = [...hint.querySelectorAll("code")];
    expect(codes.map((c) => c.textContent)).toEqual(["http://localhost:8088", "orcie status", "sudo orcie status"]);
    for (const c of codes) expect(c).toHaveAttribute("lang", "en");
  });

  it("as the answer to a failed click it is an alert, and a control pointing at it is described by both halves", () => {
    act(() => setLocale(lang));
    render(<><button type="button" aria-describedby="n">Go</button><LanPowerNote id="n" testId="note" role="alert" /></>);
    expect(screen.getByRole("alert")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_power);
    expect(described(screen.getByRole("button", { name: "Go" }))).toBe(LAN_REFUSAL_TEXT.lan_owner_power + localHintText());
  });
});

describe.each(["en", "zh-CN"] as const)("#274 CallDetail (%s)", (lang) => {
  it("opening keeps focus on the named toggle, says Loading in the status, and names the box; the tool name is English", async () => {
    act(() => setLocale(lang));
    let done: (d: ActivityDetail) => void = () => undefined;
    mount(() => new Promise((r) => { done = r; }), "row");
    const toggle = screen.getByRole("button", { name: t("call.show") });
    expect(described(toggle)).toBe("row");
    act(() => toggle.focus());
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAccessibleName(t("call.hide"));
    expect(toggle).toHaveFocus();
    expect(screen.getByTestId("call-detail-status")).toHaveTextContent(t("common.loading"));
    expect(screen.getByRole("group", { name: t("call.show") })).toHaveAttribute("id", toggle.getAttribute("aria-controls"));
    await act(async () => { done(detail()); });
    expect(screen.getByTestId("call-detail-tool")).toHaveAttribute("lang", "en");
    for (const b of screen.getAllByRole("button")) expect(b).not.toHaveAccessibleName("");
  });

  it("Escape inside the open detail closes it and puts focus back on the toggle", async () => {
    act(() => setLocale(lang));
    mount(async () => detail());
    const toggle = screen.getByTestId("call-detail-toggle");
    fireEvent.click(toggle);
    const copy = await screen.findByTestId("call-input-copy");
    act(() => copy.focus());
    fireEvent.keyDown(copy, { key: "Escape" });
    expect(screen.queryByTestId("call-detail")).toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
  });

  it("a failed load is an alert that describes the toggle and Try again; Try again moves focus to the box", async () => {
    act(() => setLocale(lang));
    const load = vi.fn(async (): Promise<ActivityDetail | undefined> => { throw new Error("boom"); });
    mount(load, "row");
    const toggle = screen.getByTestId("call-detail-toggle");
    fireEvent.click(toggle);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(t("call.loadError"));
    expect(described(toggle)).toBe(`row ${t("call.loadError")}`);
    const retry = screen.getByRole("button", { name: t("call.retry") });
    expect(described(retry)).toBe(t("call.loadError"));
    load.mockImplementation(async () => detail());
    await act(async () => { fireEvent.click(retry); });
    expect(screen.getByTestId("call-detail")).toHaveFocus();
    expect(described(toggle)).toBe("row");
  });
});
