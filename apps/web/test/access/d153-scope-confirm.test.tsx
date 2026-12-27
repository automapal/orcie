// D153 slice 2 [automapal-orcie-fe-2]: a 409 `scope_confirm` (be PR 1305) on an invite, an invite link or an org move shows a
// confirm that names the agents (and who gains them), resends with confirmScope = exactly those ids, and asks again on a second
// 409 with the new list. A scoped owner still finds Usage and Activity (Agents) in the sidebar, without People.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Invites } from "../../src/Invites";
import { InviteLinks } from "../../src/InviteLinks";
import { OrgChart, type OrgChartAgent } from "../../src/OrgChart";
import { Sidebar } from "../../src/Sidebar";
import { SettingsPage } from "../../src/SettingsPage";
import { Api as ApiClient, ApiError, managerConfirmOf, scopeConfirmOf, type Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const inv = (id: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@example.test`, status: "open", createdAt: when(-86_400_000), expiresAt: when(13 * 86_400_000), ...over });
const rooms = [{ id: "room1", title: "Team" }];
const agents = [{ id: "a_lead", name: "Lead" }, { id: "a_dev", name: "Dev", org: { manager: "a_lead" } }, { id: "a_solo", name: "Solo" }];
const box = (testid: string, id: string) => screen.getAllByTestId(testid).find((b) => b.getAttribute("data-id") === id)!;
const scopeErr = (body: Record<string, unknown>) => new ApiError(409, "scope_confirm", undefined, undefined, undefined, { scopeConfirm: scopeConfirmOf(body) });
const mountInvites = (api: Record<string, unknown>) => render(<Invites api={{ firstOwner: true, ...api } as unknown as Api} rooms={rooms} agents={agents} onSignedOut={() => undefined} />);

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

describe("D153 slice 2 invites", () => {
  const pickSolo = async () => {
    fireEvent.click(await screen.findByTestId("invite-new"));
    fireEvent.change(screen.getByTestId("invite-email"), { target: { value: "max@example.test" } });
    fireEvent.click(screen.getByTestId("access-role-owner"));
    fireEvent.click(screen.getByTestId("access-owner-kind-agents"));
    fireEvent.click(box("access-scope-agent", "a_solo"));
    fireEvent.click(screen.getByTestId("invite-create"));
  };
  it("names the agents, resends the exact ids, and asks again with a changed list", async () => {
    const createInvite = vi.fn()
      .mockRejectedValueOnce(scopeErr({ agents: [{ id: "a_solo", name: "Solo" }] }))
      .mockRejectedValueOnce(scopeErr({ agents: [{ id: "a_solo", name: "Solo" }, { id: "a_dev", name: "Dev" }] }))
      .mockResolvedValueOnce(inv("dd44dd44dd44dd44"));
    mountInvites({ invites: vi.fn(async () => []), createInvite });
    await pickSolo();
    const card = await screen.findByTestId("scope-confirm");
    expect(within(card).getByTestId("scope-confirm-text")).toHaveTextContent("Whoever accepts will be an owner of this agent.");
    expect(within(card).getByTestId("scope-confirm-agents")).toHaveTextContent("Solo");
    expect(createInvite).toHaveBeenCalledTimes(1);
    expect(createInvite.mock.calls[0]![0]).not.toHaveProperty("confirmScope");
    fireEvent.click(screen.getByTestId("scope-confirm-yes"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledTimes(2));
    expect(createInvite.mock.calls[1]![0]).toMatchObject({ email: "max@example.test", confirmScope: ["a_solo"] });
    await waitFor(() => expect(screen.getByTestId("scope-confirm-agents")).toHaveTextContent("SoloDev"));
    expect(screen.getByTestId("scope-confirm-text")).toHaveTextContent("these 2 agents");
    fireEvent.click(screen.getByTestId("scope-confirm-yes"));
    await waitFor(() => expect(createInvite).toHaveBeenCalledTimes(3));
    expect(createInvite.mock.calls[2]![0]).toMatchObject({ confirmScope: ["a_solo", "a_dev"] });
    await waitFor(() => expect(screen.queryByTestId("scope-confirm")).toBeNull());
  });
  it("Cancel sends nothing more", async () => {
    const createInvite = vi.fn().mockRejectedValueOnce(scopeErr({ agents: [{ id: "a_solo", name: "Solo" }] }));
    mountInvites({ invites: vi.fn(async () => []), createInvite });
    await pickSolo();
    fireEvent.click(await screen.findByTestId("scope-confirm-no"));
    expect(screen.queryByTestId("scope-confirm")).toBeNull();
    expect(createInvite).toHaveBeenCalledTimes(1);
  });
  it("an edit asks and resends with the ids", async () => {
    const editInvite = vi.fn()
      .mockRejectedValueOnce(scopeErr({ agents: [{ id: "a_dev", name: "Dev" }] }))
      .mockResolvedValueOnce(undefined);
    mountInvites({ invites: vi.fn(async () => [inv("cc33cc33cc33cc33", { grants: { choice: "member", rooms: [] } })]), editInvite });
    fireEvent.click(within((await screen.findAllByTestId("invite-row"))[0]!).getByTestId("invite-edit"));
    fireEvent.click(screen.getByTestId("access-role-owner"));
    fireEvent.click(screen.getByTestId("access-owner-kind-agents"));
    fireEvent.click(box("access-scope-agent", "a_dev"));
    fireEvent.click(screen.getByTestId("invite-edit-save"));
    expect(await screen.findByTestId("scope-confirm-agents")).toHaveTextContent("Dev");
    fireEvent.click(screen.getByTestId("scope-confirm-yes"));
    await waitFor(() => expect(editInvite).toHaveBeenLastCalledWith("cc33cc33cc33cc33", { role: "owner", rooms: [], ownerScope: { agents: ["a_dev"], orgNodes: [], vault: [] }, confirmScope: ["a_dev"] }));
  });
  it("in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    mountInvites({ invites: vi.fn(async () => []), createInvite: vi.fn().mockRejectedValueOnce(scopeErr({ agents: [{ id: "a_solo", name: "Solo" }, { id: "a_dev", name: "Dev" }] })) });
    await pickSolo();
    expect(await screen.findByTestId("scope-confirm-text")).toHaveTextContent("接受邀请的人将成为这 2 个智能体的所有者。");
    expect(screen.getByTestId("scope-confirm-yes")).toHaveTextContent("确认并保存");
  });
});

describe("D153 slice 2 invite links", () => {
  it("a link asks, resends with the ids, and asks again on a second 409", async () => {
    const created = { id: "l9", uses: 1, used: 0, expiresAt: when(6 * 86_400_000), letInWithoutAsking: false, role: "owner", rooms: [], url: "http://localhost/join/abc" };
    const createInviteLink = vi.fn()
      .mockRejectedValueOnce(scopeErr({ agents: [{ id: "a_solo", name: "Solo" }] }))
      .mockRejectedValueOnce(scopeErr({ agents: [{ id: "a_lead", name: "Lead" }] }))
      .mockResolvedValueOnce(created);
    render(<InviteLinks api={{ firstOwner: true, inviteLinks: vi.fn(async () => []), createInviteLink, revokeInviteLink: vi.fn() } as unknown as Api} rooms={rooms} agents={agents} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("link-new"));
    fireEvent.click(screen.getByTestId("access-role-owner"));
    fireEvent.click(screen.getByTestId("access-owner-kind-agents"));
    fireEvent.click(box("access-scope-agent", "a_solo"));
    fireEvent.click(screen.getByTestId("link-create"));
    expect(await screen.findByTestId("scope-confirm-agents")).toHaveTextContent("Solo");
    fireEvent.click(screen.getByTestId("scope-confirm-yes"));
    await waitFor(() => expect(screen.getByTestId("scope-confirm-agents")).toHaveTextContent("Lead"));
    expect(createInviteLink.mock.calls[1]![0]).toMatchObject({ confirmScope: ["a_solo"] });
    fireEvent.click(screen.getByTestId("scope-confirm-yes"));
    await waitFor(() => expect(createInviteLink).toHaveBeenCalledTimes(3));
    expect(createInviteLink.mock.calls[2]![0]).toMatchObject({ confirmScope: ["a_lead"] });
    await waitFor(() => expect(screen.queryByTestId("scope-confirm")).toBeNull());
  });
});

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
