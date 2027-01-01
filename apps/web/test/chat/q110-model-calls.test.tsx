// Q110 #1007 2c [automapal-orcie-fe-3]: the Tool calls tab (ActivityFeed) also lists model calls, the server's model.* audit rows.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityFeed, modelState } from "../../src/ActivityFeed";
import { setLocale } from "../../src/i18n";
import type { Api } from "../../src/api";

const row = (id: number, agentId: string, detail: string) => ({ id, at: "2026-12-04T10:00:00Z", kind: "model.call", agentId, detail });
const ROWS = [row(9, "a1", "POST /v1/messages 200 412ms"), row(8, "a2", "POST /v1/messages 429 80ms (+3 more)"), row(7, "a1", "refused 403 POST /v1/files: not allowed")];
const show = (audit = vi.fn(async () => ROWS)) => {
  const activity = vi.fn(async () => []);
  render(<ActivityFeed api={{ activity, audit } as unknown as Api} agents={[{ id: "a1", name: "Ada" }, { id: "a2", name: "Bo" }]}
    conversationTitle={() => undefined} isWorking={() => false} onOpenConversation={() => undefined} onSignedOut={() => undefined} />);
  return { activity, audit };
};

afterEach(() => act(() => setLocale("en")));

describe("Q110: model calls under Tool calls", () => {
  it("a model call failed when refused or its status is 400 or over", () => {
    expect(modelState("POST /v1/messages 200 412ms")).toBe("ok");
    expect(modelState("POST /v1/messages 429 80ms")).toBe("failed");
    expect(modelState("POST /v1/messages 500 3ms (dropped beta x)")).toBe("failed");
    expect(modelState("refused: a model_request with a malformed id")).toBe("failed");
  });

  it("Show → Model calls reads model.* audit rows and lists them with the agent, the detail as text and the outcome", async () => {
    const { audit } = show();
    expect(screen.getByTestId("activity-show")).toHaveValue("tools");
    fireEvent.change(screen.getByTestId("activity-show"), { target: { value: "models" } });
    await waitFor(() => expect(audit).toHaveBeenLastCalledWith({ limit: 100, kind: "model." }));
    const rows = await screen.findAllByTestId("activity-model-row");
    expect(rows.map((r) => r.getAttribute("data-state"))).toEqual(["ok", "failed", "failed"]);
    expect(rows[0]).toHaveTextContent("Model call · Ada");
    expect(within(rows[1]!).getByTestId("activity-model-detail")).toHaveTextContent("POST /v1/messages 429 80ms (+3 more)");
    expect(within(rows[1]!).getByTestId("activity-state")).toHaveTextContent("failed");
    expect(screen.getByTestId("activity-list")).toHaveAccessibleName("Model calls");
    expect(screen.queryByTestId("activity-row")).toBeNull();
  });

  it("the agent pick filters the model rows; no rows says so", async () => {
    show();
    fireEvent.change(screen.getByTestId("activity-show"), { target: { value: "models" } });
    await screen.findAllByTestId("activity-model-row");
    fireEvent.change(screen.getByTestId("activity-agent"), { target: { value: "a2" } });
    await waitFor(() => expect(screen.getAllByTestId("activity-model-row")).toHaveLength(1));
    expect(screen.getByTestId("activity-model-row")).toHaveTextContent("Bo");
  });

  it("empty: says no model calls; zh-CN words", async () => {
    act(() => setLocale("zh-CN"));
    show(vi.fn(async () => []));
    fireEvent.change(screen.getByTestId("activity-show"), { target: { value: "models" } });
    await waitFor(() => expect(screen.getByTestId("activity-empty")).toHaveTextContent("还没有模型调用记录。"));
    expect(screen.getByTestId("activity-show")).toHaveTextContent("模型调用");
  });
});
