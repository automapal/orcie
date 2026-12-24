// #295 [automapal-orcie-fe-3]: Lay off, Add external agent, Never sees, Pause and daily limits and Resources were each a
// <form role="dialog"> (axe: a form may not take that role). The dialog is now the box and the form sits inside it. Each
// one disables its controls while it works, and a browser drops focus from a control that turns disabled, so focus goes
// back to the control that was used (or the next sensible one) once it is enabled again.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { LayoffDialog } from "../../src/AgentMenu";
import { AddExternalDialog, DenyDialog } from "../../src/ExternalAgent";
import { LimitsDialog } from "../../src/LimitsDialog";
import { ResourcesDialog } from "../../src/ResourcesDialog";
import { ApiError, normalizeLimits } from "../../src/api";
import { setLocale } from "../../src/i18n";

// jsdom lays nothing out, so every element has no boxes; the focus return only goes to an element that is shown.
beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); });

const view = (over: Record<string, unknown> = {}) => normalizeLimits({ agentId: "ada", autonomy: "supervised", paused: false, dailyTokens: null, dailyActions: null, effectiveDailyTokens: 5_000_000, effectiveDailyActions: 1000, usedTokens: 1234, usedActions: 7, resetsAt: "2026-12-05T00:00:00.000Z", ...over })!;
const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 4, memoryMinMb: 1024, memoryMaxMb: 8192, presets: [] };
function later<T>() {
  let ok!: (v: T) => void, no!: (e: unknown) => void;
  const p = new Promise<T>((a, b) => { ok = a; no = b; });
  return { p, ok, no };
}
/** Click as a browser does: focus the control, press it, and (as Chrome does once it turns disabled) drop focus to the page. */
async function press(el: HTMLElement) {
  el.focus();
  await act(async () => { fireEvent.click(el); });
  if (el.matches(":disabled")) act(() => el.blur());
}
function isDialogBox(name: string | RegExp, formTestid?: string) {
  const dialog = screen.getByRole("dialog");
  expect(dialog.tagName).toBe("DIV");
  expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(dialog).toHaveAccessibleName(name);
  const form = formTestid ? screen.getByTestId(formTestid) : dialog.querySelector("form")!;
  expect(form.tagName).toBe("FORM");
  expect(form).not.toHaveAttribute("role");
  expect(form).toHaveClass("modal-form");
  expect(dialog).toContainElement(form);
  expect(document.querySelector('form[role="dialog"]')).toBeNull();
}
const cases: [string, () => ReactElement, string | RegExp][] = [
  ["Lay off", () => <LayoffDialog agent={{ id: "a1", name: "Ada", kind: "container" }} onLayoff={vi.fn()} onClose={() => undefined} onDone={() => undefined} />, /Ada/],
  ["Add external agent", () => <AddExternalDialog agents={[]} onCreate={vi.fn()} onClose={() => undefined} />, /external/i],
  ["Never sees", () => <DenyDialog name="laptop" agents={[]} load={async () => []} save={async (ids) => ids} onClose={() => undefined} />, /laptop/],
  ["Pause and daily limits", () => <LimitsDialog name="Ada" load={async () => view()} onSave={async () => view()} onPause={async () => view()} onClose={() => undefined} />, /Ada/],
  ["Resources", () => <ResourcesDialog name="Ada" current={{ cpus: 2, memoryMb: 4096, model: "sonnet" }} load={async () => ({ host, models: ["sonnet"] })} onSave={async () => undefined} onClose={() => undefined} />, /Ada/],
];

describe("form dialogs are a dialog box holding a form", () => {
  for (const [label, el, name] of cases) for (const locale of ["en", "zh-CN"] as const) {
    it(`${label} (${locale})`, async () => {
      act(() => setLocale(locale));
      render(el());
      await act(async () => undefined);
      isDialogBox(locale === "en" ? name : /.+/);
    });
  }
});

