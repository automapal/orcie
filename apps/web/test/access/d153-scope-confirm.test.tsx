// D153 slice 2 [automapal-orcie-fe-2]: a 409 `scope_confirm` (be PR 1305) on an invite, an invite link or an org move shows a
// confirm that names the agents (and who gains them), resends with confirmScope = exactly those ids, and asks again on a second
// 409 with the new list. A scoped owner still finds Usage and Activity (Agents) in the sidebar, without People.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrgChart, type OrgChartAgent } from "../../src/OrgChart";
import { Sidebar } from "../../src/Sidebar";
import { SettingsPage } from "../../src/SettingsPage";
import { Api as ApiClient, ApiError, managerConfirmOf, scopeConfirmOf, type Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const inv = (id: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@example.test`, status: "open", createdAt: when(-86_400_000), expiresAt: when(13 * 86_400_000), ...over });
const agents = [{ id: "a_lead", name: "Lead" }, { id: "a_dev", name: "Dev", org: { manager: "a_lead" } }, { id: "a_solo", name: "Solo" }];
const scopeErr = (body: Record<string, unknown>) => new ApiError(409, "scope_confirm", undefined, undefined, undefined, { scopeConfirm: scopeConfirmOf(body) });

describe("D153 slice 2 api", () => {
  it("reads the 409 body and sends confirmScope with an invite, a link and an agent change", async () => {
    const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
    const sent: { url: string; body: unknown }[] = [];
    const answers: Response[] = [
      json(200, { personId: "owner", displayName: "Owner", role: "owner", firstOwner: true, secondFactorPassed: true, csrfToken: "c_1" }),
      json(409, { error: "scope_confirm", code: "scope_confirm", agents: [{ id: "a_solo", name: "Solo" }, { id: "../x", name: "bad" }] }),
      json(200, inv("dd44dd44dd44dd44")),
      json(200, {}),
      json(200, { id: "a_dev", name: "Dev", status: "idle", org: { manager: "a_solo" } }),
    ];
    const f = (async (u: string | URL | Request, init?: RequestInit) => { sent.push({ url: String(u), body: init?.body ? JSON.parse(String(init.body)) : undefined }); return answers.shift()!; }) as typeof fetch;
    const api = new ApiClient({ fetch: f });
    await api.session();
    const err = await api.createInvite({ email: "m@example.test", role: "owner", rooms: [], ownerScope: { agents: ["a_solo"], orgNodes: [], vault: [] } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).extra?.scopeConfirm).toEqual({ agents: [{ id: "a_solo", name: "Solo" }], gains: [] });
    await api.createInvite({ email: "m@example.test", role: "owner", rooms: [], ownerScope: { agents: ["a_solo"], orgNodes: [], vault: [] }, confirmScope: ["a_solo"] });
    expect(sent[2]!.body).toMatchObject({ confirmScope: ["a_solo"] });
    await api.editInvite("aa11aa11aa11aa11", { role: "owner", rooms: [], confirmScope: ["a_solo"] });
    expect(sent[3]!.body).toMatchObject({ confirmScope: ["a_solo"] });
    await api.updateAgent("a_dev", { org: { manager: "a_solo" }, confirmScope: ["a_dev"] });
    expect(sent[4]!.body).toEqual({ org: { manager: "a_solo" }, confirmScope: ["a_dev"] });
  });
});

// D3667 §4 (Q195) [automapal-orcie-fe-4]: invites and links pick owner or member only, so they send no scope and get no
// scope_confirm; their slice 2 tests went with the scope picker.

describe("D153 slice 2 org move", () => {
  const ag = (id: string, org: Record<string, string> = {}): OrgChartAgent => ({ id, name: id.toUpperCase(), status: "idle", dmId: `dm-${id}`, role: "worker", org: { manager: "", team: "", ...org } });
  it("asks manager_confirm then scope_confirm, names who gains, and keeps both answers", async () => {
    const onSave = vi.fn<(id: string, org: object, confirm?: readonly string[], scope?: readonly string[]) => Promise<void>>()
      .mockRejectedValueOnce(new ApiError(409, "manager_confirm", undefined, undefined, undefined, { confirm: managerConfirmOf({ agents: [{ id: "dev", name: "DEV" }], gains: [{ personId: "p_pat", agents: ["dev"] }] }) }))
      .mockRejectedValueOnce(scopeErr({ agents: [{ id: "dev", name: "DEV" }], gains: [{ personId: "p_kim", agents: ["dev"] }] }))
      .mockResolvedValueOnce(undefined);
    render(<OrgChart agents={[ag("dev"), ag("lead")]} people={[{ id: "p_pat", name: "Pat" }]} ownerNames={new Map([["p_kim", "Kim"]])} onOpen={() => undefined} onSave={onSave} />);
    fireEvent.click(within(screen.getAllByTestId("org-node").find((n) => n.getAttribute("data-id") === "dev")!.closest("li")!).getAllByTestId("org-edit")[0]!);
    fireEvent.change(screen.getByTestId("org-manager"), { target: { value: "person:p_pat" } });
    fireEvent.click(screen.getByTestId("org-save"));
    fireEvent.click(await screen.findByTestId("org-confirm-yes"));
    const card = await screen.findByTestId("scope-confirm");
    expect(within(card).getByTestId("scope-confirm-text")).toHaveTextContent("Kim will become an owner of this agent.");
    expect(within(card).getByTestId("scope-confirm-agents")).toHaveTextContent("DEV");
    fireEvent.click(screen.getByTestId("scope-confirm-yes"));
    await waitFor(() => expect(onSave).toHaveBeenNthCalledWith(3, "dev", { managerPerson: "p_pat" }, ["dev"], ["dev"]));
    await waitFor(() => expect(screen.queryByTestId("org-form")).toBeNull());
  });
});

describe("D153 slice 2 a scoped owner's pages", () => {
  it("the sidebar keeps Settings (Usage) and Agents, without People", () => {
    render(<Sidebar conversations={[]} selectedId={undefined} onSelect={() => undefined} onOpenPage={() => undefined} onOpenAgents={() => undefined} noPeople />);
    expect(screen.getByTestId("open-settings")).toBeTruthy();
    expect(screen.getByTestId("open-agents")).toBeTruthy();
    expect(screen.queryByTestId("open-people")).toBeNull();
  });
  it("Settings shows Usage only and never asks for People", async () => {
    const api = { authMethods: vi.fn(async () => ({ google: false })), people: vi.fn(async () => []), usage: vi.fn(async () => ({ people: [], agents: [] })) } as unknown as Api;
    render(<SettingsPage scoped api={api} onSignedOut={() => undefined} linkPending={false} onSection={() => undefined} />);
    expect(await screen.findByTestId("settings-section-usage")).toBeTruthy();
    expect(screen.queryByTestId("settings-nav-account")).toBeNull();
    expect(api.people).not.toHaveBeenCalled();
    expect(api.authMethods).not.toHaveBeenCalled();
  });
});
