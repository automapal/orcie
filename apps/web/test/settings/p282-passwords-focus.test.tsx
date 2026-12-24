// #282 [automapal-orcie-fe-2]: after every grant, ask-grant, share, edit and delete on Passwords, keyboard focus lands on a
// real control, never the page. A switch being saved stays focusable (aria-disabled, not a disabled fieldset), and a second
// press while it saves sends nothing.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Api } from "../../src/api";
import { PasswordsPage, type VaultAgent, type VaultRow } from "../../src/PasswordsPage";
import { Sidebar } from "../../src/Sidebar";

const AT = "2026-12-23T10:00:00.000Z";
const entry = (service: string, over: Partial<VaultRow> = {}): VaultRow =>
  ({ id: `v_${service.replace(/[^A-Za-z0-9]/g, "")}00000000`, service, account: "me@example.com", grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [], ...over }) as VaultRow;
const code = (service: string, over: Partial<VaultRow> = {}) => entry(service, { kind: "code_host", host: "github.com", access: "read", account: "x-access-token", ...over });
const AGENTS: VaultAgent[] = [{ id: "ada", name: "Ada", external: false }, { id: "root", name: "Root", external: false, sudo: true }];
const ASK = { requestId: 7, site: "https://portal.example.net", agentId: "ada" };

function deferred<T>() {
  let resolve!: (v: T) => void;
  const p = new Promise<T>((r) => { resolve = r; });
  return { p, resolve };
}
const api = (list: VaultRow[], over: Record<string, unknown> = {}) => ({
  vaultList: vi.fn(async () => list),
  vaultSetGrants: vi.fn(async (id: string, ids: string[]) => ({ ...list.find((e) => e.id === id)!, grantedTo: ids })),
  vaultRemove: vi.fn(async () => undefined),
  vaultUpdate: vi.fn(async (id: string) => list.find((e) => e.id === id)!),
  vaultUpdateCodeHost: vi.fn(async (id: string) => list.find((e) => e.id === id)!),
  ...over,
}) as unknown as Api & Record<"vaultSetGrants" | "vaultRemove", ReturnType<typeof vi.fn>>;
const page = (a: Api, extra: Record<string, unknown> = {}) =>
  render(<PasswordsPage api={a} agents={AGENTS} agentsUse onSignedOut={() => undefined} {...extra} />);
const press = (testid: string) => { const el = screen.getByTestId(testid); el.focus(); fireEvent.click(el); return el; };
const notBody = () => expect(document.activeElement).not.toBe(document.body);

describe("#282 Passwords: grant switches keep focus", () => {
  it("a switch being saved, a sudo agent's too, stays enabled and focused; a second press sends nothing", async () => {
    const d = deferred<VaultRow>();
    const e = entry("portal");
    const a = api([e], { vaultSetGrants: vi.fn(() => d.p) });
    page(a);
    fireEvent.click(await screen.findByTestId("vault-open-portal"));
    const root = press("vault-grant-portal-Root");
    expect(screen.getByTestId("vault-sudo-portal-Root")).toBeInTheDocument();
    expect(a.vaultSetGrants).toHaveBeenCalledTimes(1);
    expect(root).not.toBeDisabled();
    expect(root).toHaveAttribute("aria-disabled", "true");
    expect(root).toHaveFocus();
    fireEvent.click(screen.getByTestId("vault-grant-portal-Ada"));
    expect(a.vaultSetGrants).toHaveBeenCalledTimes(1);
    await act(async () => { d.resolve({ ...e, grantedTo: ["root"] }); await d.p; });
    await waitFor(() => expect(root).toHaveAttribute("aria-disabled", "false"));
    expect(root).toBeChecked();
    expect(root).toHaveFocus();
  });
  it("a short password still can't be granted", async () => {
    page(api([entry("portal", { short: true })]));
    fireEvent.click(await screen.findByTestId("vault-open-portal"));
    expect(screen.getByTestId("vault-grant-portal-Ada")).toBeDisabled();
  });
});

