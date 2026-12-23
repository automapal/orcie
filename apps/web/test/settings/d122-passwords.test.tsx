// D122 (Author: automapal-frontend-dev): Passwords as its own page. A list with the site, the account, who can use it and its
// last use; search; a panel per login (edit, agent switches, delete with confirm); an empty state that explains it.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, normalizeVaultEntry } from "../../src/api";
import { PasswordsPage, lastUsedText, matchesSearch, rowTitle, type VaultAgent, type VaultRow } from "../../src/PasswordsPage";
import { Sidebar } from "../../src/Sidebar";

const AT = "2026-12-05T10:00:00.000Z";
const entry = (service: string, over: Partial<VaultRow> = {}): VaultRow =>
  ({ id: `v_${service.replace(/[^A-Za-z0-9]/g, "")}00000000`, service, account: `${service}@example.com`, grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [], ...over }) as VaultRow;
const AGENTS: VaultAgent[] = [{ id: "a_ada", name: "Ada", external: false }, { id: "a_bob", name: "Bob", external: false }];
const api = (list: VaultRow[], over: Record<string, unknown> = {}) => ({
  vaultList: vi.fn(async () => list),
  vaultSetGrants: vi.fn(async (id: string, ids: string[]) => ({ ...list.find((e) => e.id === id)!, grantedTo: ids })),
  vaultRemove: vi.fn(async () => undefined),
  ...over,
}) as unknown as Api & { vaultSetGrants: ReturnType<typeof vi.fn> };
const page = (a: Api) => render(<PasswordsPage api={a} agents={AGENTS} agentsUse onSignedOut={() => undefined} />);

describe("D122 Passwords: the list", () => {
  it("each row shows the site, the name, the account, who can use it and the last use", async () => {
    const now = Date.now();
    page(api([entry("supplier", { url: "https://portal.supplier.example/login", grantedTo: ["a_ada"], lastUsedAt: new Date(now - 3 * 3600_000).toISOString(), lastUsedBy: "a_ada" })]));
    const row = await screen.findByTestId("vault-open-supplier");
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(row).toHaveTextContent("portal.supplier.example");
    expect(row).toHaveTextContent("supplier");
    expect(row).toHaveTextContent("supplier@example.com");
    expect(screen.getByTestId("vault-who-supplier")).toHaveTextContent("Used by Ada.");
    expect(screen.getByTestId("vault-used-supplier")).toHaveTextContent("Last used 3 h ago by Ada");
    expect(screen.queryByTestId("vault-panel-supplier")).toBeNull();
  });
  it("no last use from the server shows no last-use line, never a guess", async () => {
    page(api([entry("mail", { url: "https://mail.example/" })]));
    await screen.findByTestId("vault-open-mail");
    expect(screen.queryByTestId("vault-used-mail")).toBeNull();
  });
  it("search matches the site, the name, the account and agent names, and says when nothing matches", async () => {
    page(api([entry("github", { url: "https://github.com/login", grantedTo: ["a_bob"] }), entry("mail", { url: "https://mail.example/" })]));
    const q = await screen.findByTestId("vault-search");
    fireEvent.change(q, { target: { value: "BOB" } });
    expect(screen.getByTestId("vault-entry-github")).toBeInTheDocument();
    expect(screen.queryByTestId("vault-entry-mail")).toBeNull();
    fireEvent.change(q, { target: { value: "mail.ex" } });
    expect(screen.queryByTestId("vault-entry-github")).toBeNull();
    fireEvent.change(q, { target: { value: "nothing-here" } });
    expect(screen.getByTestId("vault-no-match")).toHaveTextContent("No password matches “nothing-here”.");
  });
  it("the empty state explains what it's for and offers Add password", async () => {
    page(api([]));
    const empty = await screen.findByTestId("vault-empty");
    expect(empty).toHaveTextContent("No passwords yet");
    expect(empty).toHaveTextContent("You choose which agents can use each one");
    expect(empty).toHaveTextContent("only on the site you saved with it");
    expect(within(empty).getByTestId("vault-add")).toHaveTextContent("Add password");
    expect(screen.queryByTestId("vault-search")).toBeNull();
  });
});

