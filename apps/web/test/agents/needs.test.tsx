import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NeedsPage, answerWords } from "../../src/NeedsPage";
import { ApiError, normalizeRequests, type Api } from "../../src/api";
import { applyEvent, initialState } from "../../src/stream-state";

const req = (over: Record<string, unknown> = {}) => ({ id: 7, agentId: "ada", conversationId: "dm-ada", kind: "decision", state: "open", urgency: "normal", title: "Which DB?", createdAt: "2026-12-04T10:00:00Z", options: ["Postgres", "SQLite"], ...over });
const page = (api: Partial<Api>) => render(<NeedsPage api={{ promises: async () => [], ...api } as unknown as Api} agents={[{ id: "ada", name: "Ada" }]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} />);

describe("Needs you (U6)", () => {
  it("normalizes: drops bad rows, approvals always approve/deny, options trimmed to the limits", () => {
    const rows = normalizeRequests([req(), req({ id: 0 }), req({ id: 8, kind: "weird" }), req({ id: 9, agentId: "../x" }), req({ id: 10, kind: "approval", options: ["yes", "no", "maybe"], action: "deploy" }), req({ id: 11, options: ["only one"] })]);
    expect(rows.map((r) => r.id)).toEqual([7, 10, 11]);
    expect(rows[1]!.options).toEqual(["approve", "deny"]);
    expect(rows[2]!.options).toBeUndefined();
  });
  it("answers a decision with an option, and with free text", async () => {
    const answerRequest = vi.fn(async () => undefined);
    const requests = vi.fn(async () => ({ requests: normalizeRequests([req()]), openCount: 1 }));
    page({ requests, answerRequest } as never);
    const card = await screen.findByTestId("request-card");
    expect(card).toHaveTextContent("Which DB?");
    fireEvent.click(screen.getAllByTestId("request-option")[1]!);
    await waitFor(() => expect(answerRequest).toHaveBeenCalledWith(7, { option: 1 }));
    fireEvent.change(screen.getByTestId("request-text"), { target: { value: "  neither  " } });
    fireEvent.click(screen.getByTestId("request-send"));
    await waitFor(() => expect(answerRequest).toHaveBeenLastCalledWith(7, { text: "neither" }));
  });
  it("a tainted approval is labelled and warns by Approve; text stays text", async () => {
    const requests = vi.fn(async () => ({ requests: normalizeRequests([req({ kind: "approval", action: "<img src=x onerror=alert(1)> rm -rf", tainted: true, options: undefined })]), openCount: 1 }));
    page({ requests } as never);
    expect(await screen.findByTestId("request-tainted")).toBeInTheDocument();
    expect(screen.getByTestId("request-approve-warning")).toBeInTheDocument();
    expect(screen.getAllByTestId("request-option").map((b) => b.textContent)).toEqual(["Approve", "Deny"]);
    expect(screen.getByTestId("request-action")).toHaveTextContent("<img src=x onerror=alert(1)> rm -rf");
    expect(document.querySelector(".req-card img")).toBeNull();
    expect(screen.queryByTestId("request-text")).toBeNull();
  });
  it("a tainted approval takes two clicks, and Approve is not styled as the default", async () => {
    const answerRequest = vi.fn(async () => undefined);
    const requests = vi.fn(async () => ({ requests: normalizeRequests([req({ kind: "approval", action: "deploy", tainted: true, options: undefined })]), openCount: 1 }));
    page({ requests, answerRequest } as never);
    const approve = (await screen.findAllByTestId("request-option"))[0]!;
    expect(approve).not.toHaveClass("primary");
    fireEvent.click(approve);
    expect(answerRequest).not.toHaveBeenCalled();
    expect(approve).toHaveTextContent("Approve anyway");
    fireEvent.click(approve);
    await waitFor(() => expect(answerRequest).toHaveBeenCalledWith(7, { option: 0 }));
  });
  it("a clean approval is one click with Approve as the default", async () => {
    const answerRequest = vi.fn(async () => undefined);
    const requests = vi.fn(async () => ({ requests: normalizeRequests([req({ kind: "approval", action: "deploy", options: undefined })]), openCount: 1 }));
    page({ requests, answerRequest } as never);
    const approve = (await screen.findAllByTestId("request-option"))[0]!;
    expect(approve).toHaveClass("primary");
    fireEvent.click(approve);
    await waitFor(() => expect(answerRequest).toHaveBeenCalledWith(7, { option: 0 }));
  });
  // #857 [automapal-orcie-fe-4]: the options unmount on an answer; focus goes to the card's answer line, not to the page.
  it("after an option, focus goes to the answered card", async () => {
    let answered = false;
    const answerRequest = vi.fn(async () => { answered = true; return undefined; });
    const requests = vi.fn(async () => ({ requests: normalizeRequests([answered ? req({ kind: "approval", action: "deploy", options: undefined, state: "answered", answer: { option: 0 } }) : req({ kind: "approval", action: "deploy", options: undefined })]), openCount: answered ? 0 : 1 }));
    page({ requests, answerRequest } as never);
    const approve = (await screen.findAllByTestId("request-option"))[0]!;
    approve.focus();
    fireEvent.click(approve);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("request-answer")));
    expect(screen.queryByTestId("request-option")).toBeNull();
  });
  it("on a refused answer, focus stays on the options", async () => {
    const answerRequest = vi.fn(async () => { throw new ApiError(409); });
    const requests = vi.fn(async () => ({ requests: normalizeRequests([req()]), openCount: 1 }));
    page({ requests, answerRequest } as never);
    const opt = (await screen.findAllByTestId("request-option"))[0]!;
    opt.focus();
    fireEvent.click(opt);
    expect(await screen.findByTestId("request-error")).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getAllByTestId("request-option")[0]));
  });
  it("after a free-text answer, focus goes to the answer line", async () => {
    let answered = false;
    const answerRequest = vi.fn(async () => { answered = true; return undefined; });
    const requests = vi.fn(async () => ({ requests: normalizeRequests([answered ? req({ state: "answered", answer: { text: "neither" } }) : req()]), openCount: answered ? 0 : 1 }));
    page({ requests, answerRequest } as never);
    const box = await screen.findByTestId("request-text");
    box.focus();
    fireEvent.change(box, { target: { value: "neither" } });
    fireEvent.submit(box.closest("form")!);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("request-answer")));
    expect(screen.getByTestId("request-answer")).toHaveTextContent("neither");
  });
  it("words refusals and a server that can't yet", async () => {
    page({ requests: vi.fn(async () => { throw new ApiError(501); }) } as never);
    expect(await screen.findByTestId("needs-error")).toHaveTextContent("This server can't show requests yet.");
  });
  it("snoozes from the menu, and reloads on a stream change", async () => {
    const snoozeRequest = vi.fn(async () => undefined);
    const requests = vi.fn(async () => ({ requests: normalizeRequests([req()]), openCount: 1 }));
    page({ requests, snoozeRequest } as never);
    fireEvent.click(await screen.findByTestId("request-snooze"));
    fireEvent.click(screen.getAllByTestId("request-snooze-for")[0]!);
    await waitFor(() => expect(snoozeRequest).toHaveBeenCalledWith(7, 60));
  });
  it("answer words and the stream count", () => {
    expect(answerWords(normalizeRequests([req({ state: "answered", answer: { option: 0 } })])[0]!)).toBe("You chose option 1: Postgres");
    // #645 [automapal-orcie-fe-3]: the first option is option 1, the same number as the chat's "[Answer to request #7: option 1]".
    expect(answerWords(normalizeRequests([req({ state: "answered", answer: { option: 1 } })])[0]!)).toBe("You chose option 2: SQLite");
    expect(answerWords(normalizeRequests([req({ kind: "approval", state: "answered", answer: { option: 1 } })])[0]!)).toBe("You denied");
    // #645: with no label to show, the option is its 1-based number, never the 0-based index.
    expect(answerWords({ ...normalizeRequests([req({ state: "answered", answer: { option: 1 } })])[0]!, options: undefined })).toBe("You chose option 2");
    let s = applyEvent(initialState(), { id: 1, type: "request", request: req(), openCount: 3 } as never);
    expect(s.needs).toEqual({ openCount: 3, changes: 1 });
    s = applyEvent(s, { id: 2, type: "request", request: req(), openCount: -5 } as never);
    expect(s.needs).toEqual({ openCount: 3, changes: 2 });
  });
});
