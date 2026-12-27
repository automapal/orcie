// [automapal-orcie-frontend] Passwords a11y: Try again lands focus on Add, only the newest list read counts, a new row hidden
// by the search still takes focus (the search is cleared), the search's result count is announced, and the delete step is
// described by its question.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../../src/api";
import { PasswordsPage, type VaultAgent, type VaultRow } from "../../src/PasswordsPage";
import { setLocale } from "../../src/i18n";

const AT = "2026-12-23T10:00:00.000Z";
const entry = (service: string, over: Partial<VaultRow> = {}): VaultRow =>
  ({ id: `v_${service}00000000`, service, account: "me@example.com", url: `https://${service}.example.net/login`, grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [], ...over }) as VaultRow;
const AGENTS: VaultAgent[] = [{ id: "ada", name: "Ada", external: false }];
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const p = new Promise<T>((r, j) => { resolve = r; reject = j; });
  return { p, resolve, reject };
}
const page = (a: Partial<Record<keyof Api, unknown>>) =>
  render(<PasswordsPage api={a as unknown as Api} agents={AGENTS} agentsUse onSignedOut={() => undefined} />);
const press = (testid: string) => { const el = screen.getByTestId(testid); el.focus(); fireEvent.click(el); return el; };
const down = () => new ApiError(503, "vault_unavailable");

afterEach(() => setLocale("en"));

describe("Passwords a11y: loading", () => {
  it("Try again goes once the list is in, and focus moves to Add, not the page", async () => {
    const vaultList = vi.fn().mockRejectedValueOnce(down()).mockResolvedValueOnce([entry("portal")]);
    page({ vaultList });
    press((await screen.findByTestId("vault-load-retry")).dataset.testid!);
    await waitFor(() => expect(screen.getByTestId("vault-add")).toHaveFocus());
    expect(screen.queryByTestId("vault-load-error")).toBeNull();
  });
  it("with no passwords yet, focus moves to the empty step's Add", async () => {
    const vaultList = vi.fn().mockRejectedValueOnce(down()).mockResolvedValueOnce([]);
    page({ vaultList });
    press((await screen.findByTestId("vault-load-retry")).dataset.testid!);
    await waitFor(() => expect(screen.getByTestId("vault-add")).toHaveFocus());
    expect(screen.getByTestId("vault-empty")).toContainElement(document.activeElement as HTMLElement);
  });
  it("an older read that answers last doesn't bring the error back over the newer list", async () => {
    const first = deferred<VaultRow[]>(), second = deferred<VaultRow[]>();
    const vaultList = vi.fn().mockRejectedValueOnce(down()).mockReturnValueOnce(first.p).mockReturnValueOnce(second.p);
    page({ vaultList });
    const retry = await screen.findByTestId("vault-load-retry");
    fireEvent.click(retry); fireEvent.click(retry);
    await act(async () => { second.resolve([entry("portal")]); await second.p; });
    await act(async () => { first.reject(down()); await first.p.catch(() => undefined); });
    expect(screen.queryByTestId("vault-load-error")).toBeNull();
    expect(screen.getByTestId("vault-open-portal")).toBeInTheDocument();
  });
});

describe("Passwords a11y: search", () => {
  it("how many rows the search leaves is said in a live region that is always there", async () => {
    page({ vaultList: vi.fn(async () => [entry("portal"), entry("mail")]) });
    const status = await screen.findByTestId("vault-search-status");
    expect(status).toHaveAttribute("role", "status");
    expect(status).toHaveTextContent(/^$/);
    fireEvent.change(screen.getByTestId("vault-search"), { target: { value: "port" } });
    expect(screen.getByTestId("vault-search-status")).toBe(status);
    expect(status).toHaveTextContent("1 password shown.");
    fireEvent.change(screen.getByTestId("vault-search"), { target: { value: "example" } });
    expect(status).toHaveTextContent("2 passwords shown.");
    fireEvent.change(screen.getByTestId("vault-search"), { target: { value: "zzz" } });
    expect(status).toHaveTextContent("No password matches “zzz”.");
    setLocale("zh-CN");
    await waitFor(() => expect(status).toHaveTextContent("没有与“zzz”匹配的密码。"));
    fireEvent.change(screen.getByTestId("vault-search"), { target: { value: "port" } });
    expect(status).toHaveTextContent("显示 1 个密码。");
  });
  it("a new login the search would hide: the search is cleared and focus lands on its row", async () => {
    const made = entry("portal");
    page({ vaultList: vi.fn(async () => [entry("mail")]), vaultCreate: vi.fn(async () => made) });
    fireEvent.change(await screen.findByTestId("vault-search"), { target: { value: "mail" } });
    press("vault-add");
    fireEvent.change(screen.getByTestId("vault-service"), { target: { value: "portal" } });
    fireEvent.change(screen.getByTestId("vault-new-account"), { target: { value: "me@example.com" } });
    fireEvent.change(screen.getByTestId("vault-new-url"), { target: { value: "https://portal.example.net/login" } });
    fireEvent.change(screen.getByTestId("vault-new-secret"), { target: { value: "long-enough-1" } });
    press("vault-new-save");
    await waitFor(() => expect(screen.getByTestId("vault-open-portal")).toHaveFocus());
    expect(screen.getByTestId("vault-search")).toHaveValue("");
  });
});

describe("Passwords a11y: delete step", () => {
  it("the alertdialog is described by its question", async () => {
    page({ vaultList: vi.fn(async () => [entry("portal")]) });
    fireEvent.click(await screen.findByTestId("vault-open-portal"));
    press("vault-remove-portal");
    const dlg = screen.getByTestId("vault-remove-ask-portal");
    const q = document.getElementById(dlg.getAttribute("aria-describedby") ?? "");
    expect(q).not.toBeNull();
    expect(dlg).toContainElement(q);
    expect(q).toHaveTextContent("portal");
    expect(screen.getByTestId("vault-remove-confirm-portal")).toHaveFocus();
  });
});

describe("Passwords a11y: focus after a control left the page", () => {
  it("Delete: focus still reported on the removed confirm button (Chrome, before its focus fixup) still moves to Add", async () => {
    const vaultRemove = vi.fn(async () => undefined);
    page({ vaultList: vi.fn(async () => [entry("portal"), entry("mail")]), vaultRemove });
    fireEvent.click(await screen.findByTestId("vault-open-portal"));
    press("vault-remove-portal");
    const confirm = screen.getByTestId("vault-remove-confirm-portal");
    const real = Object.getOwnPropertyDescriptor(Document.prototype, "activeElement")!;
    // The browser keeps naming the button after it is gone, until its focus fixup runs.
    Object.defineProperty(document, "activeElement", { configurable: true, get: () => (confirm.isConnected ? real.get!.call(document) : confirm) });
    try {
      fireEvent.click(confirm);
      await waitFor(() => expect(screen.queryByTestId("vault-entry-portal")).toBeNull());
      await waitFor(() => expect(real.get!.call(document)).toBe(screen.getByTestId("vault-add")));
    } finally { delete (document as unknown as { activeElement?: unknown }).activeElement; }
  });
});
