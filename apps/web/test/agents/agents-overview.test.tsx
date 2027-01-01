// #393: the Agents overview. Rows (active first, then retired with usage), the inline model switch (same payloads, confirmation
// and errors as the settings), usage for today / 7d / 30d with a sparkline, and the placeholder for Work done; en and zh-CN.
// Author: automapal-orcie-frontend.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentActivityOf, ApiError, usageReportOf, type ProviderModels, type UsageLine, type UsageReport } from "../../src/api";
import { AgentsOverview, overviewRows, Sparkline, type OverviewAgent } from "../../src/AgentsOverview";
import { setLocale } from "../../src/i18n";
import { parseLocation, formatLocation } from "../../src/routes";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const line = (key: string, name: string, priced: number, daily?: UsageLine["daily"]): UsageLine => ({ key, name, turns: 2, estTurns: 0, inputTokens: priced, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, legacyTokens: priced, pricedTokens: priced, ...(daily ? { daily } : {}) });
const report = (range: UsageReport["range"], agents: UsageLine[]): UsageReport => ({ range, people: [], agents, pairs: [], pricesDate: "2026-12-01" });
const PROVIDERS: ProviderModels[] = [
  { id: "claude", name: "Claude", signedIn: false, models: ["sonnet"], defaultModel: "sonnet" },
  { id: "deepseek", name: "DeepSeek", signedIn: true, models: ["deepseek-chat", "deepseek-r"], defaultModel: "deepseek-chat" },
  { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" },
];
const AGENTS: OverviewAgent[] = [
  { id: "a1", name: "Ada", providerId: "deepseek", model: "deepseek-chat" },
  { id: "a2", name: "Bo", providerId: "openai", model: "gpt-5.5", paused: true },
];
const days = ["2026-12-14", "2026-12-15", "2026-12-16"].map((day, i) => ({ day, pricedTokens: i * 1000 }));
const ACTIVITY = [{ agentId: "a1", name: "Ada", retired: false, messages: 12, turns: 4, actions: 9, tasksDone: 3, noReplyTurns: 3, replyTurns: 4, noReplyRate: 0.75, agentOnlyRuns: 2, prsLinked: null }, { agentId: "a2", name: "Bo", retired: false, messages: 1, turns: 1, actions: 0, tasksDone: 0, prsLinked: 2 }];
function setup(onSet = vi.fn(async () => undefined), agents = AGENTS, providers = PROVIDERS) {
  const api = {
    usage: vi.fn(async (r: UsageReport["range"]) => report(r, r === "30d" ? [line("a1", "Ada", 9000), line("a2", "Bo", 100), line("gone", "Old", 50)] : r === "7d" ? [line("a1", "Ada", 3000, days)] : [])),
    modelsByProvider: vi.fn(async () => providers),
    agentActivity: vi.fn(async () => ACTIVITY),
  };
  const onSignedOut = vi.fn();
  render(<AgentsOverview api={api as never} agents={agents} onSet={onSet} onSignedOut={onSignedOut} />);
  return { api, onSet, onSignedOut };
}
// The model list loads after the row shows; until then the select is disabled with no options to pick.
async function picker(id: string) {
  const pick = await screen.findByTestId(id);
  await waitFor(() => expect(pick).not.toBeDisabled());
  return pick as HTMLSelectElement;
}

describe("overviewRows", () => {
  it("active agents first, then retired ones, each by 30-day use", () => {
    const rows = overviewRows(AGENTS, { "30d": report("30d", [line("a1", "Ada", 5), line("a2", "Bo", 50), line("x", "Old", 999), line("y", "Older", 10)]) });
    expect(rows.map((r) => r.key)).toEqual(["a2", "a1", "x", "y"]);
    expect(rows[2]!.agent).toBeUndefined();
  });
});

describe("the page", () => {
  it("shows a row per agent with usage, state, and the Work done placeholder; retired with usage only", async () => {
    setup();
    expect(await screen.findByTestId("overview-row-a1")).toBeInTheDocument();
    expect(screen.getByTestId("overview-state-a1")).toHaveTextContent("Running");
    expect(screen.getByTestId("overview-state-a2")).toHaveTextContent("Paused");
    expect(screen.getByTestId("overview-usage-a1-30d")).toHaveTextContent("9");
    expect(screen.getByTestId("overview-usage-a2-today")).toHaveTextContent("—");
    expect(screen.getByTestId("overview-row-gone")).toBeInTheDocument();
    expect(screen.getByTestId("overview-state-gone")).toHaveTextContent("Laid off");
    expect(screen.getByTestId("overview-work-a1")).toBeInTheDocument();
    expect(within(screen.getByTestId("overview-row-a1")).getAllByTestId("overview-spark")).toHaveLength(1);
    expect(within(screen.getByTestId("overview-row-a2")).queryByTestId("overview-spark")).toBeNull();
  });
  it("#229: a connected agent whose sign-in lapsed shows login expired on its card; a signed-in one and other agents show nothing", async () => {
    setup(undefined, [{ ...AGENTS[0]!, connector: { service: "Acme", status: "login expired" } }, { ...AGENTS[1]!, connector: { service: "Acme", status: "connected" } }]);
    const ada = await screen.findByTestId("overview-row-a1");
    expect(within(ada).getByTestId("connector-status")).toHaveTextContent("login expired");
    expect(within(screen.getByTestId("overview-row-a2")).queryByTestId("connector-status")).toBeNull();
    expect(within(screen.getByTestId("overview-row-gone")).queryByTestId("connector-status")).toBeNull();
  });
  it("Work done: the 7-day counts per agent, a dash for no PR link, zeros for no activity, unavailable when the server has none", async () => {
    const { api } = setup();
    await screen.findByTestId("overview-row-a1");
    expect(api.agentActivity).toHaveBeenCalledWith("7d");
    const a1 = await screen.findByTestId("overview-work-text-a1");
    expect(a1).toHaveTextContent("Last 7 days: Messages 12 · Turns 4 · Actions 9 · Tasks done 3 · PRs linked —");
    // Each label stays with its number on one line (nowrap spans, including multi-word labels).
    expect([...a1.querySelectorAll(".ov-count")].map((x) => x.textContent)).toEqual(["Messages 12", "Turns 4", "Actions 9", "Tasks done 3", "PRs linked —"]);
    expect(screen.getByTestId("overview-work-text-a2")).toHaveTextContent("Messages 1 · Turns 1 · Actions 0 · Tasks done 0 · PRs linked 2");
    expect(screen.getByTestId("overview-work-gone")).toHaveTextContent("Messages 0");
  });
  it("#407: the sense line shows the NO_REPLY rate, agent-only runs; a dash only before any turn", async () => {
    setup();
    expect(await screen.findByTestId("overview-sense-a1")).toHaveTextContent("NO_REPLY 75% (3 of 4 reply turns) · Agent-only runs 2 · since the server started");
    expect(screen.getByTestId("overview-sense-a2")).toHaveTextContent("NO_REPLY — · Agent-only runs 0 · since the server started");
    expect(screen.getByTestId("overview-sense-a2")).not.toHaveTextContent("reply turns");
  });
  it("#407: the sense line reads in Chinese; with 0 reply turns it shows only a dash", async () => {
    act(() => setLocale("zh-CN"));
    setup();
    expect(await screen.findByTestId("overview-sense-a1")).toHaveTextContent("NO_REPLY 75%（4 个回复回合中 3 个）\u2060· 仅智能体之间的连续消息 2"); // #345: a word joiner keeps "·" off the start of a line
    const a2 = screen.getByTestId("overview-sense-a2");
    expect(a2).toHaveTextContent("NO_REPLY — · 仅智能体之间的连续消息 0 · 自服务器启动以来");
    expect(a2).not.toHaveTextContent("回复回合");
  });
  it("Work done says not available yet when the activity request fails", async () => {
    const api = { usage: vi.fn(async (r: UsageReport["range"]) => report(r, [])), modelsByProvider: vi.fn(async () => PROVIDERS), agentActivity: vi.fn(async () => { throw new ApiError(404, "not_found"); }) };
    render(<AgentsOverview api={api as never} agents={AGENTS} onSet={vi.fn()} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("overview-work-a1")).toHaveTextContent("Not available yet");
  });
  it("Q103 [automapal-orcie-fe-3]: Work done shows today, 7 days and 30 days, each range from its own activity request", async () => {
    const row = (messages: number) => [{ ...ACTIVITY[0]!, messages }];
    const api = { usage: vi.fn(async (r: UsageReport["range"]) => report(r, [])), modelsByProvider: vi.fn(async () => PROVIDERS),
      agentActivity: vi.fn(async (r: UsageReport["range"]) => row(r === "today" ? 1 : r === "7d" ? 12 : 40)) };
    render(<AgentsOverview api={api as never} agents={AGENTS} onSet={vi.fn()} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("overview-work-text-a1-today")).toHaveTextContent("Today: Messages 1 · Turns 4");
    expect(screen.getByTestId("overview-work-text-a1")).toHaveTextContent("Last 7 days: Messages 12 · Turns 4");
    expect(screen.getByTestId("overview-work-text-a1-30d")).toHaveTextContent("Last 30 days: Messages 40 · Turns 4");
    // In range order, each with its own nowrap counts; an agent with no row in a range reads zero.
    const work = screen.getByTestId("overview-work-a1");
    expect([...work.querySelectorAll(".ov-work-line")].map((x) => x.getAttribute("data-testid"))).toEqual(["overview-work-text-a1-today", "overview-work-text-a1", "overview-work-text-a1-30d"]);
    expect(screen.getByTestId("overview-work-text-a2-30d")).toHaveTextContent("Messages 0");
  });
  it("agentActivityOf keeps well-formed rows and whole numbers, null for a missing PR count", () => {
    expect(agentActivityOf({ agents: [{ agentId: "a", name: "A", messages: 2.7, turns: -1, prsLinked: 0 }, { name: "x" }, null] })).toEqual([{ agentId: "a", name: "A", retired: false, messages: 2, turns: 0, actions: 0, tasksDone: 0, noReplyTurns: 0, replyTurns: 0, agentOnlyRuns: 0, noReplyRate: null, prsLinked: 0 }]);
    expect(agentActivityOf({ agents: [{ agentId: "b", noReplyTurns: 3, replyTurns: 4, noReplyRate: 0.75, agentOnlyRuns: 2 }, { agentId: "c", noReplyRate: 7 }] }).map((r) => [r.noReplyTurns, r.replyTurns, r.noReplyRate, r.agentOnlyRuns])).toEqual([[3, 4, 0.75, 2], [0, 0, null, 0]]);
    expect(() => agentActivityOf("nope")).toThrow();
    expect(() => agentActivityOf({})).toThrow();
    expect(() => agentActivityOf({ agents: "x" })).toThrow();
  });
  it("a model in the same provider saves {model} after Save", async () => {
    const { onSet } = setup();
    const pick = await picker("overview-model-a1");
    fireEvent.change(pick, { target: { value: "deepseek/deepseek-r" } });
    expect(onSet).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("overview-save-a1"));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("a1", { model: "deepseek-r" }));
  });
  it("another provider says what happens first and saves {providerId, model}; Claude (not signed in) is disabled", async () => {
    const { onSet } = setup();
    const pick = await picker("overview-model-a1");
    expect([...pick.options].find((o) => o.value === "claude/sonnet")!.disabled).toBe(true);
    fireEvent.change(pick, { target: { value: "openai/gpt-5.5" } });
    expect(screen.getByTestId("overview-confirm-a1")).toHaveTextContent("Saving restarts Ada on OpenAI");
    fireEvent.click(screen.getByTestId("overview-save-a1"));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("a1", { providerId: "openai", model: "gpt-5.5" }));
  });
  it("a failed save shows the settings' error text and puts the model back", async () => {
    setup(vi.fn(async () => { throw new ApiError(409, "provider_signed_out"); }));
    const pick = await picker("overview-model-a1");
    fireEvent.change(pick, { target: { value: "deepseek/deepseek-r" } });
    fireEvent.click(screen.getByTestId("overview-save-a1"));
    expect(await screen.findByTestId("overview-error-a1")).toHaveAttribute("role", "alert");
    await waitFor(() => expect(pick.value).toBe("deepseek/deepseek-chat"));
  });
  it("reads in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    setup();
    expect(await screen.findByTestId("overview-state-a2")).toHaveTextContent(/[一-鿿]/);
    expect(screen.getByTestId("overview-state-gone")).toHaveTextContent("已解雇");
    expect(screen.getByTestId("overview-work-a1")).toHaveTextContent(/[一-鿿]/);
    const work = screen.getByTestId("overview-work-text-a1");
    expect([...work.querySelectorAll(".ov-count")].map((x) => x.textContent)).toEqual(["消息 12", "回合 4", "操作 9", "完成任务 3", "关联的 PR —"]);
  });
  // #558: a local provider has one list per endpoint; the switch shows each endpoint's own models, marks tool-probe failures,
  // and saves which endpoint was picked (providerAccountId), like the hire and edit pickers.
  const LOCAL: ProviderModels = {
    id: "local", name: "Local", signedIn: true, models: ["qwen3:8b", "llama/3.1", "gemma3"], defaultModel: "qwen3:8b",
    byAccount: {
      acct_lab: { label: "Lab", models: ["qwen3:8b", "llama/3.1"], toolsOk: { "qwen3:8b": true, "llama/3.1": false } },
      acct_office: { label: "Office", models: ["qwen3:8b", "gemma3"], toolsOk: { "qwen3:8b": true, gemma3: true } },
    },
  };
  const WITH_LOCAL = [...PROVIDERS, LOCAL];
  const optionsOf = (g: HTMLElement) => [...g.querySelectorAll("option")].map((o) => [o.value, o.textContent]);
  it("#558: local models are grouped by endpoint with the tools mark", async () => {
    setup(undefined, AGENTS, WITH_LOCAL);
    const lab = await screen.findByTestId("overview-endpoint-a1-acct_lab");
    expect(lab).toHaveAttribute("label", "Local · Lab");
    expect(optionsOf(lab)).toEqual([["local#acct_lab/qwen3:8b", "qwen3:8b"], ["local#acct_lab/llama/3.1", "llama/3.1 (no tool calls)"]]);
    const office = screen.getByTestId("overview-endpoint-a1-acct_office");
    expect(office).toHaveAttribute("label", "Local · Office");
    expect(optionsOf(office)).toEqual([["local#acct_office/qwen3:8b", "qwen3:8b"], ["local#acct_office/gemma3", "gemma3"]]);
  });
  it("#558: moving to a local endpoint says which one and saves {providerId, model, providerAccountId}", async () => {
    const { onSet } = setup(undefined, AGENTS, WITH_LOCAL);
    const pick = await picker("overview-model-a1");
    fireEvent.change(pick, { target: { value: "local#acct_office/qwen3:8b" } });
    expect(screen.getByTestId("overview-confirm-a1")).toHaveTextContent("Local · Office");
    fireEvent.click(screen.getByTestId("overview-save-a1"));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("a1", { providerId: "local", model: "qwen3:8b", providerAccountId: "acct_office" }));
  });
  it("#558: a local agent shows its own endpoint; another endpoint saves {model, providerAccountId}, the same one {model}", async () => {
    const lo: OverviewAgent[] = [{ id: "a3", name: "Cy", providerId: "local", providerAccountId: "acct_lab", model: "qwen3:8b" }];
    const { onSet } = setup(undefined, lo, WITH_LOCAL);
    const pick = await picker("overview-model-a3");
    expect(pick.value).toBe("local#acct_lab/qwen3:8b");
    fireEvent.change(pick, { target: { value: "local#acct_office/gemma3" } });
    fireEvent.click(screen.getByTestId("overview-save-a3"));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("a3", { model: "gemma3", providerAccountId: "acct_office" }));
    onSet.mockClear();
    fireEvent.change(pick, { target: { value: "local#acct_lab/llama/3.1" } });
    fireEvent.click(screen.getByTestId("overview-save-a3"));
    await waitFor(() => expect(onSet).toHaveBeenCalledWith("a3", { model: "llama/3.1" }));
  });
  it("#558: the endpoint groups read in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    setup(undefined, AGENTS, WITH_LOCAL);
    const lab = await screen.findByTestId("overview-endpoint-a1-acct_lab");
    expect(optionsOf(lab)[1]).toEqual(["local#acct_lab/llama/3.1", "llama/3.1（不支持工具调用）"]);
  });
  it("a usage failure says so", async () => {
    const api = { agentActivity: vi.fn(async () => []), usage: vi.fn(async () => { throw new Error("x"); }), modelsByProvider: vi.fn(async () => PROVIDERS) };
    render(<AgentsOverview api={api as never} agents={AGENTS} onSet={vi.fn()} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("overview-failed")).toBeInTheDocument();
  });
});

