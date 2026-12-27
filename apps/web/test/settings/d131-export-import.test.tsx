// D131 slice 7 (web): Settings → Export and import, on a mocked Api. What the design's tests list: the scope each pick sends,
// the start button rule, the passphrase leaving state and never stored, every refusal in words, bundle text as plain text,
// Download as a plain link, the 403 "run the preview again", and the two-step line. Author: automapal-frontend-dev.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportImportSection, forgetLastExport } from "../../src/ExportImportSection";
import { LAN_REFUSAL_TEXT } from "../../src/notEncrypted";
import { SettingsPage } from "../../src/SettingsPage";
import { Api as ApiClass } from "../../src/api";
import { ApiError, type Api } from "../../src/api";
import { EXPORT_TEXT, IMPORT_TEXT, buildScope, exportFailureText, importErrorText, normalizeExportView, normalizePreview, passOk, raisedText, teamOf } from "../../src/exportImport";
import type { ExportView, ImportFailure, ImportPreview } from "../../src/contract";

const agent = (id: string, name: string, manager = "") => ({ id, name, dmId: `dm-${id}`, org: { manager, team: "" }, kind: "container", role: "dev", providerId: "fake", model: "m", status: "idle", profile: { role: "" } });
const AGENTS = [agent("ada", "Ada"), agent("bo", "Bo", "ada"), agent("cy", "Cy", "bo"), agent("dee", "Dee")];
const PASS = "correct horse battery";
const ready: ExportView = { id: "ex1", state: "ready", scope: "agents", agents: 1, bytes: 2048, sha256: "a".repeat(64), createdAt: "2026-12-16T10:00:00Z", expiresAt: "2026-12-17T10:00:00Z" };
const preview: ImportPreview = { id: "im1", agents: [{ name: "Ada", newName: "Ada 2", conversations: 2, messages: 30, notes: 4, dataBytes: 4096, browser: false, raised: { web: true, sudo: true, vaultGrants: 3 } }],
  rooms: [{ title: "Lab", agents: 1, linked: true }], vaultEntries: 3, people: 0, schedules: 2, warnings: ["names_changed", "vault"] };

function mockApi(over: Partial<Record<string, unknown>> = {}) {
  return {
    agents: vi.fn(async () => AGENTS),
    startExport: vi.fn(async () => ready),
    exportStatus: vi.fn(async () => ready),
    listExports: vi.fn(async () => []),
    deleteExport: vi.fn(async () => undefined),
    uploadImport: vi.fn(() => ({ done: Promise.resolve({ id: "im1" }), abort: vi.fn() })),
    previewImport: vi.fn(async () => preview),
    applyImport: vi.fn(async () => ({ agents: [{ sourceId: "ada", id: "ada2", name: "Ada 2" }], rooms: 1, messages: 30, vaultEntries: 3, schedulesPaused: 2 })),
    cancelImport: vi.fn(async () => undefined),
    ...over,
  } as unknown as Api & Record<string, ReturnType<typeof vi.fn>>;
}
const show = (api: Api, twoFactor?: boolean) => render(<ExportImportSection api={api} onSignedOut={() => undefined} twoFactor={twoFactor} onSetUpTwoFactor={() => undefined} />);
const type = (id: string, v: string) => fireEvent.change(screen.getByTestId(id), { target: { value: v } });
afterEach(() => { forgetLastExport(); localStorage.clear(); sessionStorage.clear(); vi.useRealTimers(); });

