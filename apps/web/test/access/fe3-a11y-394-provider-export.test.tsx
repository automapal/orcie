// Lead #394 [automapal-orcie-fe-3]: a11y pass on a provider's accounts (ProviderAccounts) and Settings → Export and import,
// in en and zh-CN. A refused account name describes its box (rename and add), and a refused add name keeps focus in the box;
// a refused export start and a refused import passphrase describe the passphrase box focus goes back to; the team count
// describes the "The team of" list instead of being part of its name; Copy on the export's hash is announced by a status.
// Test ids: fe3-394-* (spec 08).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api } from "../../src/api";
import type { ExportView, ProviderAccount } from "../../src/contract";
import { ExportImportSection, forgetLastExport } from "../../src/ExportImportSection";
import { ProvidersSection } from "../../src/Providers";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); forgetLastExport(); localStorage.clear(); sessionStorage.clear(); vi.unstubAllGlobals(); });
const LOCALES = ["en", "zh-CN"] as const;
const hit = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };
const type = (id: string, v: string) => fireEvent.change(screen.getByTestId(id), { target: { value: v } });
const text = (id: string) => screen.getByTestId(id).textContent ?? "";

const A = "a".repeat(32), B = "b".repeat(32);
const acct = (id: string, label: string): ProviderAccount => ({ id, providerId: "claude", label, signedIn: true, kind: "oauth", addedAt: "2026-12-20T00:00:00Z" });
function providers() {
  const accounts = [acct(A, "Default"), acct(B, "Work")];
  const api = {
    providers: vi.fn(async () => [{ id: "claude", label: "claude", signedIn: true }]),
    providerAccounts: vi.fn(async () => accounts),
    renameProviderAccount: vi.fn(async () => { throw new ApiError(409, "label_taken"); }),
    signOutProviderAccount: vi.fn(async () => undefined),
    saveClaudeToken: vi.fn(async () => undefined),
  };
  render(<ProvidersSection api={api as unknown as Api} onSignedOut={() => undefined} />);
  return api;
}

describe.each(LOCALES)("ProviderAccounts a11y (#394), %s", (loc) => {
  it("fe3-394-acct-rename: a refused rename describes the name box and marks it invalid", async () => {
    act(() => setLocale(loc));
    providers();
    hit(await screen.findByTestId(`account-rename-${B}`));
    type(`account-rename-input-${B}`, "Default");
    hit(screen.getByTestId(`account-rename-save-${B}`));
    await screen.findByTestId(`account-rename-error-${B}`);
    const box = screen.getByTestId(`account-rename-input-${B}`);
    expect(text(`account-rename-error-${B}`)).toBe(t("settings.providers.accounts.labelTaken"));
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(box).toHaveAccessibleDescription(t("settings.providers.accounts.labelTaken"));
    await waitFor(() => expect(box).toHaveFocus());
  });

  it("fe3-394-acct-add: a refused new name joins the hint in the box's description, and focus goes back to the box", async () => {
    act(() => setLocale(loc));
    providers();
    // Wait for the account list itself, not only the Add button: the name check compares against loaded accounts, and
    // under load the button can render before they arrive (commander #6002, flaky ~1 in 3). [automapal-orcie-fe-3]
    await screen.findByTestId(`account-rename-${B}`);
    hit(screen.getByTestId("account-add-claude"));
    const box = await screen.findByTestId("account-add-input-claude");
    expect(box).toHaveAccessibleDescription(t("settings.providers.accounts.addHint"));
    type("account-add-input-claude", "Work");
    hit(screen.getByTestId("account-add-next-claude"));
    const both = `${t("settings.providers.accounts.addHint")} ${t("settings.providers.accounts.labelTaken")}`;
    await waitFor(() => expect(box).toHaveAccessibleDescription(both));
    expect(text("account-add-error-claude")).toBe(t("settings.providers.accounts.labelTaken"));
    expect(box).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(box).toHaveFocus());
  });
});

