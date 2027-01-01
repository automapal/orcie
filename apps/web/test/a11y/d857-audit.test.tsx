// #857 + #858 acceptance audit (Q45) [automapal-orcie-fe-3]: one test per criterion of the two issues, against main as it is, in
// en and zh-CN. A plain `it` is a criterion main meets; an `it.fails` would mark a gap, with the reason on the line above it.
// #857: after answering a request by keyboard, focus lands on the answer line (card still listed) or the next control (card gone),
// never <body>, and the result is said. #858: the sudo switch keeps focus through the save, is aria-disabled (not disabled) while
// busy, ignores a second change meanwhile, and an e2e `toBeFocused()` check covers it at 390.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentView } from "@orcie/contract";
import { AgentsSudoSection } from "../../src/AgentsSudoSection";
import { NeedsPage } from "../../src/NeedsPage";
import { normalizeRequests, type Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";

type Row = Record<string, unknown>;
const inAnHour = new Date(Date.now() + 3600_000).toISOString();
const req = (over: Row = {}): Row => ({ id: 9, agentId: "ada", conversationId: "dm-ada", kind: "approval", state: "open", urgency: "normal",
  title: "Download over the cap", action: "download 7584 MB", createdAt: "2026-12-04T10:00:00Z", ...over });
const page = (api: Row) => render(<NeedsPage api={{ promises: async () => [], ...api } as unknown as Api} agents={[{ id: "ada", name: "Ada" }]}
  changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} />);
/** The issue's mock: `/api/requests` keeps listing the card once answered (with its grant), so it re-renders in place. */
const sticky = (rows: Row[]) => {
  const all = rows.map((r) => req(r));
  const answerRequest = vi.fn(async (id: number, answer: object) => {
    const r = all.find((x) => x.id === id)!; Object.assign(r, { state: "answered", answer, grant: { used: false, expiresAt: inAnHour } }); return undefined;
  });
  const requests = vi.fn(async () => ({ requests: normalizeRequests(all), openCount: all.filter((r) => r.state === "open").length }));
  return { requests, answerRequest };
};
/** The real server: the Open tab lists `state='open'` only, so an answered card leaves it. */
const honest = (rows: Row[]) => {
  const all = rows.map((r) => req(r));
  const answerRequest = vi.fn(async (id: number, answer: object) => { Object.assign(all.find((x) => x.id === id)!, { state: "answered", answer }); return undefined; });
  const requests = vi.fn(async ({ state }: { state: string }) => ({ requests: normalizeRequests(all.filter((r) => r.state === state)), openCount: all.filter((r) => r.state === "open").length }));
  return { requests, answerRequest };
};
const cardOf = (id: number) => screen.getAllByTestId("request-card").find((c) => c.dataset.id === String(id))!;
const approveOn = async (id: number) => {
  await waitFor(() => expect(cardOf(id)).toBeTruthy());
  const approve = within(cardOf(id)).getAllByTestId("request-option").find((b) => b.dataset.option === "0")!;
  approve.focus();
  expect(document.activeElement).toBe(approve);
  fireEvent.click(approve); // Enter on a focused <button> is a click
  return approve;
};

const agent = (over: Partial<AgentView> = {}): AgentView => ({ id: "a1", name: "coder", kind: "container", sudo: false, ...over } as AgentView);
function sudoApi() {
  let settle: (v: AgentView) => void = () => undefined;
  const setAgentSudo = vi.fn((_id: string, on: boolean) => new Promise<AgentView>((r) => { settle = () => r(agent({ sudo: on })); }));
  const api = { agents: vi.fn(async () => [agent()]), setAgentSudo, vaultList: vi.fn(async () => []) } as unknown as Api;
  return { api, setAgentSudo, settle: () => settle(agent()) };
}

afterEach(() => { act(() => setLocale("en")); });