describe("D122 Passwords: the panel", () => {
  it("opens and closes one row at a time", async () => {
    page(api([entry("github"), entry("mail")]));
    fireEvent.click(await screen.findByTestId("vault-open-github"));
    expect(screen.getByTestId("vault-open-github")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("vault-panel-github")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("vault-open-mail"));
    expect(screen.queryByTestId("vault-panel-github")).toBeNull();
    expect(screen.getByTestId("vault-panel-mail")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("vault-open-mail"));
    expect(screen.queryByTestId("vault-panel-mail")).toBeNull();
  });
  it("a switch turned off sends the list without that agent, and the panel stays open", async () => {
    const a = api([entry("github", { grantedTo: ["a_ada", "a_bob"] })]);
    page(a);
    fireEvent.click(await screen.findByTestId("vault-open-github"));
    fireEvent.click(screen.getByTestId("vault-grant-github-Ada"));
    await waitFor(() => expect(a.vaultSetGrants).toHaveBeenCalledWith("v_github00000000", ["a_bob"]));
    expect(await screen.findByTestId("vault-who-github")).toHaveTextContent("Used by Bob.");
    expect(screen.getByTestId("vault-panel-github")).toBeInTheDocument();
    expect(screen.getByTestId("vault-grant-github-Ada")).not.toBeChecked();
  });
  it("a write keeps the last use the list had", async () => {
    page(api([entry("github", { lastUsedAt: new Date(Date.now() - 120_000).toISOString() })]));
    fireEvent.click(await screen.findByTestId("vault-open-github"));
    fireEvent.click(screen.getByTestId("vault-grant-github-Bob"));
    await screen.findByTestId("vault-note");
    expect(screen.getByTestId("vault-used-github")).toHaveTextContent("Last used 2 min ago");
  });
});

describe("D122 Passwords: helpers", () => {
  it("titles a row by its site's host, a code-host token by its host, else by name", () => {
    expect(rowTitle(entry("x", { url: "https://a.example/login" }))).toBe("a.example");
    expect(rowTitle(entry("x"))).toBe("x");
    expect(rowTitle(entry("gh", { kind: "code_host", host: "github.com" }))).toBe("github.com");
  });
  it("search ignores case and blanks", () => {
    expect(matchesSearch(entry("Mail"), "  mAIL ", [])).toBe(true);
    expect(matchesSearch(entry("Mail"), "", [])).toBe(true);
    expect(matchesSearch(entry("Mail"), "ada", ["Ada"])).toBe(true);
    expect(matchesSearch(entry("Mail"), "zed", ["Ada"])).toBe(false);
  });
  it("last use names a known agent only", () => {
    const now = Date.parse("2026-12-15T12:00:00Z");
    expect(lastUsedText(entry("m", { lastUsedAt: "2026-12-15T11:00:00Z", lastUsedBy: "a_gone" }), () => undefined, now)).toBe("Last used 1 h ago");
    expect(lastUsedText(entry("m"), () => "Ada", now)).toBeUndefined();
    expect(lastUsedText(entry("m", { lastUsedAt: "nope" }), () => "Ada", now)).toBeUndefined();
  });
  it("reads the last use from the server, and drops one that isn't a time or an id", () => {
    const raw = { ...entry("m"), lastUsedAt: "2026-12-15T11:00:00.000Z", lastUsedBy: "a_ada" };
    expect(normalizeVaultEntry(raw)).toMatchObject({ lastUsedAt: "2026-12-15T11:00:00.000Z", lastUsedBy: "a_ada" });
    const bad = normalizeVaultEntry({ ...raw, lastUsedAt: "<b>soon</b>", lastUsedBy: "../x" }) as VaultRow;
    expect(bad.lastUsedAt).toBeUndefined();
    expect(bad.lastUsedBy).toBeUndefined();
  });
});

describe("D122: Passwords in the sidebar", () => {
  it("is a page of its own, marked when open", () => {
    const open = vi.fn();
    const { rerender } = render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onOpenPasswords={open} />);
    fireEvent.click(screen.getByTestId("open-passwords"));
    expect(open).toHaveBeenCalledTimes(1);
    rerender(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onOpenPasswords={open} passwordsOpen />);
    expect(screen.getByTestId("open-passwords")).toHaveAttribute("aria-current", "page");
  });
  it("isn't there without the owner's handler", () => {
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} />);
    expect(screen.queryByTestId("open-passwords")).toBeNull();
  });
});
