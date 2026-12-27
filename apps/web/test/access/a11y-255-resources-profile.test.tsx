// #255 [automapal-orcie-frontend]: Resources and model and the agent Profile by screen reader, in English and 简体中文. Save,
// Change the disk and Clear it keep focus while they work (aria-disabled, one press), a status line says what is happening,
// and each refusal describes the button that was pressed; the team field is described by its hint, and two Profile forms
// don't share an error id.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { EditProfileForm } from "../../src/EditProfileForm";
import { ResourcesDialog } from "../../src/ResourcesDialog";
import { setLocale, t } from "../../src/i18n";

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

const noop = () => undefined;
const press = (el: HTMLElement) => { act(() => el.focus()); fireEvent.click(el); };
const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 8, memoryMinMb: 1024, memoryMaxMb: 12288, presets: [] };
const load = async () => ({ host, models: ["sonnet"] });
const cur = { cpus: 1, memoryMb: 2048, model: "sonnet", diskGb: 20, diskUsedGb: 3 };
const profile = { role: "Writer", description: "Drafts posts", skills: "", startingMemory: "", instructions: "" } as never;
/** A promise the test settles. */
function gate() {
  let fail: (e: unknown) => void = noop;
  const p = new Promise<void>((_, no) => { fail = no; });
  return { p, fail };
}

describe.each(["en", "zh-CN"] as const)("#255 Resources and Profile (%s)", (locale) => {
  const go = () => act(() => setLocale(locale));

  it("Resources: Save keeps focus while it saves, says so, and a refusal describes it", async () => {
    go();
    const g = gate();
    const onSave = vi.fn(() => g.p);
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={onSave} onClose={noop} />);
    fireEvent.change(await screen.findByTestId("resources-cpus"), { target: { value: "2" } });
    const save = screen.getByTestId("resources-save");
    const status = screen.getByTestId("resources-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    press(save);
    await waitFor(() => expect(save).toHaveAttribute("aria-disabled", "true"));
    expect(save).not.toBeDisabled();
    expect(save).toHaveFocus();
    expect(status).toHaveTextContent(t("res.saving"));
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledTimes(1);
    await act(async () => { g.fail(new ApiError(500, "limits_failed")); });
    const err = await screen.findByTestId("resources-error");
    expect(err.id).not.toBe("");
    await waitFor(() => expect(save).toHaveFocus());
    expect(save).not.toHaveAttribute("aria-disabled");
    expect(save).toHaveAccessibleDescription(err.textContent!);
    expect(status).toHaveTextContent("");
  });

  it("Resources: Change the disk keeps focus while it resizes, says so, and a refusal describes it", async () => {
    go();
    const g = gate();
    const onSave = vi.fn(() => g.p);
    render(<ResourcesDialog name="Ada" current={cur} load={load} onSave={onSave} onClose={noop} />);
    await screen.findByTestId("resources-cpus");
    fireEvent.click(screen.getByTestId("resources-disk-40"));
    const save = screen.getByTestId("resources-disk-save");
    press(save);
    await waitFor(() => expect(save).toHaveAttribute("aria-disabled", "true"));
    expect(save).not.toBeDisabled();
    expect(save).toHaveFocus();
    expect(screen.getByTestId("resources-status")).toHaveTextContent(t("res.resizing"));
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledTimes(1);
    await act(async () => { g.fail(new ApiError(409, "disk_resize_running")); });
    const err = await screen.findByTestId("resources-disk-error");
    await waitFor(() => expect(save).toHaveFocus());
    expect(save).toHaveAccessibleDescription(err.textContent!);
    // An out-of-range number is described by the line saying so, and so is the Save it turns off.
    fireEvent.change(screen.getByTestId("resources-cpus"), { target: { value: "99" } });
    const invalid = screen.getByTestId("resources-invalid");
    // #455: the invalid line comes first; the range follows it.
    expect(screen.getByTestId("resources-cpus")).toHaveAccessibleDescription(`${invalid.textContent!} ${t("res.range", { min: 1, max: 8 })}`);
    expect(screen.getByTestId("resources-save")).toHaveAccessibleDescription(invalid.textContent!);
  });

  it("Profile: Clear keeps focus while it works, says so, and a refusal describes it", async () => {
    go();
    const g = gate();
    const onClearReport = vi.fn(() => g.p);
    render(<EditProfileForm name="Ada" profile={profile} report={{ text: "Drafting", at: "2026-12-24T09:00:00Z" }} onClearReport={onClearReport} onSave={async () => undefined} onCancel={noop} />);
    const clear = screen.getByTestId("profile-report-clear");
    const status = screen.getByTestId("profile-status");
    expect(status).toHaveAttribute("role", "status");
    press(clear);
    await waitFor(() => expect(clear).toHaveAttribute("aria-disabled", "true"));
    expect(clear).not.toBeDisabled();
    expect(clear).toHaveFocus();
    expect(status).toHaveTextContent(t("profile.report.clearing"));
    fireEvent.click(clear);
    expect(onClearReport).toHaveBeenCalledTimes(1);
    await act(async () => { g.fail(new ApiError(500)); });
    const err = await screen.findByTestId("profile-report-clear-error");
    await waitFor(() => expect(clear).toHaveFocus());
    expect(clear).toHaveAccessibleDescription(err.textContent!);
    expect(status).toHaveTextContent("");
  });

  it("Profile: Save says Saving…, a refusal describes Save, the team field is described by its hint, and ids are unique", async () => {
    go();
    const g = gate();
    const onSave = vi.fn(() => g.p);
    render(<>
      <div data-testid="one"><EditProfileForm name="Ada" profile={profile} onSave={onSave} onCancel={noop} /></div>
      <div data-testid="two"><EditProfileForm name="Bo" profile={profile} onSave={async () => { throw new ApiError(500); }} onCancel={noop} /></div>
    </>);
    const one = within(screen.getByTestId("one")), two = within(screen.getByTestId("two"));
    const team = one.getByTestId("profile-team");
    expect(team).toHaveAccessibleDescription(team.parentElement!.querySelector(".hint")!.textContent!);
    fireEvent.change(one.getByTestId("profile-role"), { target: { value: "Editor" } });
    fireEvent.change(two.getByTestId("profile-role"), { target: { value: "Editor" } });
    press(one.getByTestId("profile-save"));
    await waitFor(() => expect(one.getByTestId("profile-status")).toHaveTextContent(t("profile.saving")));
    press(two.getByTestId("profile-save"));
    const err2 = await two.findByTestId("form-error");
    await act(async () => { g.fail(new ApiError(500)); });
    const err1 = await one.findByTestId("form-error");
    expect(err1.id).not.toBe(err2.id);
    expect(one.getByTestId("profile-save")).toHaveAccessibleDescription(err1.textContent!);
    expect(two.getByTestId("profile-save")).toHaveAccessibleDescription(err2.textContent!);
    expect(one.getByTestId("profile-status")).toHaveTextContent("");
  });
});
