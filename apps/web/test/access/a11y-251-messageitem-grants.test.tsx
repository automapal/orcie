// [automapal-orcie-fe] Lead #251: a message's author, time and tainted mark are read in that order, and its buttons say which
// message they act on; each grants checkbox is described by what it grants, and a failed save is tied to its controls. en and zh-CN.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageItem } from "../../src/MessageItem";
import { GrantsPicker, type GrantsState } from "../../src/GrantsPicker";
import { AccessRequests } from "../../src/AccessRequests";
import { ApiError, type Api } from "../../src/api";
import type { MessageView } from "../../src/contract";
import { shortTime } from "../../src/timeline";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); vi.restoreAllMocks(); });

const LOCALES = ["en", "zh-CN"] as const;
const L = {
  en: { who: (t: string) => `Message from Ada at ${t}`, viewer: "Lets them read this room", member: "Lets them read and post in this room", agent: "Lets them message this agent directly" },
  "zh-CN": { who: (t: string) => `Ada 于 ${t} 发送的消息`, viewer: "允许其阅读此房间", member: "允许其在此房间阅读和发言", agent: "允许其直接私信此智能体" },
};

const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "ada", senderName: "Ada", senderRole: "agent", text: `m${seq}`,
  createdAt: new Date(Date.UTC(2026, 11, 3, 10, seq)).toISOString(), attachments: [], ...extra,
} as MessageView);

function post(m: MessageView, showHeader: boolean) {
  return render(<ul><MessageItem message={m} showHeader={showHeader} isOwner focused={false} onOpenThread={() => undefined} /></ul>);
}

describe("MessageItem says whose message each button acts on (lead #251)", () => {
  for (const loc of LOCALES) {
    it(`reply, copy text and copy link are described by author and time (${loc})`, () => {
      act(() => setLocale(loc));
      const m = msg(1);
      post(m, true);
      const want = L[loc].who(shortTime(m.createdAt));
      for (const id of ["open-thread", "copy-text", "copy-link"]) expect(screen.getByTestId(id)).toHaveAccessibleDescription(want);
    });
    it(`a follow-on post reads author and time, then the tainted mark, then the text (${loc})`, () => {
      act(() => setLocale(loc));
      const m = msg(2, { tainted: true });
      const { container } = post(m, false);
      const who = screen.getByTestId("post-who");
      expect(who).toHaveTextContent(L[loc].who(shortTime(m.createdAt)));
      const mark = screen.getByTestId("post-tainted");
      const body = container.querySelector(".post-body")!;
      expect(who.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(mark.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      // The gutter's visual time is not read a second time.
      expect(container.querySelector(".post-hover-time")).toHaveAttribute("aria-hidden", "true");
      expect(screen.getByTestId("copy-link")).toHaveAccessibleDescription(L[loc].who(shortTime(m.createdAt)));
    });
  }
});

describe("GrantsPicker describes each box by what it grants (lead #251)", () => {
  const rooms = [{ id: "room1", title: "Team" }];
  const agents = [{ id: "a1", name: "Bo" }];
  for (const loc of LOCALES) {
    for (const choice of ["viewer", "member"] as const) {
      it(`room and agent boxes as ${choice} (${loc})`, () => {
        act(() => setLocale(loc));
        const state: GrantsState = { choice, rooms: new Set(), agents: new Set() };
        render(<GrantsPicker name="t" rooms={rooms} agents={agents} state={state} onChange={() => undefined} />);
        const room = screen.getByTestId("access-room");
        expect(room).toHaveAccessibleName("Team");
        expect(room).toHaveAccessibleDescription(L[loc][choice]);
        const agent = screen.getByTestId("access-agent");
        expect(agent).toHaveAccessibleName("Bo");
        expect(agent).toHaveAccessibleDescription(L[loc].agent);
      });
    }
  }
});

describe("A failed approval is announced and tied to its controls (lead #251)", () => {
  const when = (ms: number) => new Date(Date.now() + ms).toISOString();
  const row = { id: "p_ann", displayName: "Ann Lee", email: "ann@example.test", requestedAt: when(-3_600_000), expiresAt: when(13 * 86_400_000) };
  for (const loc of LOCALES) {
    it(`approve refused (${loc})`, async () => {
      act(() => setLocale(loc));
      const api = { accessRequests: vi.fn(async () => ({ requests: [row], full: false })), approveAccess: vi.fn(async () => { throw new ApiError(400, "bad_grants"); }) };
      render(<AccessRequests api={api as unknown as Api} rooms={[{ id: "room1", title: "Team" }]} changes={0} onCount={() => undefined} onSignedOut={() => undefined} />);
      fireEvent.click(await screen.findByTestId("access-approve"));
      fireEvent.click(screen.getByTestId("access-approve-confirm"));
      const err = await screen.findByTestId("access-card-error");
      expect(err).toHaveAttribute("role", "alert");
      const text = err.textContent!;
      expect(text).not.toBe("");
      const card = screen.getByTestId("access-card");
      await waitFor(() => expect(within(card).getByTestId("access-approve-confirm")).toHaveAccessibleDescription(text));
      expect(within(card).getByTestId("access-room")).toHaveAccessibleDescription(`${L[loc].viewer} ${text}`);
      expect(within(card).getByTestId("access-role-viewer")).toHaveAccessibleDescription(text);
    });
  }
});