describe("focus after each action", () => {
  it("Lay off: a refusal puts focus back on Lay off", async () => {
    const run = later<{ archive?: string }>();
    render(<LayoffDialog agent={{ id: "a1", name: "Ada", kind: "container" }} onLayoff={() => run.p} onClose={() => undefined} onDone={() => undefined} />);
    expect(screen.getByTestId("layoff-confirm")).toHaveFocus();
    fireEvent.change(screen.getByTestId("layoff-confirm"), { target: { value: "Ada" } });
    await press(screen.getByTestId("layoff-submit"));
    expect(screen.getByTestId("layoff-submit")).toBeDisabled();
    await act(async () => { run.no(new ApiError(500, "x")); });
    expect(screen.getByTestId("layoff-error")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("layoff-submit")).toHaveFocus());
  });

  it("Add external agent: a refusal puts focus back on Add; a typed name keeps focus where it is", async () => {
    const onCreate = vi.fn().mockRejectedValueOnce(new ApiError(409, "name_taken")).mockRejectedValueOnce(new ApiError(409, "name_taken"));
    render(<AddExternalDialog agents={[]} onCreate={onCreate} onClose={() => undefined} />);
    expect(screen.getByTestId("external-name")).toHaveFocus();
    fireEvent.change(screen.getByTestId("external-name"), { target: { value: "laptop" } });
    await press(screen.getByTestId("external-submit"));
    await waitFor(() => expect(screen.getByTestId("external-submit")).toHaveFocus());
    expect(screen.getByTestId("external-error")).toBeInTheDocument();
    // Enter in the name field submits; the field stays enabled, so focus stays in it.
    screen.getByTestId("external-name").focus();
    await act(async () => { fireEvent.submit(screen.getByTestId("external-name")); });
    expect(onCreate).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("external-name")).toHaveFocus();
  });

  it("Never sees: Save puts focus back on Save, after a save and after a refusal", async () => {
    const save = vi.fn(async (ids: readonly string[]) => ids).mockRejectedValueOnce(new ApiError(500, "x"));
    render(<DenyDialog name="laptop" agents={[{ id: "a1", name: "Scout" }]} load={async () => []} save={save} onClose={() => undefined} />);
    await screen.findByTestId("external-deny-option");
    fireEvent.click(screen.getByTestId("external-deny-option"));
    await press(screen.getByTestId("deny-save"));
    expect(screen.getByTestId("deny-error")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("deny-save")).toHaveFocus());
    await press(screen.getByTestId("deny-save"));
    expect(screen.getByTestId("deny-saved")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("deny-save")).toHaveFocus());
  });

  it("Pause and daily limits: Pause stays on the (now) Resume button; a saved limit moves focus to the first limit", async () => {
    render(<LimitsDialog name="Ada" load={async () => view()} onSave={async (l) => view(l)} onPause={async (on) => view({ paused: on })} onClose={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("limits-pause")).toHaveFocus());
    await press(screen.getByTestId("limits-pause"));
    expect(screen.getByTestId("limits-pause")).toHaveTextContent("Resume");
    await waitFor(() => expect(screen.getByTestId("limits-pause")).toHaveFocus());
    fireEvent.change(screen.getByTestId("limits-actions"), { target: { value: "500" } });
    await press(screen.getByTestId("limits-save"));
    expect(screen.getByTestId("limits-saved")).toBeInTheDocument();
    expect(screen.getByTestId("limits-save")).toBeDisabled(); // nothing new to save
    await waitFor(() => expect(screen.getByTestId("limits-tokens")).toHaveFocus());
  });

  it("Pause and daily limits: Enter in a limit field keeps focus in that field (it is disabled while saving)", async () => {
    const run = later<ReturnType<typeof view>>();
    render(<LimitsDialog name="Ada" load={async () => view()} onSave={() => run.p} onPause={async () => view()} onClose={() => undefined} />);
    await screen.findByTestId("limits-actions");
    const field = screen.getByTestId("limits-actions");
    fireEvent.change(field, { target: { value: "500" } });
    field.focus();
    await act(async () => { fireEvent.submit(field); });
    expect(field).toBeDisabled();
    act(() => field.blur());
    await act(async () => { run.ok(view({ dailyActions: 500 })); });
    await waitFor(() => expect(screen.getByTestId("limits-actions")).toHaveFocus());
  });

  it("Resources: a refused Save, and a refused disk change, put focus back on the button used", async () => {
    const onSave = vi.fn().mockRejectedValue(new ApiError(500, "x"));
    render(<ResourcesDialog name="Ada" current={{ cpus: 2, memoryMb: 4096, model: "sonnet", diskGb: 10, diskUsedGb: 1 }} load={async () => ({ host, models: ["sonnet"] })} onSave={onSave} onClose={() => undefined} />);
    await screen.findByTestId("resources-cpus");
    fireEvent.change(screen.getByTestId("resources-cpus"), { target: { value: "3" } });
    await press(screen.getByTestId("resources-save"));
    expect(screen.getByTestId("resources-error")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("resources-save")).toHaveFocus());
    fireEvent.click(screen.getByTestId("resources-disk-20"));
    await press(screen.getByTestId("resources-disk-save"));
    expect(screen.getByTestId("resources-disk-error")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("resources-disk-save")).toHaveFocus());
  });
});
