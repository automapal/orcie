// #269 [automapal-orcie-fe-3]: the #822 focus loss on the other load/Retry screens. A button that hides itself (or whose
// row or block goes) used to drop focus to the page; each case here checks where focus goes instead.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, normalizeTasks, type Api, type CloudClaim, type CloudStatus, type ProviderSetupStatus } from "../../src/api";
import { TasksPage } from "../../src/TasksPage";
import { ProvidersSection } from "../../src/Providers";
import { MessagePane } from "../../src/MessagePane";
import { ThreadPanel } from "../../src/ThreadPanel";
import { CloudSection } from "../../src/CloudSection";
import { NAME_DOMAIN, type MessageView } from "../../src/contract";
import type { Pending } from "../../src/outbox";
import { setLocale } from "../../src/i18n";

afterEach(() => { cleanup(); act(() => setLocale("en")); vi.restoreAllMocks(); localStorage.clear(); });
const focused = () => document.activeElement;
/** A browser focuses a button when it is clicked; jsdom does not (and the Tasks title now has focus when the page opens). */
const press = (b: HTMLElement) => { b.focus(); fireEvent.click(b); };

describe("#269 Tasks: Approve, Cancel and Retry keep focus", () => {
  const task = (id: string, over: Record<string, unknown> = {}) => ({
    id, agentId: "echo", source: "agent", state: "queued", attempts: 0, dueAt: "2026-12-04T12:00:00Z", title: `title ${id}`, text: "",
    held: false, cancelled: false, createdAt: "2026-12-04T10:00:00Z", updatedAt: "2026-12-04T10:00:00Z", ...over,
  });
  const page = (lists: unknown[][], action: () => Promise<undefined> = async () => undefined) => {
    let i = 0;
    const api = { tasks: vi.fn(async () => normalizeTasks(lists[Math.min(i++, lists.length - 1)])), taskAction: vi.fn(action), addTask: vi.fn() } as unknown as Api;
    render(<TasksPage api={api} agents={[{ id: "echo", name: "Echo" }]} onSignedOut={() => undefined} />);
    return api;
  };
  it("Retry on a task that is still blocked comes back to Retry", async () => {
    page([[task("t1", { state: "blocked" })], [task("t1", { state: "blocked", attempts: 1 })]]);
    press(await screen.findByTestId("task-retry"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("task-retry")));
  });
  it("Retry on a failed task that is queued again goes to its Cancel", async () => {
    page([[task("t1", { state: "failed" })], [task("t1")]]);
    press(await screen.findByTestId("task-retry"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("task-cancel")));
    expect(screen.queryByTestId("task-retry")).toBeNull();
  });
  it("Cancel on a task that leaves the list goes to the page heading", async () => {
    page([[task("t1")], []]);
    press(await screen.findByTestId("task-cancel"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("tasks-heading")));
  });
  it("a refused action comes back to the pressed button", async () => {
    page([[task("t1", { state: "blocked" })]], async () => { throw new ApiError(400, "refused"); });
    press(await screen.findByTestId("task-cancel"));
    expect(await screen.findByTestId("tasks-error")).toBeInTheDocument();
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("task-cancel")));
  });
});