describe("#282 Passwords: opened from a request", () => {
  const asked = () => entry("portal", { url: "https://portal.example.net/login" });
  it("granting moves focus to the asking agent's switch, now on", async () => {
    const done = vi.fn();
    page(api([asked()]), { ask: ASK, onAskDone: done });
    press((await screen.findByTestId("vault-ask-grant")).dataset.testid!);
    await waitFor(() => expect(screen.getByTestId("vault-grant-portal-Ada")).toHaveFocus());
    expect(screen.getByTestId("vault-grant-portal-Ada")).toBeChecked();
    expect(done).toHaveBeenCalled();
  });
  it("the grant button stays focusable while it saves and sends once", async () => {
    const d = deferred<VaultRow>();
    const a = api([asked()], { vaultSetGrants: vi.fn(() => d.p) });
    page(a, { ask: ASK, onAskDone: vi.fn() });
    const b = press((await screen.findByTestId("vault-ask-grant")).dataset.testid!);
    expect(b).not.toBeDisabled();
    expect(b).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(b);
    expect(a.vaultSetGrants).toHaveBeenCalledTimes(1);
    await act(async () => { d.resolve({ ...asked(), grantedTo: ["ada"] }); await d.p; });
  });
  it("Not now moves focus to the row once the request line goes", async () => {
    const { rerender } = page(api([asked()]), { ask: ASK, onAskDone: vi.fn() });
    const a = api([asked()]);
    press((await screen.findByTestId("vault-ask-dismiss")).dataset.testid!);
    // The parent drops the ask on onAskDone.
    rerender(<PasswordsPage api={a} agents={AGENTS} agentsUse onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId("vault-open-portal")).toHaveFocus());
  });
});

describe("#282 Passwords: forms and steps hand focus back", () => {
  it("delete moves focus to Add password; cancel to Delete", async () => {
    const a = api([entry("portal"), entry("mail")]);
    page(a);
    fireEvent.click(await screen.findByTestId("vault-open-portal"));
    press("vault-remove-portal");
    press("vault-remove-cancel-portal");
    await waitFor(() => expect(screen.getByTestId("vault-remove-portal")).toHaveFocus());
    press("vault-remove-portal");
    const confirm = press("vault-remove-confirm-portal");
    expect(confirm).not.toBeDisabled();
    await waitFor(() => expect(screen.queryByTestId("vault-entry-portal")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("vault-add")).toHaveFocus());
    expect(a.vaultRemove).toHaveBeenCalledTimes(1);
  });
  it("edit save and cancel move focus to Edit", async () => {
    page(api([entry("portal")]));
    fireEvent.click(await screen.findByTestId("vault-open-portal"));
    press("vault-edit-portal");
    press("vault-portal-cancel");
    await waitFor(() => expect(screen.getByTestId("vault-edit-portal")).toHaveFocus());
    press("vault-edit-portal");
    press("vault-portal-save");
    await waitFor(() => expect(screen.getByTestId("vault-edit-portal")).toHaveFocus());
  });
  it("code-host share save and cancel move focus to Agents", async () => {
    const e = code("github.com");
    const a = api([e]);
    page(a);
    fireEvent.click(await screen.findByTestId("vault-open-github.com"));
    press("vault-share-github.com");
    press("vault-share-cancel-github.com");
    await waitFor(() => expect(screen.getByTestId("vault-share-github.com")).toHaveFocus());
    press("vault-share-github.com");
    fireEvent.click(screen.getByTestId("vault-grant-github.com-Ada"));
    const save = press("vault-share-save-github.com");
    expect(save).not.toBeDisabled();
    await waitFor(() => expect(screen.getByTestId("vault-share-github.com")).toHaveFocus());
    expect(a.vaultSetGrants).toHaveBeenCalledTimes(1);
  });
  it("add cancel moves focus to the button that opened the form", async () => {
    page(api([entry("portal")]));
    press((await screen.findByTestId("vault-add")).dataset.testid!);
    press("vault-new-cancel");
    await waitFor(() => expect(screen.getByTestId("vault-add")).toHaveFocus());
    press("vault-add-codehost");
    press("codehost-new-cancel");
    await waitFor(() => expect(screen.getByTestId("vault-add-codehost")).toHaveFocus());
    notBody();
  });
});

