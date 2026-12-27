// D140 (#189): people asking to use this Orcie, invites between Orcies and "Don't add to shared rooms" in 简体中文. English
// stays word for word (D98's invite lines included). Names, emails, Orcie names, room titles and the code are never translated.
// The guard in d140-i18n.test.tsx (CONVERTED) fails on new hard-coded words. Author: automapal-orcie-fe-3.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessRequests, accessErrorText } from "../../src/AccessRequests";
import { ApiError, type Api, type InviteView } from "../../src/api";
import { INVITE_TEXT, IncomingInvites, InviteSection, inviteErrorText } from "../../src/PeerInvites";
import { LeaveSharedDialog, NO_SHARED_TEXT, notShareableText } from "../../src/NoSharedRooms";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const when = (ms: number) => new Date(Date.now() + ms).toISOString();
const reqRow = { id: "p_ann", displayName: "Ann Lee", email: "ann@example.test", requestedAt: when(-3_600_000), expiresAt: when(13 * 86_400_000) };
const accessApi = (over: Record<string, unknown> = {}) => ({ accessRequests: async () => ({ requests: [reqRow], full: true }), denyAccess: vi.fn(async () => { throw new ApiError(409); }), ...over }) as unknown as Api;
const invitesApi = (rows: InviteView[]) => ({ peerInvites: async () => rows, sendInvite: vi.fn(async () => { throw new ApiError(400, "self_invite"); }) }) as unknown as Api;

describe("D140 access requests in zh-CN", () => {
  it("the section, the card and a refusal are in Chinese; the name and email stay as sent", async () => {
    act(() => setLocale("zh-CN"));
    render(<AccessRequests api={accessApi()} rooms={[]} changes={0} onCount={() => undefined} onSignedOut={() => undefined} />);
    const card = await screen.findByTestId("access-card");
    expect(screen.getByTestId("access-requests")).toHaveAttribute("aria-label", "申请使用这个 Orcie 的人");
    expect(screen.getByTestId("access-full")).toHaveTextContent("已有 20 人在等待");
    expect(card).toHaveTextContent("Ann Lee");
    expect(card).toHaveTextContent("ann@example.test");
    expect(card).toHaveTextContent(/1 小时前申请 · .+过期/);
    expect(card).toHaveTextContent("已用 Google 登录，正在等待。");
    expect(screen.getByTestId("access-approve")).toHaveTextContent("批准…");
    fireEvent.click(screen.getByTestId("access-deny"));
    expect(screen.getByTestId("access-deny-box")).toHaveTextContent("要拒绝 Ann Lee 吗？对方 7 天内不能再次申请。");
    fireEvent.click(screen.getByTestId("access-deny-confirm"));
    expect(await screen.findByTestId("access-card-error")).toHaveTextContent("这个请求已经处理过了。");
  });

  it("a missing route says so in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<AccessRequests api={accessApi({ accessRequests: async () => { throw new ApiError(404); } })} rooms={[]} changes={0} onCount={() => undefined} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("access-error")).toHaveTextContent("这里无法列出申请使用这个 Orcie 的人。");
  });
});

describe("D140 invites between Orcies in zh-CN", () => {
  it("the invite form, a sent invite and a refusal are in Chinese; Orcie names stay as typed", async () => {
    act(() => setLocale("zh-CN"));
    render(<InviteSection api={invitesApi([{ id: "i1", direction: "out", name: "bob", state: "waiting" }])} publicAddress={false} pollMs={0} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("invite-waiting")).toHaveTextContent("邀请已发送给 bob。");
    expect(screen.getByText("与另一个 Orcie 关联")).toBeInTheDocument();
    expect(screen.getByTestId("invite-name")).toHaveAttribute("placeholder", "它的名称，例如 ann");
    expect(screen.getByTestId("invite-send")).toHaveTextContent("邀请");
    expect(screen.getByTestId("invite-cancel")).toHaveTextContent("取消");
    fireEvent.change(screen.getByTestId("invite-name"), { target: { value: "x" } });
    fireEvent.click(screen.getByTestId("invite-send"));
    expect(await screen.findByTestId("invite-form-error")).toHaveTextContent("请使用另一个 Orcie 的名称");
  });

  it("an incoming invite: the code stays as sent, its lines and buttons are in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<IncomingInvites api={invitesApi([{ id: "i2", direction: "in", name: "ann", state: "code", code: "123 456" }])} publicAddress pollMs={0} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("invite-in-code")).toHaveTextContent("123 456");
    expect(screen.getByTestId("invite-in-code")).toHaveAttribute("aria-label", "代码 1 2 3   4 5 6");
    expect(screen.getByTestId("invite-in")).toHaveTextContent("ann 想与你的 Orcie 连接。");
    expect(screen.getByTestId("invite-public-note")).toHaveTextContent("127.0.0.1");
    expect(screen.getByTestId("invite-accept")).toHaveTextContent("接受");
    expect(screen.getByTestId("invite-decline")).toHaveTextContent("拒绝");
    expect(screen.getByTestId("invites-incoming")).toHaveAttribute("aria-label", "来自其他 Orcie 的邀请");
  });

  it("every refusal has its own Chinese sentence", () => {
    act(() => setLocale("zh-CN"));
    const codes = ["invite_ended", "invite_blocked", "already_open", "name_invalid", "name_unknown", "self_invite", "rate_limited", "cloud_unreachable", "not_registered", "no_name"];
    const texts = [...codes.map((c) => inviteErrorText(new ApiError(400, c))), inviteErrorText(new Error("x"))];
    expect(new Set(texts).size).toBe(texts.length);
    for (const x of texts) expect(x).toMatch(/[一-鿿]/);
    expect(INVITE_TEXT.notAccepted).toBe("未被接受");
  });
});