describe("#269 Providers: Add and Retry keep focus on the setup block", () => {
  const STEPS = ["pull", "build", "bootstrap", "verify"] as const;
  const IDLE: ProviderSetupStatus = { state: "idle", steps: [...STEPS], step: 0, percent: 0 };
  const mk = (over: Record<string, unknown>) => ({
    providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false, notSetUp: true }]),
    providerSetupStatus: vi.fn(async () => IDLE),
    startProviderSetup: vi.fn(async () => ({ state: "building", steps: [...STEPS], step: 0, percent: 5 })),
    ...over,
  }) as unknown as Api;
  it("Add that starts a build goes to the setup heading", async () => {
    render(<ProvidersSection api={mk({})} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("provider-setup-head-openai")));
  });
  it("Add that fails to start goes to Retry", async () => {
    render(<ProvidersSection api={mk({ startProviderSetup: vi.fn(async () => { throw new ApiError(500, "internal"); }) })} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("provider-setup-retry-openai")));
  });
  it("Add that is ready at once goes to the ready note once the list shows the provider set up", async () => {
    let set = false;
    const api = mk({
      providers: vi.fn(async () => [{ id: "openai", label: "openai", signedIn: false, notSetUp: !set }]),
      startProviderSetup: vi.fn(async () => { set = true; return { state: "ready", steps: [...STEPS], step: 3, percent: 100 }; }),
    });
    render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("providers-note")));
    expect(screen.queryByTestId("provider-setup-openai")).toBeNull();
  });
  it("#190 QA-2: a build that fails after Add moves focus from the heading to Retry", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let polls = 0;
      const api = mk({ providerSetupStatus: vi.fn(async () => (polls++ === 0 ? IDLE : { state: "failed", steps: [...STEPS], step: 2, percent: 70 })) });
      render(<ProvidersSection api={api} onSignedOut={() => undefined} />);
      fireEvent.click(await screen.findByTestId("provider-add-openai"));
      await waitFor(() => expect(focused()).toBe(screen.getByTestId("provider-setup-head-openai")));
      await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
      await waitFor(() => expect(focused()).toBe(screen.getByTestId("provider-setup-retry-openai")));
    } finally { vi.useRealTimers(); }
  });
  it("arriving on a build already running never moves focus", async () => {
    render(<ProvidersSection api={mk({ providerSetupStatus: vi.fn(async () => ({ state: "building", steps: [...STEPS], step: 1, percent: 40 })) })} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("provider-setup-head-openai")).toBeInTheDocument();
    expect(focused()).toBe(document.body);
  });
  // #269 [automapal-orcie-fe-3]: the failure line sat beside the Retry button and also said "Try again" / "请重试", so a
  // screen reader heard the action twice in one alert. The line now says what failed; the button carries the action.
  it.each([
    ["en", new ApiError(500, "internal"), /try again/i],
    ["en", new ApiError(404, "provider_unknown"), /try again/i],
    ["zh-CN", new ApiError(500, "internal"), /重试/],
    ["zh-CN", new ApiError(404, "provider_unknown"), /重试/],
  ] as const)("in %s, a failure alert (%s) names the retry action only on its button", async (locale, err, again) => {
    act(() => setLocale(locale));
    render(<ProvidersSection api={mk({ startProviderSetup: vi.fn(async () => { throw err; }) })} onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("provider-add-openai"));
    const alert = await screen.findByTestId("provider-setup-error-openai");
    const words = [...alert.querySelectorAll("p")].map((p) => p.textContent ?? "").join(" ");
    expect(words.length).toBeGreaterThan(0);
    expect(words).not.toMatch(again);
  });
  it.each(["build_failed", "verify_failed", "interrupted", "something_new"])("a failed build (%s) names the retry action only on its button, in en and zh-CN", async (code) => {
    for (const [locale, again] of [["en", /try again/i], ["zh-CN", /重试/]] as const) {
      act(() => setLocale(locale));
      const { unmount } = render(<ProvidersSection api={mk({ providerSetupStatus: vi.fn(async () => ({ state: "failed", steps: [...STEPS], step: 1, percent: 30, errorCode: code })) })} onSignedOut={() => undefined} />);
      const alert = await screen.findByTestId("provider-setup-error-openai");
      const line = alert.querySelector("p.error")?.textContent ?? "";
      expect(line.length).toBeGreaterThan(0);
      expect(line).not.toMatch(again);
      unmount();
    }
  });
});

const msg =(seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "p1", senderName: "Ann", senderRole: "member", text: `text ${seq}`,
  createdAt: "2026-12-03T10:00:00Z", attachments: [], lastReplyAt: null, ...extra,
} as MessageView);
const pend = (state: Pending["state"]): Pending => ({ clientId: "c1", clientMessageId: "m1", conversationId: "r", text: "hi", state, ...(state === "failed" ? { error: "network" } : {}) } as Pending);

describe("#269 an unsent post's Retry and Delete keep focus", () => {
  // Room chat a11y [automapal-orcie-fe]: a click focuses the button first, as a browser does; the open thread's heading
  // holds focus otherwise, and focus that was never lost is left where it is.
  const press = (id: string) => { const b = screen.getByTestId(id); b.focus(); fireEvent.click(b); };
  for (const where of ["pane", "thread"] as const) {
    const composer = where === "pane" ? "composer-input" : "thread-composer-input";
    const view = (pending: Pending[], onRetry = vi.fn(), onDiscard = vi.fn()) => where === "pane"
      ? <><MessagePane conversationId="r" messages={[msg(1)]} isOwner pending={pending} composerTestId={composer} onRetry={onRetry} onDiscard={onDiscard} /><input data-testid={composer} /></>
      : <ThreadPanel parent={msg(1)} replies={[]} isOwner onReply={vi.fn()} onClose={vi.fn()} pending={pending} onRetry={onRetry} onDiscard={onDiscard} />;
    it(`${where}: Retry that sends goes to the composer`, async () => {
      const { rerender } = render(view([pend("failed")]));
      press("pending-retry");
      rerender(view([pend("sending")]));
      expect(focused()).toBe(document.body);
      rerender(view([]));
      await waitFor(() => expect(focused()).toBe(screen.getByTestId(composer)));
    });
    it(`${where}: Retry that fails again comes back to Retry`, async () => {
      const { rerender } = render(view([pend("failed")]));
      press("pending-retry");
      rerender(view([pend("sending")]));
      rerender(view([pend("failed")]));
      await waitFor(() => expect(focused()).toBe(screen.getByTestId("pending-retry")));
    });
    it(`${where}: Delete goes to the composer`, async () => {
      const { rerender } = render(view([pend("failed")]));
      press("pending-delete");
      rerender(view([]));
      await waitFor(() => expect(focused()).toBe(screen.getByTestId(composer)));
    });
  }
});

