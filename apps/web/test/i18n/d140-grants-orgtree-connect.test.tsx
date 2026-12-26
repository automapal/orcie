// D140: the access picker, the org tree's fold buttons and the cloud Connect refusals in Simplified Chinese.
// Author: automapal-frontend-dev.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale, t, type TKey } from "../../src/i18n";
import { CONNECT_ERROR_CODES, connectErrorText } from "../../src/contract";
import { connectErrorLine } from "../../src/connectError";
import { GrantsPicker, type GrantsState } from "../../src/GrantsPicker";
import { OrgToggle } from "../../src/OrgTreeList";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const zh = () => act(() => setLocale("zh-CN"));

describe("D140 connect errors", () => {
  it("every code has its own line in both languages, and English matches the contract's text", () => {
    for (const code of CONNECT_ERROR_CODES) {
      expect(connectErrorLine(code)).toBe(connectErrorText(code));
      const zhLine = t(`cloud.connectError.${code}` as TKey, undefined, "zh-CN");
      expect(zhLine).toMatch(/\p{Script=Han}/u);
      expect(zhLine).not.toBe(connectErrorLine(code));
    }
    expect(connectErrorLine("something_new")).toBe(connectErrorText("something_new"));
    expect(connectErrorLine(undefined)).toBe("");
    zh();
    expect(connectErrorLine("request_expired")).toBe("审批用时太长。请再按一次“连接”。");
    expect(connectErrorLine("something_new")).toBe("连接没有完成。请按“连接”重试。");
  });
});

describe("D140 GrantsPicker in Chinese", () => {
  it("the legends, the choices, the agent note's plural and the nothing line", () => {
    zh();
    const state: GrantsState = { choice: "viewer", rooms: new Set(), agents: new Set() };
    const { rerender } = render(<GrantsPicker name="x" rooms={[]} agents={[{ id: "a1", name: "echo" }]} state={state} onChange={() => undefined} allowOwner />);
    expect(screen.getByText("可以做什么")).toBeInTheDocument();
    expect(screen.getByTestId("access-role-viewer").parentElement).toHaveTextContent("只读");
    expect(screen.getByTestId("access-role-member").parentElement).toHaveTextContent("可以阅读和发送消息");
    expect(screen.getByText("还没有房间。")).toBeInTheDocument();
    expect(screen.getByTestId("access-nothing")).toHaveTextContent("什么都没有勾选");
    rerender(<GrantsPicker name="x" rooms={[]} agents={[{ id: "a1", name: "echo" }]} state={{ ...state, agents: new Set(["a1"]) }} onChange={() => undefined} allowOwner />);
    expect(screen.getByTestId("access-agent-note")).toHaveTextContent("这个智能体了解你和它的对话");
    rerender(<GrantsPicker name="x" rooms={[]} agents={[{ id: "a1", name: "echo" }]} state={{ ...state, choice: "owner" }} onChange={() => undefined} allowOwner />);
    expect(screen.getByTestId("access-owner-note")).toHaveTextContent("身份验证器");
  });
  it("English keeps the singular and plural agent notes", () => {
    const state: GrantsState = { choice: "member", rooms: new Set(), agents: new Set(["a1", "a2"]) };
    render(<GrantsPicker name="x" rooms={[]} agents={[{ id: "a1", name: "one" }, { id: "a2", name: "two" }]} state={state} onChange={() => undefined} />);
    expect(screen.getByTestId("access-agent-note")).toHaveTextContent(/^These agents know your chats with them;/);
  });
});

describe("D140 org tree fold button", () => {
  it("names the reports in either language", () => {
    const { rerender } = render(<OrgToggle open under={1} name="Lead" onToggle={() => undefined} />);
    expect(screen.getByTestId("org-toggle")).toHaveAttribute("aria-label", "Hide the 1 agent under Lead");
    zh();
    rerender(<OrgToggle open under={3} name="Lead" onToggle={() => undefined} />);
    expect(screen.getByTestId("org-toggle")).toHaveAttribute("aria-label", "隐藏 Lead 下的 3 个智能体");
    rerender(<OrgToggle open={false} under={3} name="Lead" onToggle={() => undefined} />);
    expect(screen.getByTestId("org-toggle")).toHaveAttribute("title", "显示 3 个下属");
    fireEvent.click(screen.getByTestId("org-toggle"));
  });
});

// Board #232 [automapal-orcie-fe-4]: the warning a choice brings up is said when it shows, from a status that is always there.
describe("GrantsPicker's warnings are announced (Board #232)", () => {
  const agents = [{ id: "a1", name: "echo" }];
  const at = (state: GrantsState) => <GrantsPicker name="x" rooms={[]} agents={agents} state={state} onChange={() => undefined} allowOwner />;
  it("empty at first, then the agent note, then the co-owner note, in English and Chinese", () => {
    for (const loc of ["en", "zh-CN"] as const) {
      if (loc === "zh-CN") zh();
      const state: GrantsState = { choice: "viewer", rooms: new Set(), agents: new Set() };
      const { rerender, unmount } = render(at(state));
      const live = screen.getByTestId("access-warning-live");
      expect(live).toHaveAttribute("role", "status");
      expect(live.textContent).toBe("");
      rerender(at({ ...state, agents: new Set(["a1"]) }));
      expect(live.textContent).toBe(screen.getByTestId("access-agent-note").textContent);
      expect(screen.getByTestId("access-agent-note")).toHaveAttribute("aria-hidden", "true");
      rerender(at({ ...state, choice: "owner" }));
      expect(live.textContent).toBe(screen.getByTestId("access-owner-note").textContent);
      expect(screen.getByTestId("access-owner-note")).toHaveAttribute("aria-hidden", "true");
      unmount();
    }
  });
});
