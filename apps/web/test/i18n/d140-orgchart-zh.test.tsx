// D140 (#189): the org chart page, its Edit dialog and the manager confirmation in 简体中文; English stays word for word, and
// agent, team and people names are never translated. The guard in d140-i18n.test.tsx (CONVERTED) fails on new hard-coded words.
// Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ManagerConfirmView } from "../../src/api";
import { OrgChart, orgErrorText, type OrgChartAgent } from "../../src/OrgChart";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const ag = (id: string, over: Partial<OrgChartAgent> = {}): OrgChartAgent => ({
  id, name: id.toUpperCase(), status: "idle", dmId: `dm-${id}`, role: "worker", profile: { role: "Writer" }, org: {}, ...over,
});
const agents = [ag("hr", { role: "hr", name: "Hiring" }) /* #480 [automapal-orcie-fe-2]: "HR" as a name drops the tag */, ag("ada", { org: { team: "Docs", managerPerson: "p1" } }), ag("bo", { org: { team: "Docs" } })];
const people = [{ id: "p1", name: "Mei" }];
const confirmView: ManagerConfirmView = { agents: [{ id: "bo", name: "BO" }, { id: "ada", name: "ADA" }], gains: [{ personId: "p1", agents: ["bo"] }], moves: [{ id: "bo", from: "p2" }] };
const refuseWithConfirm = () => vi.fn(async () => { throw new ApiError(409, "manager_confirm", undefined, undefined, undefined, { confirm: confirmView }); });

function openEdit(name: string) {
  const node = screen.getAllByTestId("org-node").find((n) => n.textContent?.includes(name))!;
  fireEvent.click(within(node.parentElement!).getByTestId("org-edit"));
}

describe("D140 org chart in zh-CN", () => {
  it("the page, the cards and the Edit dialog are in Chinese; names and teams stay as typed", () => {
    act(() => setLocale("zh-CN"));
    render(<OrgChart agents={agents} people={people} onOpen={() => undefined} onBack={() => undefined} onSave={vi.fn(async () => undefined)} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("组织结构图");
    expect(screen.getByTestId("org-chart")).toHaveAttribute("aria-label", "组织结构图");
    expect(screen.getByTestId("back")).toHaveAttribute("aria-label", "返回对话");
    expect(screen.getByTestId("org-sub")).toHaveTextContent("点卡片上的“编辑”");
    expect(screen.getByTestId("org-you")).toHaveTextContent("你3 个智能体");
    expect(screen.getByTestId("org-person")).toHaveTextContent("Mei成员 · 管理 1 个智能体");
    const bo = screen.getAllByTestId("org-node").find((n) => n.textContent?.includes("BO"))!;
    expect(bo).toHaveTextContent("Writer · 团队 Docs");
    expect(bo).toHaveAttribute("title", "打开与 BO 的私信");
    expect(screen.getByTestId("org-tag")).toHaveTextContent("HR");
    const edit = within(bo.parentElement!).getByTestId("org-edit");
    expect(edit).toHaveTextContent("编辑");
    expect(edit).toHaveAttribute("aria-label", "编辑 BO 的团队和上级");
    openEdit("BO");
    const form = screen.getByTestId("org-form");
    expect(form).toHaveTextContent("它在你的组织中的位置。全部可选。");
    expect(form).toHaveTextContent("汇报给");
    expect(form).toHaveTextContent("它的卡片会移到这个智能体下面。");
    expect(within(form).getByRole("option", { name: "你" })).toBeInTheDocument();
    expect(form.querySelector('optgroup[label="成员"]')).not.toBeNull();
    expect(form.querySelector('optgroup[label="智能体"]')).not.toBeNull();
    expect(screen.getByTestId("org-team")).toHaveAttribute("placeholder", "例如：工程部");
    expect(screen.getByTestId("org-responsibilities")).toHaveAttribute("placeholder", "例如：负责网站及其发布。");
    expect(screen.getByTestId("org-cancel")).toHaveTextContent("取消");
    expect(screen.getByTestId("org-save")).toHaveTextContent("保存");
    expect(screen.getByTestId("org-save")).toHaveAttribute("title", "还没有任何改动");
    fireEvent.change(screen.getByTestId("org-manager"), { target: { value: "person:p1" } });
    expect(form).toHaveTextContent("这个人将管理这个智能体以及它下面的每个智能体。");
  });

  it("the manager confirmation joins names the Chinese way and keeps them untranslated", async () => {
    act(() => setLocale("zh-CN"));
    render(<OrgChart agents={agents} people={[...people, { id: "p2", name: "Lin" }]} onOpen={() => undefined} onSave={refuseWithConfirm()} />);
    openEdit("BO");
    fireEvent.change(screen.getByTestId("org-manager"), { target: { value: "person:p1" } });
    fireEvent.click(screen.getByTestId("org-save"));
    const card = await screen.findByTestId("org-confirm");
    expect(card).toHaveTextContent("Mei 将管理这 2 个智能体。 上级可以给它们发消息");
    expect(screen.getByTestId("org-confirm-moves")).toHaveTextContent("BO 不再由 Lin 管理。");
    expect(screen.getByTestId("org-confirm-yes")).toHaveTextContent("确认并保存");
    expect(screen.getByTestId("org-confirm-no")).toHaveTextContent("取消");
  });

  it("English is unchanged, word for word", async () => {
    render(<OrgChart agents={agents} people={[...people, { id: "p2", name: "Lin" }]} onOpen={() => undefined} onSave={refuseWithConfirm()} />);
    expect(screen.getByTestId("org-sub")).toHaveTextContent("Who reports to whom. Use Edit on a card to set its team, manager and responsibilities. Click an agent to open its direct message.");
    expect(screen.getByTestId("org-you")).toHaveTextContent("You3 agents");
    expect(screen.getByTestId("org-person")).toHaveTextContent("person · manages 1 agent");
    openEdit("BO");
    fireEvent.change(screen.getByTestId("org-manager"), { target: { value: "person:p1" } });
    fireEvent.click(screen.getByTestId("org-save"));
    expect((await screen.findByTestId("org-confirm")).querySelector("p")!.textContent).toBe(
      "Mei will manage these 2 agents. A manager can message them and add them to rooms they're in, and each of these agents knows what you've told it in your direct messages.");
    expect(screen.getByTestId("org-confirm-moves").textContent).toBe("BO stops being managed by Lin.");
    expect(orgErrorText(new ApiError(400))).toBe("The server did not accept that. Team can be up to 60 characters and responsibilities 1,000.");
    expect(orgErrorText(new Error("x"))).toBe("Could not save. Try again.");
  });

  it("every refusal has its own Chinese sentence", () => {
    act(() => setLocale("zh-CN"));
    const texts = [new ApiError(400, "bad_manager"), new ApiError(400, "bad_manager_person"), new ApiError(400), new ApiError(404), new Error("x")].map(orgErrorText);
    expect(new Set(texts).size).toBe(texts.length);
    for (const x of texts) expect(x).toMatch(/[一-鿿]/);
    expect(texts[2]).toBe("服务器没有接受。团队最多 60 个字符，职责最多 1,000 个字符。");
  });
});
