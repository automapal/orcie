// #435 a11y pass [automapal-orcie-fe-4]: GetStarted and AgentsSudoSection. Get started buttons that share a label are described
// by their step's title; a step checked off from live state is said in a status line that is in the page from the start, and
// focus on its button moves to the next step's button (the title once all are done). Settings → Agents says "Turning on sudo…"
// while a save runs, a second press then is ignored, and a failed save's alert describes the switch it is about. In en and zh-CN.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentView } from "@orcie/contract";
import { AgentsSudoSection } from "../../src/AgentsSudoSection";
import type { Api } from "../../src/api";
import { GetStarted, type GetStartedState } from "../../src/GetStarted";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const deferred = () => { let done!: () => void; const p = new Promise<undefined>((r) => { done = () => r(undefined); }); return { p, done }; };
const focusOn = (el: HTMLElement) => { act(() => el.focus()); return el; };
const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id));

const fresh: GetStartedState = { twoFactorEnrolled: true, workers: 0, hasHr: true, roomsWithAgents: 0, roomsWithMessages: 0 };
const agent = (over: Partial<AgentView>): AgentView => ({ id: "a1", name: "coder", kind: "container", sudo: false, ...over } as AgentView);

describe.each(["en", "zh-CN"] as const)("#435 get started and sudo a11y (%s)", (locale) => {
  it("get started: buttons with the same label are told apart by their step's title", () => {
    act(() => setLocale(locale));
    render(<GetStarted state={fresh} actions={{ onHire: vi.fn(), onNewRoom: vi.fn() }} />);
    const hire = screen.getByTestId("gs-hire"), hello = screen.getByTestId("gs-hello");
    expect(hire).toHaveAccessibleName(hello.textContent ?? "");
    expect(describedBy(hire)[0]).toHaveTextContent(t("gs.hire.title"));
    expect(describedBy(hello)[0]).toHaveTextContent(t("gs.hello.title", { name: t("gs.yourAgent") }));
    expect(describedBy(screen.getByTestId("gs-message"))[0]).toHaveTextContent(t("gs.message.title"));
  });

  it("get started: a step checked off is said, and focus on its button moves to the next step's button", () => {
    act(() => setLocale(locale));
    const actions = { onHire: vi.fn(), onNewRoom: vi.fn() };
    const { rerender } = render(<GetStarted state={fresh} actions={actions} />);
    const said = screen.getByTestId("gs-said");
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveTextContent("");
    focusOn(screen.getByTestId("gs-hire"));
    rerender(<GetStarted state={{ ...fresh, workers: 1, firstChat: { agentName: "Ada", stage: "none" } }} actions={actions} />);
    expect(screen.queryByTestId("gs-hire")).toBeNull();
    expect(said).toHaveTextContent(t("gs.doneSaid", { title: t("gs.hire.title"), done: 2, total: 6 }));
    expect(screen.getByTestId("gs-hello")).toHaveFocus();
  });

  it("get started: focus on a step stays tracked while another is checked off, then moves when its own is (#437)", () => {
    act(() => setLocale(locale));
    const actions = { onHire: vi.fn(), onNewRoom: vi.fn(), onOpenRoom: vi.fn() };
    const { rerender } = render(<GetStarted state={fresh} actions={actions} />);
    const hello = focusOn(screen.getByTestId("gs-hello"));
    rerender(<GetStarted state={{ ...fresh, workers: 1, firstChat: { agentName: "Ada", stage: "none" } }} actions={actions} />);
    expect(screen.queryByTestId("gs-hire")).toBeNull();
    expect(screen.getByTestId("gs-hello")).toBe(hello);
    expect(hello).toHaveFocus();
    rerender(<GetStarted state={{ ...fresh, workers: 1, roomsWithAgents: 1, firstChat: { agentName: "Ada", stage: "answered" } }} actions={actions} />);
    expect(screen.queryByTestId("gs-hello")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByTestId("gs-message")).toHaveFocus();
  });

  it("get started: the last step checked off says all set, and focus goes to the title", () => {
    act(() => setLocale(locale));
    const almost: GetStartedState = { twoFactorEnrolled: true, workers: 1, hasHr: true, roomsWithAgents: 1, roomsWithMessages: 0, firstChat: { agentName: "Ada", stage: "answered" } };
    const actions = { onOpenRoom: vi.fn() };
    const { rerender } = render(<GetStarted state={almost} actions={actions} />);
    focusOn(screen.getByTestId("gs-message"));
    rerender(<GetStarted state={{ ...almost, roomsWithMessages: 1 }} actions={actions} />);
    expect(screen.getByTestId("gs-said")).toHaveTextContent(t("gs.allDoneSaid", { title: t("gs.message.title") }));
    expect(screen.getByTestId("gs-title")).toHaveFocus();
  });

  it("sudo: a save is said while it runs, a second press then is ignored, and the status clears after", async () => {
    act(() => setLocale(locale));
    const wait = deferred();
    const setAgentSudo = vi.fn(async (_id: string, on: boolean) => { await wait.p; return agent({ sudo: on }); });
    const api = { agents: vi.fn(async () => [agent({})]), setAgentSudo, vaultList: vi.fn(async () => []) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    const sw = focusOn(await screen.findByTestId("sudo-coder"));
    const said = screen.getByTestId("sudo-said");
    expect(said).toHaveAttribute("role", "status");
    expect(said).toHaveTextContent("");
    fireEvent.click(sw);
    expect(said).toHaveTextContent(t("settings.agents.turningOn", { name: "coder" }));
    expect(sw).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(sw);
    expect(setAgentSudo).toHaveBeenCalledTimes(1);
    await act(async () => { wait.done(); await wait.p; });
    await waitFor(() => expect(said).toHaveTextContent(""));
    expect(screen.getByTestId("sudo-note")).toHaveTextContent(t("settings.agents.on", { name: "coder" }));
    expect(sw).toHaveFocus();
  });

  it("sudo: a failed save's alert describes that switch only, and goes once it is pressed again", async () => {
    act(() => setLocale(locale));
    const setAgentSudo = vi.fn().mockRejectedValueOnce(new Error("nope")).mockImplementation(async (_id: string, on: boolean) => agent({ sudo: on }));
    const api = { agents: vi.fn(async () => [agent({}), agent({ id: "a2", name: "plain" })]), setAgentSudo, vaultList: vi.fn(async () => []) } as unknown as Api;
    render(<AgentsSudoSection api={api} onSignedOut={() => undefined} vault />);
    fireEvent.click(focusOn(await screen.findByTestId("sudo-coder")));
    const err = await screen.findByTestId("sudo-note");
    expect(err).toHaveAttribute("role", "alert");
    expect(describedBy(screen.getByTestId("sudo-coder"))).toContain(err);
    expect(screen.getByTestId("sudo-plain")).not.toHaveAttribute("aria-describedby");
    expect(screen.getByTestId("sudo-said")).toHaveTextContent("");
    fireEvent.click(screen.getByTestId("sudo-coder"));
    await waitFor(() => expect(screen.getByTestId("sudo-note")).toHaveAttribute("role", "status"));
    expect(screen.getByTestId("sudo-coder")).not.toHaveAttribute("aria-describedby");
  });
});