describe("#269 a shared-room post's Retry and Delete keep focus", () => {
  const failed = msg(3, { senderRole: "owner", senderName: "Me", delivery: "failed", deliveryFailure: "host_unreachable" } as Partial<MessageView>);
  const pane = (retry: () => Promise<void>, del: () => Promise<void>) => render(<>
    <MessagePane conversationId="r" messages={[msg(1), failed]} isOwner composerTestId="composer-input" onDeliveryRetry={retry} onDeliveryDelete={del} />
    <input data-testid="composer-input" />
  </>);
  const row = () => document.querySelector<HTMLElement>('[data-testid="message"][data-seq="3"]');
  it("Retry that works goes to the post", async () => {
    pane(async () => undefined, async () => undefined);
    fireEvent.click(screen.getByTestId("delivery-retry"));
    await waitFor(() => expect(focused()).toBe(row()));
  });
  it("Retry that is refused comes back to Retry", async () => {
    pane(async () => { throw new ApiError(500, "internal"); }, async () => undefined);
    fireEvent.click(screen.getByTestId("delivery-retry"));
    expect(await screen.findByTestId("delivery-error")).toBeInTheDocument();
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("delivery-retry")));
  });
  it("Delete that works goes to the composer; a refused one comes back to Delete", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    pane(async () => undefined, async () => undefined);
    fireEvent.click(screen.getByTestId("delivery-delete"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("composer-input")));
    cleanup();
    pane(async () => undefined, async () => { throw new ApiError(500, "internal"); });
    fireEvent.click(screen.getByTestId("delivery-delete"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("delivery-delete")));
  });
});

describe("#269 Settings → cloud keeps focus", () => {
  const APPROVE = "https://orcie.automapal.com/approve/r1";
  const NAME_APPROVE = "https://orcie.automapal.com/approve/n1";
  const ADDR = `https://ann.${NAME_DOMAIN}`;
  const ACTIVE: CloudStatus = { offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: ADDR, tunnel: "on" };
  const OFF: CloudStatus = { offered: true, registered: false, signInReady: false };
  const NONE: CloudStatus = { offered: true, registered: true, signInReady: true, nameState: "none" };
  const fake = (states: CloudStatus[], extra: Record<string, unknown> = {}, claim: (n: string) => Promise<CloudClaim> = async () => ({ state: "pending", approveUrl: NAME_APPROVE })) => {
    let i = 0;
    return { cloudStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!), cloudRegister: vi.fn(async () => APPROVE), cloudClaimName: vi.fn(claim), ...extra } as unknown as Api;
  };
  const show = (api: Api) => render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);

  it("Unlink opens its confirm on Cancel; Cancel comes back to Unlink; Yes goes to the heading", async () => {
    show(fake([ACTIVE, OFF], { cloudDisconnect: vi.fn(async () => ({ cloud: "deleted" as const })) }));
    fireEvent.click(await screen.findByTestId("cloud-disconnect"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("cloud-disconnect-cancel")));
    fireEvent.click(screen.getByTestId("cloud-disconnect-cancel"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("cloud-disconnect")));
    fireEvent.click(screen.getByTestId("cloud-disconnect"));
    fireEvent.click(await screen.findByTestId("cloud-disconnect-yes"));
    expect(await screen.findByTestId("cloud-disconnected")).toBeInTheDocument();
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("cloud-heading")));
  });
  it("Connect goes to the approve link", async () => {
    show(fake([OFF]));
    fireEvent.click(await screen.findByTestId("cloud-connect"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("cloud-approve")));
  });
  it("a name claim waiting for approval goes to its approve link; a refused one back to the name", async () => {
    show(fake([NONE]));
    fireEvent.change(await screen.findByTestId("cloud-name"), { target: { value: "ann" } });
    fireEvent.click(screen.getByTestId("cloud-name-claim"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("cloud-name-approve")));
    cleanup();
    show(fake([NONE], {}, async () => ({ state: "refused", code: "name_taken" })));
    fireEvent.change(await screen.findByTestId("cloud-name"), { target: { value: "ann" } });
    fireEvent.click(screen.getByTestId("cloud-name-claim"));
    expect(await screen.findByTestId("cloud-error")).toBeInTheDocument();
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("cloud-name")));
  });
  it("Expose / Hide comes back to the button once it is enabled again", async () => {
    show(fake([{ ...ACTIVE, cloudAccess: false }, { ...ACTIVE, cloudAccess: true }], { cloudSetAccess: vi.fn(async (_on: boolean) => true) }));
    fireEvent.click(await screen.findByTestId("cloud-access"));
    await waitFor(() => expect(screen.getByTestId("cloud-access")).toHaveTextContent("Hide it from the cloud"));
    await waitFor(() => expect(focused()).toBe(screen.getByTestId("cloud-access")));
  });
});