const agent = (id: string, name: string, manager = "") => ({ id, name, dmId: `dm-${id}`, org: { manager, team: "" }, kind: "container", role: "dev", providerId: "fake", model: "m", status: "idle", profile: { role: "" } });
const AGENTS = [agent("ada", "Ada"), agent("bo", "Bo", "ada"), agent("cy", "Cy", "bo")];
const PASS = "correct horse battery";
const ready: ExportView = { id: "ex1", state: "ready", scope: "agents", agents: 1, bytes: 2048, sha256: "a".repeat(64), createdAt: "2026-12-16T10:00:00Z", expiresAt: "2026-12-17T10:00:00Z" };
function exportApi(over: Record<string, unknown> = {}) {
  return {
    agents: vi.fn(async () => AGENTS),
    startExport: vi.fn(async () => { throw new ApiError(409, "busy"); }),
    exportStatus: vi.fn(async () => ready),
    listExports: vi.fn(async () => []),
    deleteExport: vi.fn(async () => undefined),
    uploadImport: vi.fn(() => ({ done: Promise.resolve({ id: "im1" }), abort: vi.fn() })),
    previewImport: vi.fn(async () => { throw new ApiError(400, "wrong_passphrase_or_damaged"); }),
    applyImport: vi.fn(async () => undefined),
    cancelImport: vi.fn(async () => undefined),
    ...over,
  } as unknown as Api;
}
const showExport = (api: Api) => render(<ExportImportSection api={api} onSignedOut={() => undefined} twoFactor plain={false} onSetUpTwoFactor={() => undefined} />);

describe.each(LOCALES)("Export and import a11y (#394), %s", (loc) => {
  it("fe3-394-export-start-error: a refused start describes the passphrase box focus goes back to", async () => {
    act(() => setLocale(loc));
    showExport(exportApi());
    hit(screen.getByTestId("export-open"));
    await screen.findAllByTestId("export-agent");
    fireEvent.click(screen.getByTestId("export-scope-workspace"));
    type("export-pass", PASS); type("export-pass-again", PASS);
    hit(screen.getByTestId("export-start"));
    const err = await screen.findByTestId("export-error");
    await waitFor(() => expect(screen.getByTestId("export-pass")).toHaveFocus());
    expect(screen.getByTestId("export-pass")).toHaveAccessibleDescription(expect.stringContaining(err.textContent ?? "-"));
    expect(err.textContent).toBeTruthy();
  });

  it("fe3-394-export-team: the team count describes the list, and is not part of its name", async () => {
    act(() => setLocale(loc));
    showExport(exportApi());
    hit(screen.getByTestId("export-open"));
    await screen.findAllByTestId("export-agent");
    fireEvent.click(screen.getByTestId("export-scope-team"));
    fireEvent.change(screen.getByTestId("export-team-root"), { target: { value: "ada" } });
    const list = screen.getByTestId("export-team-root");
    expect(list).toHaveAccessibleName(t("settings.export.teamOf"));
    expect(list).toHaveAccessibleDescription(t("settings.export.teamCount", { count: 3 }));
    expect(text("export-team-count")).toBe(t("settings.export.teamCount", { count: 3 }));
  });

  it("fe3-394-export-copy: Copy on the hash is announced by a status that is always there", async () => {
    act(() => setLocale(loc));
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    showExport(exportApi({ listExports: vi.fn(async () => [ready]) }));
    const copy = await screen.findByTestId("export-sha-copy");
    const status = screen.getByTestId("export-sha-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent("");
    expect(copy).toHaveAccessibleName(t("common.copy"));
    hit(copy);
    await waitFor(() => expect(status).toHaveTextContent(t("common.copied")));
    expect(writeText).toHaveBeenCalledWith("a".repeat(64));
  });

  it("fe3-394-import-pass: a refused passphrase describes the box focus goes back to", async () => {
    act(() => setLocale(loc));
    showExport(exportApi());
    hit(screen.getByTestId("import-open"));
    const file = await screen.findByTestId("import-file");
    file.focus();
    fireEvent.change(file, { target: { files: [new File(["x"], "agents.orcie")] } });
    await waitFor(() => expect(screen.getByTestId("import-pass")).toHaveFocus());
    expect(screen.getByTestId("import-pass")).not.toHaveAttribute("aria-describedby");
    type("import-pass", PASS);
    hit(screen.getByTestId("import-open-preview"));
    const err = await screen.findByTestId("import-error");
    await waitFor(() => expect(screen.getByTestId("import-pass")).toHaveFocus());
    expect(err.textContent).toBeTruthy();
    expect(screen.getByTestId("import-pass")).toHaveAccessibleDescription(err.textContent ?? "-");
  });
});
