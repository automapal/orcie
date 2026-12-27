// #202 a11y pass [automapal-orcie-fe]: the chat header, the avatar and clipped text. Focus after each action (Escape included)
// lands on what is shown then, never <body>; a busy button keeps focus (aria-disabled, a second press is refused); every member
// status but idle is said in words; the avatar's dot is never a named image hidden inside aria-hidden; a clipped Chinese text
// keeps its first 140 characters. In en and zh-CN. The e2e a11y-202-chat-header.spec.ts runs the steps at 1280 and 390 with axe.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Avatar } from "../../src/Avatar";
import { ChatHeader } from "../../src/ChatHeader";
import { CLIP_SHORT, ClipText, clipStart } from "../../src/ClipText";
import type { ConversationView } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

function gate<T>() { let open!: (v: T) => void; const p = new Promise<T>((ok) => { open = ok; }); return { p, open }; }
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.testid ?? document.activeElement?.tagName.toLowerCase();
const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el); };

const dm = { id: "c1", kind: "owner-dm", title: "Ada", unread: 0, lastSeq: 0, lastMessageAt: null } as ConversationView;
const room = { id: "r1", kind: "room", title: "launch", unread: 0, lastSeq: 0, lastMessageAt: null } as ConversationView;
const ada = { name: "Ada", status: "working", model: "opus" };

/** The header with a composer beside it, as in the app; `stop()` holds the request open until the test ends it. */
function DmPage({ onStop }: { onStop: () => Promise<void> }) {
  const [working, setWorking] = useState(true);
  const [stopping, setStopping] = useState(false);
  return (<>
    <ChatHeader conversation={dm} agent={ada} working={working} stopping={stopping}
      onStop={() => { setStopping(true); void onStop().then(() => { setStopping(false); setWorking(false); }); }} />
    <textarea id="message-box" data-testid="composer-input" />
  </>);
}

function RoomPage({ onAdd, agents }: { onAdd: (id: string) => Promise<void>; agents: { id: string; name: string }[] }) {
  const [inRoom, setInRoom] = useState([{ name: "Dev", answersYou: true, id: "dev" }]);
  return <ChatHeader conversation={room} working={false} roster={{ people: [{ name: "Pat", you: true }], agents: inRoom }}
    managerAdd={{ agents, onAdd: async (id) => { await onAdd(id); setInRoom((r) => [...r, { name: id, answersYou: true, id }]); } }} />;
}

