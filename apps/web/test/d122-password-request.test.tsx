// D122 vault_request on the page (Author: automapal-frontend-dev): the Needs-you card shows the site the agent asked for and
// opens Passwords with it. Only a login for exactly that origin matches; nothing is granted until the owner confirms.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Api, normalizeRequests, requestSiteOf } from "../src/api";
import { NeedsPage } from "../src/NeedsPage";
import { PasswordsPage, type VaultAgent, type VaultRow } from "../src/PasswordsPage";

const AT = "2026-12-15T10:00:00.000Z";
const req = (over: Record<string, unknown> = {}) => ({ id: 7, agentId: "ada", conversationId: "c_ada", kind: "password", state: "open", urgency: "normal", title: "Add a password for portal.example.net for Ada", body: "To download the invoices", site: "https://portal.example.net", createdAt: AT, ...over });
const entry = (service: string, over: Partial<VaultRow> = {}): VaultRow =>
  ({ id: `v_${service.replace(/[^A-Za-z0-9]/g, "")}00000000`, service, account: "me@example.com", grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [], ...over }) as VaultRow;
const AGENTS: VaultAgent[] = [{ id: "ada", name: "Ada", external: false }, { id: "bob", name: "Bob", external: false }, { id: "root", name: "Root", external: false, sudo: true }];
const ASK = { requestId: 7, site: "https://portal.example.net", agentId: "ada" };

describe("D122 password requests: reading them", () => {
  it("keeps a bare https origin only", () => {
    expect(requestSiteOf("https://portal.example.net")).toBe("https://portal.example.net");
    expect(requestSiteOf("https://portal.example.net:8443")).toBe("https://portal.example.net:8443");
    for (const bad of ["http://portal.example.net", "https://u:p@portal.example.net", "https://portal.example.net/login", "https://portal.example.net?x=1", "javascript:alert(1)", 5, ""]) expect(requestSiteOf(bad)).toBeUndefined();
    // A lookalike shows as the URL parser spells it.
    expect(requestSiteOf("https://xn--pypal-4ve.com")).toBe("https://xn--pypal-4ve.com");
  });
  it("drops a password request without a valid site, and keeps the site with one", () => {
    expect(normalizeRequests([req()])[0]).toMatchObject({ kind: "password", site: "https://portal.example.net" });
    expect(normalizeRequests([req({ site: "http://portal.example.net" })])).toEqual([]);
    expect(normalizeRequests([req({ site: undefined })])).toEqual([]);
    expect(normalizeRequests([req({ kind: "decision", options: ["a", "b"] })])[0]!.site).toBeUndefined();
  });
});

describe("D122 password requests: the Needs-you card", () => {
  const needs = (onAddPassword = vi.fn(), r = req()) => {
    render(<NeedsPage api={{ promises: async () => [], requests: async () => ({ requests: normalizeRequests([r]), openCount: 1 }) } as unknown as Api}
      agents={[{ id: "ada", name: "Ada" }]} changes={0} onOpenConversation={() => undefined} onAddPassword={onAddPassword} onSignedOut={() => undefined} onCount={() => undefined} />);
    return onAddPassword;
  };
  it("shows the site plainly, offers no answer field, and opens Passwords with the site and the agent", async () => {
    const add = needs();
    const card = await screen.findByTestId("request-card");
    expect(card).toHaveAttribute("data-kind", "password");
    expect(card).toHaveTextContent("asks for a login");
    expect(screen.getByTestId("request-site")).toHaveTextContent("https://portal.example.net");
    expect(card).toHaveTextContent("Check it is the real address");
    expect(screen.queryByTestId("request-text")).toBeNull();
    expect(screen.queryByTestId("request-option")).toBeNull();
    fireEvent.click(screen.getByTestId("request-add-password"));
    expect(add).toHaveBeenCalledWith({ requestId: 7, site: "https://portal.example.net", agentId: "ada" });
  });
  it("an answered one says the login is there, with no button", async () => {
    needs(vi.fn(), req({ state: "answered" }));
    expect(await screen.findByTestId("request-answer")).toHaveTextContent("A login for it is in the agent's passwords");
    expect(screen.queryByTestId("request-add-password")).toBeNull();
  });
});