describe("D140 Don't add to shared rooms in zh-CN", () => {
  it("the leave dialog and its words are in Chinese; room titles stay as sent", () => {
    act(() => setLocale("zh-CN"));
    render(<LeaveSharedDialog name="Ada" rooms={[{ id: "r1", title: "launch" }, { id: "r2", title: "ops" }]} onConfirm={async () => undefined} onClose={() => undefined} />);
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("要让 Ada 退出共享房间吗？");
    expect(screen.getByTestId("shared-leave-dialog")).toHaveTextContent("Ada 在 2 个与另一个 Orcie 共享的房间中。");
    expect(screen.getAllByTestId("shared-leave-room").map((r) => r.textContent)).toEqual(["#launch", "#ops"]);
    expect(screen.getByTestId("shared-leave-cancel")).toHaveTextContent("取消");
    expect(screen.getByTestId("shared-leave-confirm")).toHaveTextContent("让 Ada 退出并开启");
    expect(NO_SHARED_TEXT.menu).toBe("不加入共享房间");
    expect(NO_SHARED_TEXT.pickerHidden(3)).toBe("有 3 个智能体设为“不加入共享房间”，未列出。");
    expect(NO_SHARED_TEXT.left("Ada", 1)).toBe("Ada 已退出 1 个共享房间，并且不会再被加入共享房间。");
    expect(notShareableText(new ApiError(409, "agent_not_shareable"), "Ada", "share")).toBe("Ada 在这个房间中，并设为“不加入共享房间”。请先把它移出房间，或在它的菜单中关闭这个设置。");
  });
});

describe("D140: English is unchanged, word for word", () => {
  it("access, invites and shared-room words", () => {
    expect(accessErrorText(new ApiError(400, "bad_grants"))).toBe("Those choices weren't accepted. Check them and try again.");
    expect(INVITE_TEXT.waiting("bob")).toBe("Invite sent to bob. When they open it, a code will show here for you both to compare.");
    expect(INVITE_TEXT.publicAddress).toBe("On your public address the cloud could change this code. It's a real check only when both of you read it at 127.0.0.1.");
    expect(inviteErrorText(new ApiError(429))).toBe("Too many invites today. Try again tomorrow.");
    expect(NO_SHARED_TEXT.confirmBody("Ada", 1)).toBe("Ada is in a room shared with another Orcie. It leaves it now, as with Remove, and the other side sees it leave. Its rooms on this Orcie alone stay as they are.");
    expect(NO_SHARED_TEXT.confirmBody("Ada", 3)).toBe("Ada is in 3 rooms shared with another Orcie. It leaves them now, as with Remove, and the other side sees it leave. Its rooms on this Orcie alone stay as they are.");
    expect(NO_SHARED_TEXT.pickerHidden(1)).toBe("1 agent is set to \"Don't add to shared rooms\" and not listed.");
    expect(NO_SHARED_TEXT.left("Ada", 2)).toBe("Ada left 2 shared rooms and won't be added to shared rooms.");
    expect(notShareableText(new ApiError(409, "agent_not_shareable"))).toBe("An agent in this room is set to \"Don't add to shared rooms\". Take it out of the room, or switch that off in its menu, first.");
  });
});
