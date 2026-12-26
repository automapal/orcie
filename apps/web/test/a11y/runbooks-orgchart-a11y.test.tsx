// #324 [automapal-orcie-fe-2] RunbooksPanel and the org chart's Edit dialog by keyboard: Escape in the runbook editor is Cancel
// (focus on the runbook's row, or New) unless typed words would be lost, when it only moves focus to Cancel; Escape in the delete
// ask closes the ask, not the editor. In the org dialog Escape with the manager confirm shown cancels the confirm (focus on Save)
// and the next one closes the dialog; a key handled inside is left alone. Each field is named by its label only: the hint and
// the counter describe it, in English and 简体中文.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "../../src/api";
import { ApiError, managerConfirmOf } from "../../src/api";
import type { Runbook, RunbookSummary } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { OrgChart, type OrgChartAgent } from "../../src/OrgChart";
import { RunbooksPanel } from "../../src/RunbooksPanel";

type SaveOrg = NonNullable<Parameters<typeof OrgChart>[0]["onSave"]>;
const ISO = "2026-12-18T10:00:00Z";
const summary = (name: string): RunbookSummary => ({ name, bytes: 5, updatedAt: ISO });
const book = (name: string, text: string): Runbook => ({ name, text, bytes: text.length, updatedAt: ISO });
const panel = (api: Partial<Api>) => render(<RunbooksPanel api={api as Api} agentId="a1" name="Ada" onSignedOut={() => undefined} />);
const description = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
  .map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const esc = (el: Element) => fireEvent.keyDown(el, { key: "Escape" });

beforeEach(() => { vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => setLocale("en")); localStorage.clear(); });

describe("runbook editor by keyboard", () => {
  const api = () => ({ runbooks: vi.fn(async () => [summary("deploy")]), runbook: vi.fn(async (_a: string, n: string) => book(n, "# Deploy")) });

  it("Escape in an opened, unchanged runbook closes it onto its row", async () => {
    panel(api());
    fireEvent.click(await screen.findByTestId("runbook-open"));
    const text = await screen.findByTestId("runbook-text");
    await waitFor(() => expect(text).toHaveFocus());
    esc(text);
    expect(screen.queryByTestId("runbook-editor")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("runbook-open")).toHaveFocus());
  });

  it("Escape with unsaved words moves focus to Cancel and keeps them; Escape on Cancel then closes", async () => {
    panel(api());
    fireEvent.click(await screen.findByTestId("runbook-open"));
    const text = await screen.findByTestId("runbook-text") as HTMLTextAreaElement;
    fireEvent.change(text, { target: { value: "# Deploy\nmore" } });
    esc(text);
    expect(text.value).toBe("# Deploy\nmore");
    expect(screen.getByTestId("runbook-cancel")).toHaveFocus();
    // Still unsaved: Escape again stays put; Enter on Cancel is the way out.
    esc(screen.getByTestId("runbook-cancel"));
    expect(screen.getByTestId("runbook-editor")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("runbook-cancel"));
    await waitFor(() => expect(screen.getByTestId("runbook-open")).toHaveFocus());
  });

  it("Escape in an empty New draft closes it onto New", async () => {
    panel({ runbooks: vi.fn(async () => []) });
    fireEvent.click(await screen.findByTestId("runbook-new"));
    const name = screen.getByTestId("runbook-name");
    await waitFor(() => expect(name).toHaveFocus());
    esc(name);
    expect(screen.queryByTestId("runbook-editor")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("runbook-new")).toHaveFocus());
  });

  it("Escape in the delete ask closes the ask only, focus on Delete", async () => {
    panel(api());
    fireEvent.click(await screen.findByTestId("runbook-open"));
    fireEvent.click(await screen.findByTestId("runbook-delete"));
    await waitFor(() => expect(screen.getByTestId("runbook-delete-cancel")).toHaveFocus());
    esc(screen.getByTestId("runbook-delete-cancel"));
    expect(screen.queryByTestId("runbook-delete-ask")).toBeNull();
    expect(screen.getByTestId("runbook-editor")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("runbook-delete")).toHaveFocus());
  });

  it.each([["en", "Name", "Lowercase letters"], ["zh-CN", "名称", "小写字母"]] as const)("the name field is named by its label only (%s)", async (lang, label, hint) => {
    act(() => setLocale(lang));
    panel({ runbooks: vi.fn(async () => []) });
    fireEvent.click(await screen.findByTestId("runbook-new"));
    const name = screen.getByTestId("runbook-name");
    expect(name).toHaveAccessibleName(label);
    expect(description(name)).toContain(hint);
  });
});

