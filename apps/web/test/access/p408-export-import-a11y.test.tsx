// @vitest-environment jsdom
// #408 [automapal-orcie-fe-4]: Settings → Export and import for keyboard and screen-reader users, in en and zh-CN. Stacked on
// #215 (PR 1077), which already ties the error lines to their controls and handles Escape and Cancel on the cards. On top of it:
// the team select is named by its label alone (the count sat inside its label); packing, progress and the counts reach a
// screen reader through polite statuses that are in the page before their text; Copy and Start again are described; busy
// buttons are aria-disabled so they keep focus, and ignore a second press.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { ExportView, ImportPreview } from "../../src/contract";
import { ExportImportSection, forgetLastExport } from "../../src/ExportImportSection";
import { setLocale, t } from "../../src/i18n";

const agent = (id: string, name: string, manager = "") => ({ id, name, dmId: `dm-${id}`, org: { manager, team: "" }, kind: "container", role: "dev", providerId: "fake", model: "m", status: "idle", profile: { role: "" } });
const AGENTS = [agent("ada", "Ada"), agent("bo", "Bo", "ada"), agent("cy", "Cy", "bo")];
const PASS = "correct horse battery";
const READY: ExportView = { id: "ex1", state: "ready", scope: "agents", agents: 1, bytes: 2048, sha256: "a".repeat(64), createdAt: "2026-12-16T10:00:00Z", expiresAt: "2026-12-17T10:00:00Z" };
const RUNNING: ExportView = { ...READY, state: "running", progress: { done: 1, total: 4 } };
const PREVIEW: ImportPreview = { id: "im1", agents: [{ name: "Ada", conversations: 2, messages: 30, notes: 4, dataBytes: 0, browser: false, raised: {} }],
  rooms: [], vaultEntries: 0, people: 0, schedules: 0, warnings: [] };
const DONE = { agents: [{ sourceId: "ada", id: "ada2", name: "Ada", dmId: "dm-ada2" }], rooms: 0, messages: 0, vaultEntries: 0, schedulesPaused: 0 };

function mockApi(over: Partial<Record<string, unknown>> = {}) {
  return {
    agents: vi.fn(async () => AGENTS),
    startExport: vi.fn(async () => READY),
    exportStatus: vi.fn(async () => READY),
    listExports: vi.fn(async () => []),
    deleteExport: vi.fn(async () => undefined),
    uploadImport: vi.fn(() => ({ done: Promise.resolve({ id: "im1" }), abort: vi.fn() })),
    previewImport: vi.fn(async () => PREVIEW),
    applyImport: vi.fn(async () => DONE),
    cancelImport: vi.fn(async () => undefined),
    ...over,
  } as unknown as Api & Record<string, ReturnType<typeof vi.fn>>;
}
const show = (api: Api) => render(<ExportImportSection api={api} onSignedOut={() => undefined} twoFactor plain={false} />);
const type = (id: string, v: string) => fireEvent.change(screen.getByTestId(id), { target: { value: v } });
const ids = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
const described = (el: HTMLElement) => ids(el).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
/** A keyboard press: the control has focus when it is pressed. */
const press = async (el: HTMLElement) => { el.focus(); await act(async () => { fireEvent.click(el); }); };
/** A server answer the test lets go of. */
function held<T>() { let go!: (v: T) => void, no!: (e: unknown) => void; const p = new Promise<T>((a, b) => { go = a; no = b; }); return { p, go, no }; }

afterEach(() => { act(() => setLocale("en")); forgetLastExport(); localStorage.clear(); sessionStorage.clear(); });

