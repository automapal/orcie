// [automapal-orcie-frontend] #215: a11y of Settings → Export and import and Settings → Skills. Escape closes what is open and
// says where focus lands; a refusal line describes the control focus is sent back to; sections and lists are named by the
// headings on screen; loading is announced.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportImportSection, forgetLastExport } from "../../src/ExportImportSection";
import { SkillsSettingsSection } from "../../src/SkillsSettingsSection";
import { Api as ApiClass, ApiError, type Api } from "../../src/api";
import type { ExportView, ImportPreview } from "../../src/contract";

const agent = (id: string, name: string) => ({ id, name, dmId: `dm-${id}`, org: { manager: "", team: "" }, kind: "container", role: "dev", providerId: "fake", model: "m", status: "idle", profile: { role: "" } });
const PASS = "correct horse battery";
const ready: ExportView = { id: "ex1", state: "ready", scope: "agents", agents: 1, bytes: 2048, sha256: "a".repeat(64), createdAt: "2026-12-16T10:00:00Z", expiresAt: "2026-12-17T10:00:00Z" };
const preview: ImportPreview = { id: "im1", agents: [{ name: "Ada", newName: "Ada 2", conversations: 2, messages: 30, notes: 4, dataBytes: 4096, browser: false, raised: { vaultGrants: 0 } }],
  rooms: [], vaultEntries: 0, people: 0, schedules: 0, warnings: [] };
function mockApi(over: Partial<Record<string, unknown>> = {}) {
  return {
    agents: vi.fn(async () => [agent("ada", "Ada")]),
    startExport: vi.fn(async () => ready),
    exportStatus: vi.fn(async () => ready),
    listExports: vi.fn(async () => []),
    deleteExport: vi.fn(async () => undefined),
    uploadImport: vi.fn(() => ({ done: Promise.resolve({ id: "im1" }), abort: vi.fn() })),
    previewImport: vi.fn(async () => preview),
    applyImport: vi.fn(async () => ({ agents: [{ sourceId: "ada", id: "ada2", name: "Ada 2", dmId: "dm-ada2" }], rooms: 0, messages: 30, vaultEntries: 0, schedulesPaused: 0 })),
    cancelImport: vi.fn(async () => undefined),
    ...over,
  } as unknown as Api & Record<string, ReturnType<typeof vi.fn>>;
}
const show = (api: Api) => render(<ExportImportSection api={api} onSignedOut={() => undefined} twoFactor onSetUpTwoFactor={() => undefined} />);
const type = (id: string, v: string) => fireEvent.change(screen.getByTestId(id), { target: { value: v } });
const esc = (id: string) => { const el = screen.getByTestId(id); el.focus(); fireEvent.keyDown(el, { key: "Escape" }); };
// A real click focuses the button first; focusAfter only moves focus off a control that went away or was disabled.
const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
const focused = () => document.activeElement?.getAttribute("data-testid");
const describedBy = (id: string) => (screen.getByTestId(id).getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);
afterEach(() => { forgetLastExport(); localStorage.clear(); sessionStorage.clear(); });

async function openExport(api: Api) {
  show(api);
  fireEvent.click(screen.getByTestId("export-open"));
  await screen.findAllByTestId("export-agent");
  fireEvent.click(screen.getByTestId("export-scope-workspace"));
  type("export-pass", PASS); type("export-pass-again", PASS);
}
async function toPass(api: Api) {
  show(api);
  fireEvent.click(screen.getByTestId("import-open"));
  fireEvent.change(screen.getByTestId("import-file"), { target: { files: [new File(["x"], "agents.orcie")] } });
  await screen.findByTestId("import-pass");
}