describe.each(["en", "zh-CN"] as const)("#857 audit (%s)", (locale) => {
  it("#857 repro: Approve by keyboard on a card the server still lists; focus goes to its answer line, not <body>", async () => {
    act(() => setLocale(locale));
    const api = sticky([{}]);
    page(api);
    const approve = await approveOn(9);
    await waitFor(() => expect(screen.getByTestId("request-answer")).toHaveFocus());
    expect(approve.isConnected).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
    const line = screen.getByTestId("request-answer");
    expect(line.tabIndex).toBe(-1);
    expect(line.textContent).toContain(t("needs.answer.approved"));
    for (const part of t("needs.grant.unused", { when: "\u0000" }).split("\u0000").map((s) => s.trim()).filter(Boolean)) expect(line.textContent).toContain(part);
  });

  it("#857: when the card leaves the Open tab, focus goes to the next card's first control, or the empty note", async () => {
    act(() => setLocale(locale));
    page(honest([{ id: 9 }, { id: 10 }]));
    await approveOn(9);
    await waitFor(() => expect(screen.getAllByTestId("request-card")).toHaveLength(1));
    await waitFor(() => expect(document.activeElement).toBe(within(cardOf(10)).getAllByTestId("request-option")[0]));
    await approveOn(10);
    await waitFor(() => expect(screen.getByTestId("needs-empty")).toHaveFocus());
  });

  it("#857: the result is said in the always-present status region", async () => {
    act(() => setLocale(locale));
    page(honest([{}]));
    const status = screen.getByTestId("needs-status");
    expect(status.getAttribute("role")).toBe("status");
    await approveOn(9);
    await waitFor(() => expect(status).toHaveTextContent(t("needs.done.answered", { id: 9 })));
  });

  it("#857: the answer sent is `{ option: 0 }`", async () => {
    act(() => setLocale(locale));
    const api = sticky([{}]);
    page(api);
    await approveOn(9);
    await waitFor(() => expect(api.answerRequest).toHaveBeenCalledWith(9, { option: 0 }));
    expect(api.answerRequest).toHaveBeenCalledTimes(1);
  });
});

describe.each(["en", "zh-CN"] as const)("#858 audit (%s)", (locale) => {
  it("#858: Space on the sudo switch keeps focus on it while the save is in flight and after it settles", async () => {
    act(() => setLocale(locale));
    const { api, settle } = sudoApi();
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    const sw = await screen.findByTestId("sudo-coder");
    sw.focus();
    fireEvent.click(sw); // Space on a focused checkbox toggles it with a click
    await waitFor(() => expect(sw.getAttribute("aria-disabled")).toBe("true"));
    expect(document.activeElement).toBe(sw);
    await act(async () => { settle(); });
    await waitFor(() => expect(sw.getAttribute("aria-disabled")).toBe("false"));
    expect(document.activeElement).toBe(sw);
  });

  it("#858: while busy the switch is aria-disabled, never `disabled`, and a second change makes no second save", async () => {
    act(() => setLocale(locale));
    const { api, setAgentSudo, settle } = sudoApi();
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    const sw = await screen.findByTestId("sudo-coder");
    sw.focus();
    fireEvent.click(sw);
    await waitFor(() => expect(sw.getAttribute("aria-disabled")).toBe("true"));
    expect(sw.hasAttribute("disabled")).toBe(false);
    fireEvent.click(sw);
    expect(setAgentSudo).toHaveBeenCalledTimes(1);
    await act(async () => { settle(); });
    await waitFor(() => expect(sw.getAttribute("aria-disabled")).toBe("false"));
    expect(sw.hasAttribute("disabled")).toBe(false);
  });
});

describe("#858 audit: e2e", () => {
  it("#858: an e2e check presses Space on the switch and expects toBeFocused(), at 390 (en)", () => {
    const src = readFileSync(resolve(__dirname, "../../../../packages/e2e/tests/agents-sudo-ui.spec.ts"), "utf8");
    expect(src).toMatch(/\[390,\s*\d+\]/);
    expect(src).toContain('keyboard.press("Space")');
    expect(src).toContain("toBeFocused()");
    expect(src).toContain('not.toHaveAttribute("aria-disabled", "true")');
  });
});