describe("D131 helpers", () => {
  it("builds each scope: 1 to 200 agents, a team root, everything", () => {
    expect(buildScope({ kind: "agents", ids: [] })).toBeUndefined();
    expect(buildScope({ kind: "agents", ids: ["ada", "ada", "bo"] })).toEqual({ kind: "agents", agentIds: ["ada", "bo"] });
    const many = Array.from({ length: 201 }, (_, i) => `a${i}`);
    expect(buildScope({ kind: "agents", ids: many })).toBeUndefined();
    expect(buildScope({ kind: "agents", ids: many.slice(0, 200) })).toEqual({ kind: "agents", agentIds: many.slice(0, 200) });
    expect(buildScope({ kind: "team", root: "" })).toBeUndefined();
    expect(buildScope({ kind: "team", root: "ada" })).toEqual({ kind: "team", rootAgentId: "ada" });
    expect(buildScope({ kind: "workspace" })).toEqual({ kind: "workspace" });
  });
  it("a team is the agent and everyone under it, once, even when managers loop", () => {
    expect(teamOf("ada", AGENTS)).toEqual(["ada", "bo", "cy"]);
    expect(teamOf("dee", AGENTS)).toEqual(["dee"]);
    expect(teamOf("x", [agent("x", "X", "y"), agent("y", "Y", "x")])).toEqual(["x", "y"]);
    expect(teamOf("nobody", AGENTS)).toEqual([]);
  });
  it("the passphrase counts characters after NFC, 12 to 1024", () => {
    expect(passOk("a".repeat(11))).toBe(false);
    expect(passOk("a".repeat(12))).toBe(true);
    expect(passOk("e\u0301".repeat(12))).toBe(true); // 24 code points, 12 after NFC
    expect(passOk("e\u0301".repeat(11))).toBe(false); // 22 code points, 11 after NFC
    expect(passOk("a".repeat(1025))).toBe(false);
  });
  it("every import refusal and export failure has its words; an unknown code never shows as itself", () => {
    const codes: ImportFailure[] = ["not_a_bundle", "version_unsupported", "kdf_out_of_bounds", "wrong_passphrase_or_damaged", "too_large", "bad_entry", "too_many_attempts", "expired", "disk_full"];
    for (const c of codes) { expect(importErrorText(c)).toBe(IMPORT_TEXT[c]); expect(importErrorText(c)).not.toMatch(/_/); }
    expect(importErrorText("weird_code")).toBe(IMPORT_TEXT.generic);
    expect(importErrorText(undefined)).toBe(IMPORT_TEXT.generic);
    for (const f of ["disk_full", "agent_running_export", "internal"] as const) expect(exportFailureText(f)).toBe(EXPORT_TEXT.failure[f]);
    expect(exportFailureText(undefined)).toBe(EXPORT_TEXT.failure.internal);
  });
  it("reads what the server sent defensively", () => {
    expect(normalizeExportView({ id: "../x", state: "ready" })).toBeUndefined();
    expect(normalizeExportView({ id: "e1", state: "odd", agents: -3, sha256: "nothex" })).toEqual({ id: "e1", state: "failed", scope: "agents", agents: 0, createdAt: "", failure: "internal" });
    expect(normalizeExportView({ id: "e1", state: "running", agents: 2, createdAt: "x", progress: { done: 9, total: 4 } })?.progress).toEqual({ done: 4, total: 4 });
    const p = normalizePreview({ id: "i1", agents: [{ name: "A\u202eB".padEnd(90, "x"), raised: { sudo: "yes", web: true, diskGb: 40.5 } }], warnings: ["vault", "nope"] })!;
    expect(p.agents[0]!.name).not.toContain("\u202e");
    expect([...p.agents[0]!.name].length).toBeLessThanOrEqual(40);
    expect(p.agents[0]!.raised).toEqual({ web: true });
    expect(p.warnings).toEqual(["vault"]);
  });
  it("raised settings: sudo and vault first, nothing raised says nothing", () => {
    expect(raisedText({})).toBeUndefined();
    expect(raisedText({ web: true, sudo: true, vaultGrants: 3, diskGb: 40, autonomy: true, dailyTokens: 500000, dailyActions: 40 }))
      .toEqual({ first: ["sudo", "3 vault passwords"], rest: ["web access", "a 40 GB disk", "autonomy", "a 500,000-token daily budget", "a 40 actions-a-day limit"] });
    expect(raisedText({ dailyBudget: 5 })).toEqual({ first: [], rest: ["a $5 daily budget"] });
  });
  it("QA and lead on e86fd972: token and action limits are counts, never dollars; dailyBudget is money only", () => {
    const p = normalizePreview({ id: "i1", agents: [{ name: "A", raised: { autonomy: true, dailyTokens: 500000, dailyActions: 12 } }] })!;
    expect(p.agents[0]!.raised).toEqual({ autonomy: true, dailyTokens: 500000, dailyActions: 12 });
    const text = JSON.stringify(raisedText(p.agents[0]!.raised));
    expect(text).not.toContain("$");
    expect(text).toContain("a 500,000-token daily budget");
    expect(text).toContain("a 12 actions-a-day limit");
    expect(normalizePreview({ id: "i1", agents: [{ name: "A", raised: { dailyTokens: -1, dailyActions: 1.5 } }] })!.agents[0]!.raised).toEqual({});
  });
});