describe("#215 Export card", () => {
  it("the section is named by its visible heading", () => {
    show(mockApi());
    const s = screen.getByTestId("export-section");
    const h = document.getElementById(s.getAttribute("aria-labelledby") ?? "");
    expect(h?.tagName).toBe("H2");
    expect(s).not.toHaveAttribute("aria-label");
  });
  it("Escape on the open form is Cancel: the form closes, the passphrase is gone, focus is on Export", async () => {
    await openExport(mockApi());
    esc("export-pass");
    await waitFor(() => expect(focused()).toBe("export-open"));
    expect(screen.queryByTestId("export-pass")).toBeNull();
    fireEvent.click(screen.getByTestId("export-open"));
    expect((screen.getByTestId("export-pass") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByTestId("export-cancel"));
    await waitFor(() => expect(focused()).toBe("export-open"));
  });
  it("a refused start is read on the passphrase box focus goes back to", async () => {
    await openExport(mockApi({ startExport: vi.fn(async () => { throw new ApiError(409, "export_running"); }) }));
    press(screen.getByTestId("export-start"));
    const err = await screen.findByTestId("export-error");
    await waitFor(() => expect(focused()).toBe("export-pass"));
    expect(describedBy("export-pass")).toContain(err.id);
    expect(describedBy("export-pass").length).toBe(2); // the passphrase rule stays too
  });
  it("ready: Copy names the hash; Escape on the retire list closes it onto its toggle; a failed delete is read on Delete", async () => {
    let n = 0;
    await openExport(mockApi({ deleteExport: vi.fn(async () => { if (n++ === 0) throw new ApiError(500, "boom"); }) }));
    press(screen.getByTestId("export-start"));
    await screen.findByTestId("export-download");
    expect(describedBy("export-sha-copy")).toEqual([screen.getByTestId("export-sha").id]);
    const toggle = screen.getByTestId("export-retire");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle.getAttribute("aria-controls")).toBe(screen.getByTestId("export-retire-list").id);
    press(screen.getByTestId("export-delete"));
    const err = await screen.findByTestId("export-error");
    await waitFor(() => expect(focused()).toBe("export-delete"));
    expect(describedBy("export-delete")).toEqual([err.id]);
    esc("export-delete"); // Delete is outside the list: the list closes, focus stays put
    expect(focused()).toBe("export-delete");
    fireEvent.click(toggle);
    const link = screen.getByTestId("export-retire-list").querySelector("a")!;
    link.focus(); fireEvent.keyDown(link, { key: "Escape" });
    await waitFor(() => expect(focused()).toBe("export-retire"));
    press(screen.getByTestId("export-delete")); // the retry works: the form is back with no stale refusal
    await screen.findByTestId("export-pass");
    expect(screen.queryByTestId("export-error")).toBeNull();
    expect(screen.queryByTestId("export-retire-list")).toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});

describe("#215 Import card", () => {
  it("Escape before and after the upload is Cancel, onto Import", async () => {
    const api = mockApi();
    show(api);
    fireEvent.click(screen.getByTestId("import-open"));
    esc("import-file");
    await waitFor(() => expect(focused()).toBe("import-open"));
    expect(screen.queryByTestId("import-card")).toBeNull();
    cleanup();
    await toPass(api);
    type("import-pass", PASS);
    esc("import-pass");
    await waitFor(() => expect(focused()).toBe("import-open"));
    expect(api.cancelImport).toHaveBeenCalledWith("im1");
  });
  it("a wrong passphrase is read on the passphrase box and marks it invalid", async () => {
    await toPass(mockApi({ previewImport: vi.fn(async () => { throw new ApiError(400, "wrong_passphrase_or_damaged"); }) }));
    expect(screen.getByTestId("import-pass")).not.toHaveAttribute("aria-describedby");
    type("import-pass", PASS);
    press(screen.getByTestId("import-open-preview"));
    const err = await screen.findByTestId("import-error");
    expect(describedBy("import-pass")).toEqual([err.id]);
    expect(screen.getByTestId("import-pass")).toHaveAttribute("aria-invalid", "true");
  });
  it("a failed apply is read on Import; Escape once done is Close, onto Import", async () => {
    let fails = true;
    const api = mockApi({ applyImport: vi.fn(async () => { if (fails) { fails = false; throw new ApiError(500, "boom"); } return { agents: [{ sourceId: "ada", id: "ada2", name: "Ada 2", dmId: "dm-ada2" }], rooms: 0, messages: 30, vaultEntries: 0, schedulesPaused: 0 }; }) });
    await toPass(api);
    type("import-pass", PASS);
    press(screen.getByTestId("import-open-preview"));
    press(await screen.findByTestId("import-apply"));
    const err = await screen.findByTestId("import-error");
    expect(describedBy("import-apply")).toEqual([err.id]);
    press(screen.getByTestId("import-apply"));
    await screen.findByTestId("import-done");
    esc("import-close");
    await waitFor(() => expect(focused()).toBe("import-open"));
  });
});


describe("#215 Skills", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  function api(slow = false) {
    return new ApiClass({ fetch: (async (url: string | URL | Request) => {
      const u = String(url);
      if (u === "/api/session") return json({ personId: "owner", displayName: "O", role: "owner", secondFactorPassed: true, csrfToken: "tok" });
      if (slow) await new Promise(() => undefined);
      if (u === "/api/agents") return json({ agents: [{ id: "a1", name: "Ada", kind: "container", providerId: "claude", dmId: "dm-a1", profile: {}, org: {} }] });
      if (u.startsWith("/api/local/skills")) return json({ skills: [{ name: "review", source: { kind: "user" }, description: "helps", files: 1, bytes: 10 }], picked: ["review", "gone-one"], folders: [] });
      if (u === "/api/local/mcp") return json({ servers: [{ name: "linear", transport: "http", host: "l.example.com", envNames: [], headerNames: [], source: { kind: "user" } }], connectors: [] });
      if (u.startsWith("/api/local/mcp?")) return json({ servers: [], connectors: [], picked: [] });
      return json({ error: "missing" }, 404);
    }) as unknown as typeof fetch });
  }
  it("loading is announced", async () => {
    const a = api(true); await a.session();
    render(<SkillsSettingsSection api={a} onSignedOut={() => undefined} />);
    // [automapal-orcie-fe-4] main (#350) says Loading in one always-mounted status, not on the loading line.
    await screen.findByTestId("skills-settings-loading");
    const status = screen.getByTestId("skills-settings-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent(/\S/);
  });
  it("each list is named by the heading above it; Escape changes nothing", async () => {
    const a = api(); await a.session();
    render(<SkillsSettingsSection api={a} onSignedOut={() => undefined} />);
    for (const id of ["skills-settings-list", "skills-settings-mcp-list"]) {
      const list = await screen.findByTestId(id);
      const h = document.getElementById(list.getAttribute("aria-labelledby") ?? "");
      expect(h?.tagName).toBe("H3");
    }
    expect(screen.getByTestId("skills-settings-gone")).toHaveTextContent("gone-one");
    const head = screen.getByTestId("skills-settings-heading");
    head.focus(); fireEvent.keyDown(head, { key: "Escape" });
    expect(focused()).toBe("skills-settings-heading");
  });
});