describe("pieces", () => {
  it("the sparkline draws a bar a day and nothing without a series", () => {
    const { container, rerender } = render(<Sparkline days={days} label="Ada" />);
    expect(container.querySelectorAll("rect")).toHaveLength(3);
    expect(screen.getByRole("img", { name: "Ada" })).toBeInTheDocument();
    rerender(<Sparkline days={undefined} label="Ada" />);
    expect(container.querySelector("svg")).toBeNull();
  });
  it("usageReportOf keeps a valid daily series and drops bad days", () => {
    const r = usageReportOf({ agents: [{ key: "a", name: "A", daily: [{ day: "2026-12-01", pricedTokens: 5 }, { day: "bad", pricedTokens: 1 }] }, { key: "b", name: "B" }] }, "7d");
    expect(r.agents[0]!.daily).toEqual([{ day: "2026-12-01", pricedTokens: 5 }]);
    expect(r.agents[1]).not.toHaveProperty("daily");
  });
  it("#454 the ov-ran line: the model that ran, flagged when it is not the set one; en and zh-CN", async () => {
    const ran = (k: string, n: string, m: string): UsageLine => ({ ...line(k, n, 5), ranModel: m, ...(k === "a1" ? { ranDiffers: true } : {}) });
    const api = {
      usage: vi.fn(async (r: UsageReport["range"]) => report(r, r === "today" ? [ran("a1", "Ada", "deepseek-r"), ran("a2", "Bo", "gpt-5.5")] : [])),
      modelsByProvider: vi.fn(async () => PROVIDERS), agentActivity: vi.fn(async () => ACTIVITY),
    };
    const { unmount } = render(<AgentsOverview api={api as never} agents={AGENTS} onSet={vi.fn(async () => undefined)} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("overview-ran-a1")).toHaveTextContent("set to deepseek-chat, ran deepseek-r");
    expect(screen.getByTestId("overview-ran-a1-differs")).toHaveTextContent("set to deepseek-chat, ran deepseek-r");
    expect(screen.getByTestId("overview-ran-a2")).toHaveTextContent("Ran GPT-5.5");
    expect(screen.queryByTestId("overview-ran-a2-differs")).toBeNull();
    unmount();
    act(() => setLocale("zh-CN"));
    render(<AgentsOverview api={api as never} agents={AGENTS} onSet={vi.fn(async () => undefined)} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("overview-ran-a1")).toHaveTextContent("设置为 deepseek-chat，实际运行 deepseek-r");
    expect(screen.getByTestId("overview-ran-a1-differs")).toHaveTextContent("设置为 deepseek-chat，实际运行 deepseek-r");
  });
  it("#454 the mismatch flag only covers today's usage (the last 24 h), not an older range", async () => {
    const old = (k: string, n: string): UsageLine => ({ ...line(k, n, 5), ranModel: "deepseek-r", ranDiffers: true });
    const api = {
      usage: vi.fn(async (r: UsageReport["range"]) => report(r, r === "today" ? [] : [old("a1", "Ada")])),
      modelsByProvider: vi.fn(async () => PROVIDERS), agentActivity: vi.fn(async () => ACTIVITY),
    };
    render(<AgentsOverview api={api as never} agents={AGENTS} onSet={vi.fn(async () => undefined)} onSignedOut={vi.fn()} />);
    await screen.findByTestId("overview-row-a1");
    expect(screen.getByTestId("overview-ran-a1")).toHaveTextContent("Ran deepseek-r");
    expect(screen.queryByTestId("overview-ran-a1-differs")).toBeNull();
  });
  it("#454 the server's ranMismatch24h flag drives the overview flag, including a mismatch from the previous day", async () => {
    const today = (): UsageLine => ({ ...line("a1", "Ada", 5), ranModel: "deepseek-chat", ranDiffers: true, ranMismatch24h: false });
    const yesterday = (): UsageLine => ({ ...line("a1", "Ada", 5), ranModel: "deepseek-r", ranMismatch24h: true });
    const api = {
      usage: vi.fn(async (r: UsageReport["range"]) => report(r, r === "today" ? [today()] : [yesterday()])),
      modelsByProvider: vi.fn(async () => PROVIDERS), agentActivity: vi.fn(async () => ACTIVITY),
    };
    const { unmount } = render(<AgentsOverview api={api as never} agents={AGENTS} onSet={vi.fn(async () => undefined)} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("overview-ran-a1-differs")).toHaveTextContent("set to deepseek-chat, ran deepseek-r");
    unmount();
    const noMismatch = {
      usage: vi.fn(async (r: UsageReport["range"]) => report(r, r === "today" ? [{ ...line("a1", "Ada", 5), ranModel: "deepseek-r", ranDiffers: true, ranMismatch24h: false }] : [])),
      modelsByProvider: vi.fn(async () => PROVIDERS), agentActivity: vi.fn(async () => ACTIVITY),
    };
    render(<AgentsOverview api={noMismatch as never} agents={AGENTS} onSet={vi.fn(async () => undefined)} onSignedOut={vi.fn()} />);
    expect(await screen.findByTestId("overview-ran-a1")).toHaveTextContent("Ran deepseek-r");
    expect(screen.queryByTestId("overview-ran-a1-differs")).toBeNull();
  });
  it("/agents is a page of its own", () => {
    expect(parseLocation("/agents")).toEqual({ kind: "agents" });
    expect(formatLocation({ kind: "agents" })).toBe("/agents");
  });
});