describe("D131 Export card", () => {
  it("without two-step only the line shows", () => {
    show(mockApi(), false);
    expect(screen.getByTestId("export-needs-2fa")).toHaveTextContent("two-step");
    expect(screen.queryByTestId("export-open")).toBeNull();
  });
  it("a 2fa_setup_required refusal turns the section into the line", async () => {
    show(mockApi({ agents: vi.fn(async () => { throw new ApiError(403, "2fa_setup_required"); }) }));
    expect(await screen.findByTestId("export-needs-2fa")).toBeInTheDocument();
  });
  it("Export stays off until an agent is ticked and the passphrases match and are long enough; then it sends the scope", async () => {
    const api = mockApi();
    show(api);
    fireEvent.click(screen.getByTestId("export-open"));
    await screen.findAllByTestId("export-agent");
    const start = screen.getByTestId("export-start");
    type("export-pass", PASS); type("export-pass-again", PASS);
    expect(start).toBeDisabled(); // no agent yet
    fireEvent.click(screen.getAllByTestId("export-agent").find((e) => e.getAttribute("data-agent") === "dee")!);
    expect(start).toBeEnabled();
    type("export-pass-again", PASS + "!");
    expect(start).toBeDisabled();
    expect(screen.getByTestId("export-pass-mismatch")).toBeInTheDocument();
    type("export-pass", "short"); type("export-pass-again", "short");
    expect(start).toBeDisabled();
    type("export-pass", PASS); type("export-pass-again", PASS);
    fireEvent.click(screen.getByTestId("export-browser"));
    expect(screen.getByTestId("export-browser-warn")).toHaveTextContent(EXPORT_TEXT.browserWarn);
    fireEvent.click(start);
    await screen.findByTestId("export-ready");
    expect(api.startExport).toHaveBeenCalledWith({ scope: { kind: "agents", agentIds: ["dee"] }, browser: true, passphrase: PASS });
  });
  it("'Tick everyone under' ticks a manager's whole team; a team pick names its count and sends the root", async () => {
    const api = mockApi();
    show(api);
    fireEvent.click(screen.getByTestId("export-open"));
    await screen.findAllByTestId("export-agent");
    fireEvent.click(screen.getByRole("button", { name: "Tick everyone under Ada" }));
    expect(screen.getByTestId("export-count")).toHaveTextContent("3 agents");
    fireEvent.click(screen.getByTestId("export-scope-team"));
    fireEvent.change(screen.getByTestId("export-team-root"), { target: { value: "bo" } });
    expect(screen.getByTestId("export-team-count")).toHaveTextContent("2 agents");
    fireEvent.click(screen.getByTestId("export-vault"));
    expect(screen.getByTestId("export-vault-warn")).toHaveTextContent(EXPORT_TEXT.vaultWarn);
    type("export-pass", PASS); type("export-pass-again", PASS);
    fireEvent.click(screen.getByTestId("export-start"));
    await screen.findByTestId("export-ready");
    expect(api.startExport).toHaveBeenCalledWith({ scope: { kind: "team", rootAgentId: "bo" }, vault: true, passphrase: PASS });
  });
  it("the passphrase leaves state as soon as it is sent, and is in no storage", async () => {
    let release: (v: ExportView) => void = () => undefined;
    const api = mockApi({ startExport: vi.fn(() => new Promise<ExportView>((r) => { release = r; })) });
    show(api);
    fireEvent.click(screen.getByTestId("export-open"));
    fireEvent.click(screen.getByTestId("export-scope-workspace"));
    expect(screen.getByText(EXPORT_TEXT.workspaceNote)).toBeInTheDocument();
    type("export-pass", PASS); type("export-pass-again", PASS);
    fireEvent.click(screen.getByTestId("export-start"));
    // While the request is out, the fields are already empty.
    expect((screen.getByTestId("export-pass") as HTMLInputElement).value).toBe("");
    expect((screen.getByTestId("export-pass-again") as HTMLInputElement).value).toBe("");
    await act(async () => { release(ready); });
    await screen.findByTestId("export-ready");
    const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + window.location.href;
    expect(stored).not.toContain(PASS);
    expect(document.body.innerHTML).not.toContain(PASS);
  });
  it("the passphrase is dropped after 5 minutes without typing", () => {
    vi.useFakeTimers();
    show(mockApi());
    fireEvent.click(screen.getByTestId("export-open"));
    type("export-pass", PASS);
    act(() => { vi.advanceTimersByTime(4 * 60_000); });
    expect((screen.getByTestId("export-pass") as HTMLInputElement).value).toBe(PASS);
    act(() => { vi.advanceTimersByTime(60_000 + 10); });
    expect((screen.getByTestId("export-pass") as HTMLInputElement).value).toBe("");
  });
  it("ready: Download is a plain link to the file route, with the size, the hash and Delete now", async () => {
    const api = mockApi();
    show(api);
    fireEvent.click(screen.getByTestId("export-open"));
    await screen.findAllByTestId("export-agent"); // the agents are loaded
    fireEvent.click(screen.getByTestId("export-scope-workspace"));
    type("export-pass", PASS); type("export-pass-again", PASS);
    fireEvent.click(screen.getByTestId("export-start"));
    const dl = await screen.findByTestId("export-download");
    expect(dl.getAttribute("href")).toBe("/api/exports/ex1/file");
    expect(dl).toHaveAttribute("download");
    expect(dl.getAttribute("href")).not.toMatch(/^(blob|data):/);
    expect(screen.getByTestId("export-ready")).toHaveTextContent("2.0 KB");
    expect(screen.getByTestId("export-sha")).toHaveTextContent("a".repeat(64));
    fireEvent.click(screen.getByTestId("export-retire"));
    expect(screen.getByTestId("export-retire-list")).toHaveTextContent("Ada");
    fireEvent.click(screen.getByTestId("export-delete"));
    await waitFor(() => expect(api.deleteExport).toHaveBeenCalledWith("ex1"));
    expect(await screen.findByTestId("export-scope")).toBeInTheDocument();
  });
  it("running polls every 2 s with the progress bar; a failure says why in words", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running: ExportView = { ...ready, state: "running", progress: { done: 1, total: 4 } };
    const api = mockApi({ startExport: vi.fn(async () => running), exportStatus: vi.fn(async () => ({ ...ready, state: "failed", failure: "disk_full" })) });
    show(api);
    fireEvent.click(screen.getByTestId("export-open"));
    fireEvent.click(screen.getByTestId("export-scope-workspace"));
    type("export-pass", PASS); type("export-pass-again", PASS);
    fireEvent.click(screen.getByTestId("export-start"));
    expect(await screen.findByTestId("export-running")).toHaveTextContent("About 25% done");
    expect(screen.getByTestId("export-progress")).toHaveAttribute("value", "1");
    await act(async () => { vi.advanceTimersByTime(2_100); });
    expect(await screen.findByTestId("export-failed")).toHaveTextContent(EXPORT_TEXT.failure.disk_full);
    expect(api.exportStatus).toHaveBeenCalledWith("ex1");
  });
});