describe.each(["en", "zh-CN"] as const)("chat header a11y (%s)", (locale) => {
  it("Stop keeps focus while stopping and refuses a second press; when the turn ends focus goes to the composer", async () => {
    act(() => setLocale(locale));
    const stop = gate<void>();
    const onStop = vi.fn(() => stop.p);
    render(<DmPage onStop={onStop} />);
    press(screen.getByTestId("stop"));
    await waitFor(() => expect(screen.getByTestId("stop")).toHaveAttribute("aria-disabled", "true"));
    expect(screen.getByTestId("stop")).not.toBeDisabled();
    expect(screen.getByTestId("stop")).toHaveTextContent(t("header.stopping"));
    expect(focused()).toBe("stop");
    fireEvent.click(screen.getByTestId("stop"));
    expect(onStop).toHaveBeenCalledTimes(1);
    await act(async () => stop.open());
    await waitFor(() => expect(screen.queryByTestId("stop")).toBeNull());
    expect(focused()).toBe("composer-input");
  });

  it("a turn that ends while focus is elsewhere leaves focus where it is", async () => {
    act(() => setLocale(locale));
    const stop = gate<void>();
    render(<><DmPage onStop={() => stop.p} /><button type="button" data-testid="elsewhere">x</button></>);
    press(screen.getByTestId("stop"));
    screen.getByTestId("elsewhere").focus();
    fireEvent.blur(screen.getByTestId("stop"), { relatedTarget: screen.getByTestId("elsewhere") });
    await act(async () => stop.open());
    await waitFor(() => expect(screen.queryByTestId("stop")).toBeNull());
    expect(focused()).toBe("elsewhere");
  });

  it("manager Add keeps focus while busy and refuses a second press; then focus goes to the next Add, then the summary", async () => {
    act(() => setLocale(locale));
    let add = gate<void>();
    const onAdd = vi.fn(() => add.p);
    render(<RoomPage onAdd={onAdd} agents={[{ id: "qa", name: "QA" }, { id: "ops", name: "Ops" }]} />);
    (screen.getByTestId("member-menu") as HTMLDetailsElement).open = true;
    const first = screen.getAllByTestId("manager-add-agent")[0]!;
    expect(first).toHaveAccessibleName(t("header.add.aria", { name: "QA" }));
    expect(first.getAttribute("aria-label")).toContain(first.textContent!); // WCAG 2.5.3: the name holds the shown "Add"/"添加"
    press(first);
    await waitFor(() => expect(first).toHaveAttribute("aria-disabled", "true"));
    expect(first).not.toBeDisabled();
    expect(first.getAttribute("aria-label")).toContain(first.textContent!); // label in name, busy too
    expect(first.getAttribute("aria-label")).toContain("QA");
    expect(focused()).toBe("manager-add-agent");
    fireEvent.click(first);
    fireEvent.click(screen.getAllByTestId("manager-add-agent")[1]!);
    expect(onAdd).toHaveBeenCalledTimes(1);
    await act(async () => add.open());
    await waitFor(() => expect(screen.getAllByTestId("manager-add-agent")).toHaveLength(1));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("manager-add-agent")));
    expect(screen.getByTestId("manager-add-agent")).toHaveAttribute("data-agent", "ops");
    add = gate<void>();
    press(screen.getByTestId("manager-add-agent"));
    await act(async () => add.open());
    await waitFor(() => expect(screen.queryByTestId("manager-add")).toBeNull());
    await waitFor(() => expect(focused()).toBe("member-stack"));
    // Escape closes the list onto its summary
    const menu = screen.getByTestId("member-menu") as HTMLDetailsElement;
    menu.open = true;
    const row = screen.getAllByTestId("roster-agent")[0]!;
    fireEvent.keyDown(row, { key: "Escape" });
    expect(menu.open).toBe(false);
    expect(focused()).toBe("member-stack");
  });

  it("a refused Add keeps focus on its button and says why", async () => {
    act(() => setLocale(locale));
    render(<RoomPage onAdd={async () => { throw new Error("no"); }} agents={[{ id: "qa", name: "QA" }]} />);
    press(screen.getByTestId("manager-add-agent"));
    expect(await screen.findByTestId("manager-add-error")).toHaveTextContent(t("header.add.failed"));
    expect(screen.getByTestId("manager-add-error")).toHaveAttribute("role", "alert");
    await waitFor(() => expect(screen.getByTestId("manager-add-agent")).not.toHaveAttribute("aria-disabled"));
    expect(focused()).toBe("manager-add-agent");
  });

  it("every member status but idle is said in words; the avatar's dot is decorative", () => {
    act(() => setLocale(locale));
    const members = [{ id: "a", name: "A", status: "working" }, { id: "b", name: "B", status: "idle" }, { id: "c", name: "C", status: "stopped" }, { id: "d", name: "D", status: "unhealthy" }];
    render(<ChatHeader conversation={room} members={members} working={false} />);
    const said = screen.getAllByTestId("member-row").map((r) => within(r).queryByTestId("member-status")?.textContent ?? null);
    expect(said).toEqual([t("header.working"), null, t("dot.stopped"), t("dot.unhealthy")]);
    for (const dot of screen.getAllByTestId("status-dot")) {
      if (dot.closest('[data-testid="avatar"]')) { expect(dot).toHaveAttribute("aria-hidden", "true"); expect(dot).not.toHaveAttribute("role"); }
    }
  });

  it("the purpose line toggles in place and keeps focus; its name holds its text", () => {
    act(() => setLocale(locale));
    const purpose = "发布计划 and launch notes";
    render(<ChatHeader conversation={{ ...room, purpose } as ConversationView} members={[{ id: "a", name: "A", status: "idle" }]} working={false} />);
    const line = screen.getByTestId("room-purpose-line");
    press(line);
    expect(line).toHaveAttribute("aria-expanded", "true");
    expect(focused()).toBe("room-purpose-line");
    expect(line.getAttribute("aria-label")).toContain(purpose);
  });

  it("ClipText: a Chinese text keeps its first 140 characters; More keeps focus and opens it in place", () => {
    act(() => setLocale(locale));
    const zh = `使用 Docker ${"部署和配置服务".repeat(30)}`;
    const cut = clipStart(zh)!;
    expect([...cut]).toHaveLength(CLIP_SHORT);
    render(<><span id="lbl">Deploy</span><ClipText text={zh} labelId="lbl" testid="desc" more="skills.descMore" less="skills.descLess" /></>);
    const more = screen.getByTestId("desc-more");
    expect(screen.getByTestId("desc")).toHaveTextContent(`${cut}…`);
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(more).toHaveAccessibleDescription("Deploy");
    press(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("desc")).toHaveTextContent(zh);
    expect(focused()).toBe("desc-more");
  });
});

describe("clipStart", () => {
  it("cuts English at the last space, never inside an emoji, and leaves a short text whole", () => {
    const en = "word ".repeat(40);
    expect(clipStart(en)).toBe("word ".repeat(28).trimEnd());
    expect(clipStart("short")).toBeUndefined();
    const emoji = `${"x".repeat(CLIP_SHORT - 1)}😀😀`;
    expect(clipStart(emoji)).toBe(`${"x".repeat(CLIP_SHORT - 1)}😀`);
    expect(clipStart("😀".repeat(CLIP_SHORT))).toBeUndefined(); // 140 characters (280 UTF-16 units) is not over
  });
  it("Avatar's status dot is hidden with the picture", () => {
    render(<Avatar name="Ada" status="stopped" />);
    expect(screen.getByTestId("avatar")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("status-dot")).not.toHaveAttribute("role");
  });
});