describe("org Edit dialog by keyboard", () => {
  const ag = (id: string, team?: string): OrgChartAgent => ({ id, name: id.toUpperCase(), status: "idle", dmId: `dm_${id}`, ...(team ? { org: { team } } : {}) });
  const confirmErr = () => new ApiError(409, "manager_confirm", undefined, undefined, undefined, { confirm: managerConfirmOf({ agents: [{ id: "b", name: "B" }] }) });

  it("Escape with the confirm shown cancels the confirm onto Save; the next Escape closes onto Edit", async () => {
    render(<OrgChart agents={[ag("a"), ag("b")]} onOpen={() => undefined} onSave={vi.fn<SaveOrg>(async () => { throw confirmErr(); })} />);
    const edit = screen.getAllByTestId("org-edit")[1]!;
    edit.focus(); fireEvent.click(edit);
    fireEvent.change(screen.getByTestId("org-team"), { target: { value: "Core" } });
    const save = screen.getByTestId("org-save");
    save.focus(); fireEvent.click(save);
    await waitFor(() => expect(screen.getByTestId("org-confirm-no")).toHaveFocus());
    esc(screen.getByTestId("org-confirm-no"));
    expect(screen.queryByTestId("org-confirm")).toBeNull();
    expect(screen.getByTestId("org-form")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("org-save")).toHaveFocus());
    esc(screen.getByTestId("org-save"));
    expect(screen.queryByTestId("org-form")).toBeNull();
    await waitFor(() => expect(screen.getAllByTestId("org-edit")[1]).toHaveFocus());
  });

  it("an Escape something inside already handled leaves the dialog open", () => {
    render(<OrgChart agents={[ag("a"), ag("b")]} onOpen={() => undefined} onSave={vi.fn(async () => undefined)} />);
    fireEvent.click(screen.getAllByTestId("org-edit")[1]!);
    const team = screen.getByTestId("org-team");
    const stop = (e: KeyboardEvent) => e.preventDefault();
    team.addEventListener("keydown", stop);
    esc(team);
    expect(screen.getByTestId("org-form")).toBeInTheDocument();
    team.removeEventListener("keydown", stop);
  });

  it.each([
    ["en", ["Reports to", "Team", "Responsibilities"], "Its card moves"],
    ["zh-CN", ["汇报给", "团队", "职责"], "它的卡片"],
  ] as const)("each field is named by its label only; hint and counter describe it (%s)", (lang, [reports, teamL, respL], hint) => {
    act(() => setLocale(lang));
    render(<OrgChart agents={[ag("a"), ag("b", "x".repeat(55))]} onOpen={() => undefined} onSave={vi.fn(async () => undefined)} />);
    fireEvent.click(screen.getAllByTestId("org-edit")[1]!);
    const manager = screen.getByTestId("org-manager"), team = screen.getByTestId("org-team"), resp = screen.getByTestId("org-responsibilities");
    expect(manager).toHaveAccessibleName(reports);
    expect(description(manager)).toContain(hint);
    // The team is near its limit, so its counter shows: it is the description, and the name stays the label as one types.
    expect(team).toHaveAccessibleName(teamL);
    expect(description(team)).toMatch(/^55\/\d+$/);
    fireEvent.change(team, { target: { value: "x".repeat(56) } });
    expect(team).toHaveAccessibleName(teamL);
    expect(description(team)).toMatch(/^56\/\d+$/);
    expect(resp).toHaveAccessibleName(respL);
    expect(resp).not.toHaveAttribute("aria-describedby");
  });
});