describe("D131 Import card", () => {
  const upload = async (api: Api) => {
    show(api);
    fireEvent.click(screen.getByTestId("import-open"));
    fireEvent.change(screen.getByTestId("import-file"), { target: { files: [new File(["x"], "agents.orcie")] } });
    await screen.findByTestId("import-pass");
  };
  it("preview: renames, counts, raised settings with sudo and vault first, rooms and warnings, all as plain text", async () => {
    const api = mockApi({ previewImport: vi.fn(async () => ({ ...preview, agents: [{ ...preview.agents[0]!, name: "<b>Ada</b>" }] })) });
    await upload(api);
    type("import-pass", PASS);
    fireEvent.click(screen.getByTestId("import-open-preview"));
    const row = await screen.findByTestId("import-agent");
    expect(screen.queryByTestId("import-pass")).toBeNull();
    expect(api.previewImport).toHaveBeenCalledWith("im1", PASS);
    expect(row).toHaveTextContent("<b>Ada</b> will be called Ada 2");
    expect(row.querySelector("b")).toBeNull();
    expect(screen.getByTestId("import-raised")).toHaveTextContent("Turns on: sudo, 3 vault passwords, web access");
    expect(screen.getByTestId("import-raised").querySelectorAll("mark")).toHaveLength(2);
    expect(screen.getByTestId("import-room")).toHaveTextContent("linked: some members stay on the other Orcie");
    expect(screen.getAllByTestId("import-warning").map((w) => w.getAttribute("data-kind"))).toEqual(["names_changed", "vault"]);
    expect(screen.getByTestId("import-apply")).toHaveTextContent("Import 1 agent");
    expect(document.body.innerHTML).not.toContain(PASS);
  });
  it("a wrong passphrase says so in words and asks again", async () => {
    const api = mockApi({ previewImport: vi.fn(async () => { throw new ApiError(400, "wrong_passphrase_or_damaged"); }) });
    await upload(api);
    type("import-pass", PASS);
    fireEvent.click(screen.getByTestId("import-open-preview"));
    expect(await screen.findByTestId("import-error")).toHaveTextContent(IMPORT_TEXT.wrong_passphrase_or_damaged);
    expect((screen.getByTestId("import-pass") as HTMLInputElement).value).toBe("");
  });
  it("too many tries sends the owner back to the upload", async () => {
    const api = mockApi({ previewImport: vi.fn(async () => { throw new ApiError(429, "too_many_attempts"); }) });
    await upload(api);
    type("import-pass", PASS);
    fireEvent.click(screen.getByTestId("import-open-preview"));
    expect(await screen.findByTestId("import-error")).toHaveTextContent(IMPORT_TEXT.too_many_attempts);
    expect(screen.getByTestId("import-file")).toBeInTheDocument();
  });
  it("apply: done with links to the DMs; a 403 asks to run the preview again", async () => {
    let n = 0;
    const api = mockApi({
      applyImport: vi.fn(async () => { if (n++ === 0) throw new ApiError(403); return { agents: [{ sourceId: "ada", id: "ada", name: "Ada" }], rooms: 0, messages: 30, vaultEntries: 0, schedulesPaused: 0 }; }),
    });
    await upload(api);
    type("import-pass", PASS);
    fireEvent.click(screen.getByTestId("import-open-preview"));
    fireEvent.click(await screen.findByTestId("import-apply"));
    expect(await screen.findByTestId("import-error")).toHaveTextContent(IMPORT_TEXT.rerun_preview);
    type("import-pass", PASS);
    fireEvent.click(screen.getByTestId("import-open-preview"));
    fireEvent.click(await screen.findByTestId("import-apply"));
    const done = await screen.findByTestId("import-done");
    expect(done).toHaveTextContent("paused");
    await waitFor(() => expect(done.querySelector("a")?.getAttribute("href")).toBe("/c/dm-ada"));
  });
  it("apply over the home network (D136 lan_owner_power) says why and keeps the preview", async () => {
    const api = mockApi({ applyImport: vi.fn(async () => { throw new ApiError(403, "lan_owner_power"); }) });
    await upload(api);
    type("import-pass", PASS);
    fireEvent.click(screen.getByTestId("import-open-preview"));
    fireEvent.click(await screen.findByTestId("import-apply"));
    expect(await screen.findByTestId("import-error")).toHaveTextContent(LAN_REFUSAL_TEXT.lan_owner_power);
    expect(screen.getByTestId("import-error")).not.toHaveTextContent(IMPORT_TEXT.rerun_preview);
    expect(screen.getByTestId("import-apply")).toBeInTheDocument();
  });
  it("Cancel deletes the upload and clears the passphrase", async () => {
    const api = mockApi();
    await upload(api);
    type("import-pass", PASS);
    fireEvent.click(screen.getByTestId("import-cancel"));
    await waitFor(() => expect(api.cancelImport).toHaveBeenCalledWith("im1"));
    expect(screen.getByTestId("import-open")).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(PASS);
  });
  it("an upload refusal is shown in words", async () => {
    const api = mockApi({ uploadImport: vi.fn(() => ({ done: Promise.reject(new ApiError(413, "too_large_here")), abort: vi.fn() })) });
    show(api);
    fireEvent.click(screen.getByTestId("import-open"));
    fireEvent.change(screen.getByTestId("import-file"), { target: { files: [new File(["x"], "big.orcie")] } });
    expect(await screen.findByTestId("import-error")).toHaveTextContent(IMPORT_TEXT.too_large_here);
  });
});

