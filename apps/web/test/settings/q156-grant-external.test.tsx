// Q156 [automapal-orcie-fe]: after #2048 the server lets an external agent hold a login entry (read only in relaxed mode) and
// still refuses a connected agent any entry and an external agent a code-host token (grant_not_container). The picker follows.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { PasswordsPage, vaultAgentOf, type VaultAgent, type VaultRow } from "../../src/PasswordsPage";

const AT = "2026-12-05T10:00:00.000Z";
const entry = (service: string, over: Partial<VaultRow> = {}): VaultRow =>
  ({ id: `v_${service.replace(/[^A-Za-z0-9]/g, "")}00000000`, service, account: `${service}@example.com`, url: `https://${service}.example/`, grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [], ...over }) as VaultRow;
const AGENTS: VaultAgent[] = [
  vaultAgentOf({ id: "a_ada", name: "Ada", kind: "container" }),
  vaultAgentOf({ id: "a_ext", name: "Eve", kind: "external" }),
  vaultAgentOf({ id: "a_con", name: "Con", kind: "connected" }),
];
const api = (list: VaultRow[]) => ({
  vaultList: vi.fn(async () => list),
  vaultSetGrants: vi.fn(async (id: string, ids: string[]) => ({ ...list.find((e) => e.id === id)!, grantedTo: ids })),
}) as unknown as Api & { vaultSetGrants: ReturnType<typeof vi.fn> };

describe("Q156: who the password picker offers", () => {
  it("vaultAgentOf marks external and connected agents from the agent kind", () => {
    expect(vaultAgentOf({ id: "x", name: "X", kind: "external" })).toMatchObject({ external: true });
    expect(vaultAgentOf({ id: "x", name: "X", kind: "external" }).connected).toBeUndefined();
    expect(vaultAgentOf({ id: "y", name: "Y", kind: "connected" })).toMatchObject({ external: false, connected: true });
    expect(vaultAgentOf({ id: "z", name: "Z", kind: "container", role: "hr" })).toMatchObject({ external: false, hr: true });
  });
  it("a login offers an external agent (marked relaxed mode only) and saves it; a connected agent is not offered", async () => {
    const a = api([entry("mail")]);
    render(<PasswordsPage api={a} agents={AGENTS} agentsUse onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("vault-open-mail"));
    const grants = await screen.findByTestId("vault-grants-mail");
    expect(within(grants).getByTestId("vault-grant-mail-Ada")).toBeInTheDocument();
    expect(within(grants).queryByTestId("vault-external-mail-Ada")).toBeNull();
    expect(within(grants).getByTestId("vault-external-mail-Eve")).toHaveTextContent("relaxed mode only");
    expect(within(grants).queryByTestId("vault-grant-mail-Con")).toBeNull();
    expect(within(grants).getByTestId("vault-connected-mail")).toHaveTextContent("Connected agents can't be given passwords.");
    fireEvent.click(within(grants).getByTestId("vault-grant-mail-Eve"));
    await waitFor(() => expect(a.vaultSetGrants).toHaveBeenCalledWith("v_mail00000000", ["a_ext"]));
  });
  it("no connected agent: no connected note", async () => {
    render(<PasswordsPage api={api([entry("mail")])} agents={AGENTS.slice(0, 2)} agentsUse onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("vault-open-mail"));
    await screen.findByTestId("vault-grants-mail");
    expect(screen.queryByTestId("vault-connected-mail")).toBeNull();
  });
  it("a code-host token still offers neither external nor connected agents (D66)", async () => {
    render(<PasswordsPage api={api([entry("gh", { kind: "code_host", host: "github.com", url: undefined })])} agents={AGENTS} agentsUse onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("vault-open-gh"));
    fireEvent.click(await screen.findByTestId("vault-share-gh"));
    const form = await screen.findByTestId("vault-share-form-gh");
    expect(within(form).getByTestId("vault-grant-gh-Ada")).toBeInTheDocument();
    expect(within(form).queryByTestId("vault-grant-gh-Eve")).toBeNull();
    expect(within(form).queryByTestId("vault-grant-gh-Con")).toBeNull();
  });
});