describe.each(["en", "zh-CN"] as const)("#408 export card (%s)", (lang) => {
  const open = async (api: Api) => {
    act(() => setLocale(lang));
    show(api);
    fireEvent.click(screen.getByTestId("export-open"));
    await screen.findAllByTestId("export-agent");
  };
  const fill = () => { fireEvent.click(screen.getByTestId("export-scope-workspace")); type("export-pass", PASS); type("export-pass-again", PASS); };

  it("the team select is named by its label alone; the count describes it from a status already in the page", async () => {
    await open(mockApi());
    expect(screen.getByTestId("export-count")).toHaveAttribute("role", "status");
    fireEvent.click(screen.getByTestId("export-scope-team"));
    const select = screen.getByRole("combobox", { name: t("settings.export.teamOf") });
    expect(select).toBe(screen.getByTestId("export-team-root"));
    const status = document.getElementById(`${select.id}c`);
    expect(status).toHaveAttribute("role", "status");
    expect(status).toBeEmptyDOMElement();
    fireEvent.change(select, { target: { value: "bo" } });
    expect(described(select)).toBe(t("settings.export.teamCount", { count: 2 }));
    expect(status).toContainElement(screen.getByTestId("export-team-count"));
    expect(select.closest("label")).toBeNull();
  });

  it("packing and progress are read from the status that was there before Start", async () => {
    await open(mockApi({ startExport: vi.fn(async () => RUNNING), exportStatus: vi.fn(() => new Promise(() => undefined)) }));
    const status = screen.getByTestId("export-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toBeEmptyDOMElement();
    fill();
    await press(screen.getByTestId("export-start"));
    await screen.findByTestId("export-running");
    expect(screen.getByTestId("export-status")).toBe(status);
    expect(status).toHaveTextContent(t("settings.export.packing", { count: RUNNING.agents }));
    expect(status).toHaveTextContent(t("settings.export.percent", { pct: 25 }));
  });

  it("while starting, Start keeps focus and ignores a second press; a refusal describes the passphrase, and focus moves there", async () => {
    const answer = held<ExportView>();
    const api = mockApi({ startExport: vi.fn(() => answer.p) });
    await open(api);
    fill();
    const start = screen.getByTestId("export-start");
    await press(start);
    expect(start).not.toBeDisabled();
    expect(start).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(start);
    await press(start);
    expect(api.startExport).toHaveBeenCalledTimes(1);
    await act(async () => { answer.no(new ApiError(500, "internal")); });
    const error = await screen.findByTestId("export-error");
    const pass = screen.getByTestId("export-pass");
    await waitFor(() => expect(document.activeElement).toBe(pass));
    expect(ids(pass)).toContain(error.id);
    expect(start).not.toHaveAttribute("aria-disabled");
  });

  it("Copy is described by the hash; a busy Delete keeps focus and its failure describes it", async () => {
    const answer = held<undefined>();
    const api = mockApi({ deleteExport: vi.fn(() => answer.p) });
    await open(api);
    fill();
    await press(screen.getByTestId("export-start"));
    await screen.findByTestId("export-ready");
    expect(described(screen.getByTestId("export-sha-copy"))).toBe(READY.sha256);
    const del = screen.getByTestId("export-delete");
    await press(del);
    expect(del).not.toBeDisabled();
    expect(del).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(del);
    await press(del);
    expect(api.deleteExport).toHaveBeenCalledTimes(1);
    await act(async () => { answer.no(new ApiError(500)); });
    const error = await screen.findByTestId("export-error");
    expect(error).toHaveTextContent(t("settings.export.deleteFailed"));
    expect(ids(del)).toContain(error.id);
    expect(document.activeElement).toBe(del);
  });

  it("a failed export describes Start again", async () => {
    await open(mockApi({ startExport: vi.fn(async () => ({ ...READY, state: "failed", failure: "disk_full" })) }));
    fill();
    await press(screen.getByTestId("export-start"));
    const failed = await screen.findByTestId("export-failed");
    expect(described(screen.getByTestId("export-again"))).toBe(failed.querySelector("p")!.textContent);
  });
});

describe.each(["en", "zh-CN"] as const)("#408 import card (%s)", (lang) => {
  const open = (api: Api) => {
    act(() => setLocale(lang));
    show(api);
    fireEvent.click(screen.getByTestId("import-open"));
  };
  const upload = async () => {
    fireEvent.change(screen.getByTestId("import-file"), { target: { files: [new File(["x"], "agents.orcie")] } });
    await screen.findByTestId("import-pass");
  };
  const toPreview = async () => {
    await upload();
    type("import-pass", PASS);
    await press(screen.getByTestId("import-open-preview"));
    await screen.findByTestId("import-apply");
  };

  it("upload progress is read from the status that was there before the upload", async () => {
    let progress!: (done: number, total: number) => void;
    open(mockApi({ uploadImport: vi.fn((_f: File, on: typeof progress) => { progress = on; return { done: new Promise(() => undefined), abort: vi.fn() }; }) }));
    const status = screen.getByTestId("import-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toBeEmptyDOMElement();
    fireEvent.change(screen.getByTestId("import-file"), { target: { files: [new File(["x"], "agents.orcie")] } });
    act(() => progress(512, 1024));
    expect(screen.getByTestId("import-status")).toBe(status);
    expect(status).toContainElement(screen.getByTestId("import-upload"));
    expect(status).toHaveTextContent(t("settings.export.import.uploading"));
  });

  it("while opening the file, the button keeps focus; a wrong passphrase describes the box, and focus moves there", async () => {
    const answer = held<ImportPreview>();
    const api = mockApi({ previewImport: vi.fn(() => answer.p) });
    open(api);
    await upload();
    type("import-pass", PASS);
    const go = screen.getByTestId("import-open-preview");
    await press(go);
    expect(go).not.toBeDisabled();
    expect(go).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(go);
    await press(go);
    expect(api.previewImport).toHaveBeenCalledTimes(1);
    await act(async () => { answer.no(new ApiError(400, "wrong_passphrase_or_damaged")); });
    const error = await screen.findByTestId("import-error");
    const pass = screen.getByTestId("import-pass");
    await waitFor(() => expect(document.activeElement).toBe(pass));
    expect(ids(pass)).toContain(error.id);
  });

  it("while applying, Apply keeps focus and ignores Escape and a second press; a refusal describes Apply", async () => {
    const answer = held<typeof DONE>();
    const api = mockApi({ applyImport: vi.fn(() => answer.p) });
    open(api);
    await toPreview();
    const apply = screen.getByTestId("import-apply");
    await press(apply);
    expect(apply).not.toBeDisabled();
    expect(apply).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(apply);
    await press(apply);
    fireEvent.keyDown(apply, { key: "Escape" });
    expect(api.applyImport).toHaveBeenCalledTimes(1);
    expect(api.cancelImport).not.toHaveBeenCalled();
    await act(async () => { answer.no(new ApiError(403, "lan_owner_power")); });
    const error = await screen.findByTestId("import-error");
    expect(ids(apply)).toContain(error.id);
    await waitFor(() => expect(document.activeElement).toBe(apply));
  });
});
