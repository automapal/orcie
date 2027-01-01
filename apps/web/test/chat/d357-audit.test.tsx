// #357 acceptance audit (Q132), web half [automapal-orcie-fe], base 7d1e7a08c: one test per criterion of the issue's web side,
// against main as it is, in en and zh-CN. A plain `it` is a criterion main meets; an `it.fails` marks a gap, with the reason on the
// line above it. The criteria: in a guest's mirror the header count, the member list and the @ picker use the host's roster (every
// host agent and the host owner) before anyone has posted, with the clash handling kept (@name@org when names clash); a guest's post
// naming a host agent goes out with that mention; the host side still lists and offers the other Orcie's agents.
// Gaps: none.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { setLocale, t } from "../../src/i18n";
import type { Api } from "../../src/api";

class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }

// Guest side: we own "Alvin"; the host (alpha) has the owner Pat and agents Alvin (a clash) and HR. Nobody has posted yet.
const mirrorRoom = {
  id: "m1", kind: "room", title: "Shared", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "",
  mirror: {
    hostOrg: "alpha", state: "active", agents: [{ agentId: "a1", name: "Alvin" }],
    roster: [{ org: "alpha", kind: "person", name: "Pat" }, { org: "alpha", kind: "agent", name: "Alvin" }, { org: "alpha", kind: "agent", name: "HR" }],
  },
};
// Host side: our agent Alvin is a member; the guest (Acme) brought Scout and Alvin (a clash).
const hostRoom = {
  id: "r1", kind: "room", title: "Shared", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["a1"], lastPreview: "",
  sharedWith: [{ peerId: "p1", org: "Acme" }],
  remoteMembers: [{ peerId: "p1", agentId: "x1", name: "Scout", org: "Acme" }, { peerId: "p1", agentId: "x2", name: "Alvin", org: "Acme" }],
};

function fakeApi(room: Record<string, unknown>) {
  const posted: { id: string; text: string }[] = [];
  const api = {
    session: vi.fn(async () => ({ personId: "owner", displayName: "Owner", role: "owner", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room]), messages: vi.fn(async () => []),
    agents: vi.fn(async () => [{ id: "a1", name: "Alvin", status: "idle" }]), people: vi.fn(async () => []),
    hirePlan: vi.fn(async () => undefined), providers: vi.fn(async () => []), peers: vi.fn(async () => ({ peers: [], codes: [] })),
    authMethods: vi.fn(async () => ({ google: false })), version: vi.fn(async () => ({ version: "dev" })), csrfToken: () => "t",
    postMessage: vi.fn(async (id: string, body: { text: string }) => { posted.push({ id, text: body.text }); return { seq: 1 }; }),
  } as unknown as Api;
  return { api, posted };
}
function mount(room: Record<string, unknown>) {
  const f = fakeApi(room);
  window.history.replaceState({}, "", `/c/${String(room["id"])}`);
  render(<App api={f.api} EventSourceImpl={ES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
  return f;
}
async function openPicker(testId: string) {
  const box = await screen.findByTestId(testId) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: "@", selectionStart: 1, selectionEnd: 1 } });
  box.setSelectionRange(1, 1); fireEvent.select(box);
  return { box, options: await screen.findAllByTestId("mention-option") };
}
const names = (els: HTMLElement[], sel: string) => els.map((e) => e.querySelector(sel)?.textContent);

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.replaceState({}, "", "/"); });

describe.each(["en", "zh-CN"] as const)("#357 audit, web half (%s)", (lang) => {
  it("#357: a guest's header counts and lists every host agent and the host owner, by name, before anyone posts", async () => {
    act(() => setLocale(lang));
    mount(mirrorRoom);
    const stack = await screen.findByTestId("member-stack");
    // 1 own agent + the host owner + 2 host agents.
    expect(stack.querySelector(".member-count")?.textContent).toBe(t("header.members", { count: 4 }));
    expect(stack).toHaveAttribute("title", "Alvin, Pat, Alvin, HR");
    fireEvent.click(stack);
    const rows = await screen.findAllByTestId("member-row");
    expect(names(rows, ".member-name")).toEqual(["Alvin", "Pat", "Alvin", "HR"]);
    const from = t("header.remoteFrom", { org: "alpha" });
    expect(names(rows, ".member-role")).toEqual([t("mention.yours"), from, from, from]);
  });

  it("#357: a guest's @ picker offers every host agent before they post, @name@org on a clash, and never a person", async () => {
    act(() => setLocale(lang));
    mount(mirrorRoom);
    const { box, options } = await openPicker("mirror-composer-input");
    expect(names(options, ".mention-name")).toEqual(["Alvin", "Alvin", "HR"]);
    const from = t("mention.from", { org: "alpha" });
    expect(names(options, ".mention-role")).toEqual([t("mention.yours"), from, from]);
    expect(names(options, ".mention-name")).not.toContain("Pat");
    fireEvent.mouseDown(options[1]!); fireEvent.click(options[1]!);
    expect(box.value).toBe("@Alvin@alpha ");
  });

  it("#357: a guest's post naming a host agent goes out with that mention (@name@org on a clash, @name otherwise)", async () => {
    act(() => setLocale(lang));
    const { posted } = mount(mirrorRoom);
    const box = await screen.findByTestId("mirror-composer-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@Alvin@alpha and @HR please check" } });
    fireEvent.click(screen.getByTestId("mirror-composer-send"));
    await waitFor(() => expect(posted).toEqual([{ id: "m1", text: "@Alvin@alpha and @HR please check" }]));
  });

  it("#357: the host side still counts, lists and offers the other Orcie's agents (host web unchanged)", async () => {
    act(() => setLocale(lang));
    mount(hostRoom);
    const stack = await screen.findByTestId("member-stack");
    fireEvent.click(stack);
    const rows = await screen.findAllByTestId("member-row");
    expect(names(rows, ".member-name")).toEqual(expect.arrayContaining(["Alvin", "Scout"]));
    expect(rows.filter((r) => r.querySelector(".member-role")?.textContent === t("header.remoteFrom", { org: "Acme" })).length).toBe(2);
    const { box, options } = await openPicker("composer-input");
    const offered = options.map((o) => ({ name: o.querySelector(".mention-name")?.textContent, role: o.querySelector(".mention-role")?.textContent }));
    const from = t("mention.from", { org: "Acme" });
    expect(offered).toEqual(expect.arrayContaining([{ name: "Scout", role: from }, { name: "Alvin", role: from }]));
    const clash = options.find((o) => o.querySelector(".mention-name")?.textContent === "Alvin" && o.querySelector(".mention-role")?.textContent === from)!;
    fireEvent.mouseDown(clash); fireEvent.click(clash);
    expect(box.value).toBe("@Alvin@Acme ");
  });
});