describe("#282 Passwords: what axe found", () => {
  it("the grants heading is an h2 under the page's h1 (heading-order)", async () => {
    page(api([entry("portal")]));
    fireEvent.click(await screen.findByTestId("vault-open-portal"));
    expect(document.querySelector(".vault-grants-title")!.tagName).toBe("H2");
  });
  it("Needs you's visible text is inside its accessible name (label-content-name-mismatch)", () => {
    render(<Sidebar selectedId={undefined} onSelect={() => undefined} onSignOut={() => undefined} conversations={[]} agents={[]} agentsLoaded onOpenNeeds={() => undefined} needsCount={1} />);
    const row = screen.getByTestId("open-needs");
    // As axe compares them: punctuation dropped, spaces folded. Without the space the text was "Needs you1".
    const words = (s: string) => s.replace(/[\p{P}]/gu, "").replace(/\s+/g, " ").trim().toLowerCase();
    const text = words(row.textContent!);
    expect(text).toBe("needs you 1");
    expect(words(row.getAttribute("aria-label")!)).toContain(text);
  });
  it("the base button hover can't beat a primary button's colour: (0,2,0) at most", () => {
    const css = readFileSync(join(__dirname, "../..", "src", "styles.css"), "utf8");
    // A bare :not([aria-disabled]) after :hover adds a class's worth and wins over .x button.primary (white on #f1f1f1).
    expect(css).not.toMatch(/:where\(button[^)]*\):hover[^{]*:not\(\[aria-disabled/);
    expect(css).toContain(':where(button):hover:not(:disabled):not(:where([aria-disabled="true"])) {');
  });
});

// #283 [automapal-orcie-fe-2]: async lines are live regions, every control has a name, and Tab follows the order on screen.
describe("#283 Passwords: live lines, labels, keyboard order", () => {
  const FOCUSABLE = "input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]";
  const tabOrder = (root: Element) => [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0).map((el) => el.dataset.testid ?? el.getAttribute("aria-label") ?? el.textContent);
  const named = (el: HTMLElement) => (el instanceof HTMLInputElement && el.labels && [...el.labels].some((l) => l.textContent!.trim() !== "")) || (el.getAttribute("aria-label") ?? "").trim() !== "" || (el.textContent ?? "").trim() !== "";

  it("the loading line is role=status", async () => {
    const d = deferred<VaultRow[]>();
    page(api([], { vaultList: vi.fn(() => d.p) }));
    expect(screen.getByTestId("vault-loading")).toHaveAttribute("role", "status");
    await act(async () => { d.resolve([entry("portal")]); await d.p; });
    expect(screen.queryByTestId("vault-loading")).toBeNull();
  });
  it("Saving… is said in a status region that is there before the save starts", async () => {
    const d = deferred<VaultRow>();
    const e = entry("portal");
    page(api([e], { vaultUpdate: vi.fn(() => d.p) }));
    fireEvent.click(await screen.findByTestId("vault-open-portal"));
    press("vault-edit-portal");
    const live = screen.getByTestId("vault-portal-saving");
    expect(live).toHaveAttribute("role", "status");
    expect(live).toHaveTextContent(/^$/);
    press("vault-portal-save");
    await waitFor(() => expect(live).toHaveTextContent("Saving…"));
    await act(async () => { d.resolve(e); await d.p; });
    await waitFor(() => expect(screen.getByTestId("vault-note")).toHaveAttribute("role", "status"));
  });
  it("the code-host share form has its own saving status", async () => {
    page(api([code("github.com")]));
    fireEvent.click(await screen.findByTestId("vault-open-github.com"));
    press("vault-share-github.com");
    expect(screen.getByTestId("vault-share-saving-github.com")).toHaveAttribute("role", "status");
  });
  it("the add forms: every control is named, no tabindex jumps, Tab goes top to bottom", async () => {
    page(api([entry("portal")]));
    press((await screen.findByTestId("vault-add")).dataset.testid!);
    const form = screen.getByTestId("vault-form-new");
    form.querySelectorAll<HTMLElement>("input, button").forEach((el) => expect(named(el), el.outerHTML).toBe(true));
    expect(form.querySelector("[tabindex]:not([tabindex='-1']):not([tabindex='0'])")).toBeNull();
    const order = tabOrder(form);
    expect(order.indexOf("vault-service")).toBeLessThan(order.indexOf("vault-new-account"));
    expect(order.indexOf("vault-new-account")).toBeLessThan(order.indexOf("vault-new-url"));
    expect(order.indexOf("vault-new-url")).toBeLessThan(order.indexOf("vault-new-secret"));
    expect(order.indexOf("vault-new-secret")).toBeLessThan(order.indexOf("vault-new-cancel"));
    press("vault-new-cancel");
    press("vault-add-codehost");
    const ch = screen.getByTestId("codehost-form-new");
    ch.querySelectorAll<HTMLElement>("input, button").forEach((el) => expect(named(el), el.outerHTML).toBe(true));
    const want = ["codehost-host", "codehost-service", "codehost-new-account", "codehost-new-access-read", "codehost-new-access-write", "codehost-new-secret", "codehost-new-cancel"];
    expect(tabOrder(ch).filter((x) => want.includes(x!))).toEqual(want);
  });
  it("the list: search, the add buttons and each row are named; nothing on the page has a positive tabindex", async () => {
    page(api([entry("portal"), code("github.com")]));
    await screen.findByTestId("vault-open-portal");
    const p = screen.getByTestId("passwords-page");
    p.querySelectorAll<HTMLElement>("input, button").forEach((el) => expect(named(el), el.outerHTML).toBe(true));
    expect([...p.querySelectorAll<HTMLElement>("[tabindex]")].filter((el) => el.tabIndex > 0)).toEqual([]);
    const order = tabOrder(p);
    expect(order.slice(0, 3)).toEqual(["vault-search", "vault-add", "vault-add-codehost"]);
  });
});