// Lead on cc901de2: the section shows only when the server says it serves export and import (`features.exports: true`), so the
// screens and the routes can merge apart.
describe("D131 behind features.exports", () => {
  const settings = (exports?: boolean, section?: "export") => render(<SettingsPage api={mockApi()} section={section} onSignedOut={() => undefined} linkPending={false} onSection={() => undefined}
    {...(exports === undefined ? {} : { exports })} />);
  const labels = () => [...screen.getByTestId("settings-nav").querySelectorAll(".settings-nav-label")].map((e) => e.textContent);
  it("the session's flag: only true turns it on", () => {
    expect(ApiClass.features({ features: { exports: true } } as never).exports).toBe(true);
    for (const v of [undefined, false, "true", 1]) expect(ApiClass.features({ features: { exports: v } } as never).exports).toBe(false);
    expect(ApiClass.features(undefined).exports).toBe(false);
  });
  it("no flag: not listed, and its address shows Account instead", () => {
    settings(undefined, "export");
    expect(labels()).not.toContain("Export and import");
    expect(screen.queryByTestId("export-section")).toBeNull();
    expect(screen.getByTestId("settings-section-account")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-title-section")).toBeNull();
  });
  it("flag false: not listed, not shown", () => {
    settings(false, "export");
    expect(labels()).not.toContain("Export and import");
    expect(screen.queryByTestId("export-section")).toBeNull();
  });
  it("flag true: listed before System, and shown", () => {
    settings(true, "export");
    expect(labels().slice(-2)).toEqual(["Export and import", "System"]);
    expect(screen.getByTestId("export-section")).toBeInTheDocument();
  });
});

// Backend-dev's additions (4a0d357a, 9d01c8ad): the list route, the not-yet codes, and dmId on the result.
describe("D131 with the real routes' additions", () => {
  it("after a reload the latest running or ready export shows again, from GET /api/exports", async () => {
    const api = mockApi({ listExports: vi.fn(async () => [{ ...ready, id: "old", state: "failed", failure: "internal" }, { ...ready, id: "ex9" }]) });
    show(api);
    expect(await screen.findByTestId("export-ready")).toBeInTheDocument();
    expect(screen.getByTestId("export-download").getAttribute("href")).toBe("/api/exports/ex9/file");
  });
  it("nothing kept: the card stays closed", async () => {
    const api = mockApi();
    show(api);
    await waitFor(() => expect(api.listExports).toHaveBeenCalled());
    expect(screen.getByTestId("export-open")).toBeInTheDocument();
  });
  it.each([["include_not_supported_yet", EXPORT_TEXT.includeNotYet], ["scope_not_supported_yet", EXPORT_TEXT.scopeNotYet]])("%s is said in words", async (code, words) => {
    const api = mockApi({ startExport: vi.fn(async () => { throw new ApiError(400, code); }) });
    show(api);
    fireEvent.click(screen.getByTestId("export-open"));
    fireEvent.click(screen.getByTestId("export-scope-workspace"));
    type("export-pass", PASS); type("export-pass-again", PASS);
    fireEvent.click(screen.getByTestId("export-start"));
    expect(await screen.findByText(words)).toBeInTheDocument();
  });
  it("done links each agent to the dmId the server sent, without reading the agents again", async () => {
    const api = mockApi({ applyImport: vi.fn(async () => ({ agents: [{ sourceId: "a", id: "new1", name: "Ada", dmId: "dm-new1" }], rooms: 0, messages: 1, vaultEntries: 0, schedulesPaused: 0 })) });
    show(api);
    await waitFor(() => expect(api.agents).toHaveBeenCalledTimes(1)); // the section's own load
    fireEvent.click(screen.getByTestId("import-open"));
    fireEvent.change(screen.getByTestId("import-file"), { target: { files: [new File(["x"], "a.orcie")] } });
    await screen.findByTestId("import-pass");
    type("import-pass", PASS);
    fireEvent.click(screen.getByTestId("import-open-preview"));
    fireEvent.click(await screen.findByTestId("import-apply"));
    const done = await screen.findByTestId("import-done");
    expect(done.querySelector("a")?.getAttribute("href")).toBe("/c/dm-new1");
    expect(api.agents).toHaveBeenCalledTimes(1);
  });
});

// #183 [automapal-orcie-frontend]: every control on these cards hides itself, so each step says where focus goes next
// (it used to fall to the page). Also: the warnings' colour reads 4.5:1, and the mismatch line describes its box.
describe("#183 Export and import keep keyboard focus", () => {
  const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid;
  // fireEvent does not move focus; a keyboard user's focus is on the control they used, as here.
  const hit = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
  const upload = async (api: Api) => {
    show(api);
    hit(screen.getByTestId("import-open"));
    await waitFor(() => expect(focused()).toBe("import-heading"));
    screen.getByTestId("import-file").focus();
    fireEvent.change(screen.getByTestId("import-file"), { target: { files: [new File(["x"], "agents.orcie")] } });
    await waitFor(() => expect(focused()).toBe("import-pass"));
  };
  it("export: open → heading, Cancel → Export…, Start → Download when ready, Delete → heading", async () => {
    show(mockApi());
    hit(screen.getByTestId("export-open"));
    await waitFor(() => expect(focused()).toBe("export-heading"));
    hit(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(focused()).toBe("export-open"));
    hit(screen.getByTestId("export-open"));
    await screen.findAllByTestId("export-agent");
    fireEvent.click(screen.getByTestId("export-scope-workspace"));
    type("export-pass", PASS); type("export-pass-again", PASS);
    hit(screen.getByTestId("export-start"));
    await waitFor(() => expect(focused()).toBe("export-download"));
    hit(screen.getByTestId("export-delete"));
    await waitFor(() => expect(focused()).toBe("export-heading"));
  });
  it("export: a refused start puts focus back in the cleared passphrase box", async () => {
    show(mockApi({ startExport: vi.fn(async () => { throw new ApiError(409, "busy"); }) }));
    hit(screen.getByTestId("export-open"));
    await screen.findAllByTestId("export-agent");
    fireEvent.click(screen.getByTestId("export-scope-workspace"));
    type("export-pass", PASS); type("export-pass-again", PASS);
    hit(screen.getByTestId("export-start"));
    await waitFor(() => expect(focused()).toBe("export-pass"));
  });
  it("export: the mismatch line describes the second box and marks it invalid; the length line describes the first", async () => {
    show(mockApi());
    hit(screen.getByTestId("export-open"));
    type("export-pass", PASS); type("export-pass-again", PASS + "!");
    const again = screen.getByTestId("export-pass-again");
    expect(again).toHaveAttribute("aria-invalid", "true");
    expect(again).toHaveAccessibleDescription(EXPORT_TEXT.mismatch);
    expect(screen.getByTestId("export-pass")).toHaveAccessibleName("Passphrase");
    expect(screen.getByTestId("export-pass").getAttribute("aria-describedby")).toBeTruthy();
  });
  it("import: upload → passphrase, wrong passphrase → passphrase, preview → its first line, apply → done, Close → Import…", async () => {
    let n = 0;
    const api = mockApi({ previewImport: vi.fn(async () => { if (n++ === 0) throw new ApiError(400, "wrong_passphrase_or_damaged"); return preview; }) });
    await upload(api);
    type("import-pass", PASS);
    hit(screen.getByTestId("import-open-preview"));
    await screen.findByTestId("import-error");
    await waitFor(() => expect(focused()).toBe("import-pass"));
    type("import-pass", PASS);
    hit(screen.getByTestId("import-open-preview"));
    await waitFor(() => expect(focused()).toBe("import-preview-lead"));
    hit(screen.getByTestId("import-apply"));
    await waitFor(() => expect(focused()).toBe("import-done-lead"));
    hit(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(focused()).toBe("import-open"));
  });
  it("import: a 403 on apply goes back to the passphrase box; Cancel goes back to Import…", async () => {
    const api = mockApi({ applyImport: vi.fn(async () => { throw new ApiError(403); }) });
    await upload(api);
    type("import-pass", PASS);
    hit(screen.getByTestId("import-open-preview"));
    hit(await screen.findByTestId("import-apply"));
    await waitFor(() => expect(focused()).toBe("import-pass"));
    hit(screen.getByTestId("import-cancel"));
    await waitFor(() => expect(focused()).toBe("import-open"));
  });
});