describe("D122 password requests: Passwords opened from one", () => {
  const vault = (list: VaultRow[]) => ({
    vaultList: vi.fn(async () => list),
    vaultCreate: vi.fn(async (v: { service: string; account: string; url?: string }) => entry(v.service, { account: v.account, ...(v.url ? { url: v.url } : {}) })),
    vaultSetGrants: vi.fn(async (id: string, ids: string[]) => ({ ...(list.find((e) => e.id === id) ?? entry("portal.example.net", { url: ASK.site })), id, grantedTo: ids })),
  }) as unknown as Api & Record<"vaultCreate" | "vaultSetGrants", ReturnType<typeof vi.fn>>;
  const page = (a: Api, agents = AGENTS, onAskDone = vi.fn()) => { render(<PasswordsPage api={a} agents={agents} agentsUse onSignedOut={() => undefined} ask={ASK} onAskDone={onAskDone} />); return onAskDone; };

  it("an exact-origin login opens with the request line; the agent gets it only on confirm", async () => {
    const e = entry("portal", { url: "https://portal.example.net/login", grantedTo: ["bob"] });
    const a = vault([e]);
    const done = page(a);
    expect(await screen.findByTestId("vault-panel-portal")).toBeInTheDocument();
    expect(screen.getByTestId("vault-ask-site")).toHaveTextContent("https://portal.example.net");
    expect(screen.getByTestId("vault-ask")).toHaveTextContent("Ada asked for a login on this site (request #7)");
    // Opening granted nothing: Ada's switch is off and no write went out.
    expect(screen.getByTestId("vault-grant-portal-Ada")).not.toBeChecked();
    expect(a.vaultSetGrants).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("vault-ask-grant"));
    await waitFor(() => expect(a.vaultSetGrants).toHaveBeenCalledWith(e.id, ["bob", "ada"]));
    expect(done).toHaveBeenCalled();
  });
  it("a lookalike or another scheme never matches: Add opens prefilled with the asked site instead", async () => {
    const a = vault([entry("portal-lookalike", { url: "https://portal.example.net.evil.example/login" }), entry("portal-http", { url: "https://portal.example.com/login" })]);
    page(a);
    expect(await screen.findByTestId("vault-form-new")).toBeInTheDocument();
    expect(screen.queryByTestId("vault-panel-portal-lookalike")).toBeNull();
    expect(screen.getByTestId("vault-service")).toHaveValue("portal.example.net");
    expect(screen.getByTestId("vault-new-url")).toHaveValue("https://portal.example.net");
    expect(screen.getByTestId("vault-ask-site")).toHaveTextContent("https://portal.example.net");
    expect(screen.getByTestId("vault-ask-grant-new")).toBeChecked();
  });
  it("saving the new login grants the asking agent only when its box stays ticked", async () => {
    const a = vault([]);
    const done = page(a);
    await screen.findByTestId("vault-form-new");
    fireEvent.change(screen.getByTestId("vault-new-account"), { target: { value: "me@example.com" } });
    fireEvent.change(screen.getByTestId("vault-new-secret"), { target: { value: "long-enough-1" } });
    fireEvent.click(screen.getByTestId("vault-new-save"));
    await waitFor(() => expect(a.vaultSetGrants).toHaveBeenCalledWith("v_portalexamplenet00000000", ["ada"]));
    expect(a.vaultCreate).toHaveBeenCalledWith(expect.objectContaining({ service: "portal.example.net", url: "https://portal.example.net" }));
    expect(await screen.findByTestId("vault-note")).toHaveTextContent("and Ada can use it");
    expect(done).toHaveBeenCalled();
  });
  it("unticked, the login is saved for nobody", async () => {
    const a = vault([]);
    page(a);
    await screen.findByTestId("vault-form-new");
    fireEvent.click(screen.getByTestId("vault-ask-grant-new"));
    fireEvent.change(screen.getByTestId("vault-new-account"), { target: { value: "me@example.com" } });
    fireEvent.change(screen.getByTestId("vault-new-secret"), { target: { value: "long-enough-1" } });
    fireEvent.click(screen.getByTestId("vault-new-save"));
    await waitFor(() => expect(a.vaultCreate).toHaveBeenCalled());
    expect(a.vaultSetGrants).not.toHaveBeenCalled();
  });
  it("an agent with sudo is offered nothing, and the page says why", async () => {
    const a = vault([]);
    render(<PasswordsPage api={a} agents={AGENTS} agentsUse onSignedOut={() => undefined} ask={{ ...ASK, agentId: "root" }} />);
    expect(await screen.findByTestId("vault-ask")).toHaveTextContent("Root can't be given passwords while it has sudo");
    expect(screen.queryByTestId("vault-ask-grant-new")).toBeNull();
  });
});
