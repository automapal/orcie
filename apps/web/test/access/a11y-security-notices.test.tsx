// #212 [automapal-orcie-frontend]: the Needs-you security notices by keyboard. A card that is answered takes its button with it,
// so focus moves on to the next card (or the one before, or the "signed out" line); each card's same-named buttons say which
// notice they answer, and the error once one failed; the section is named by its visible heading.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { setLocale } from "../../src/i18n";
import type { NoticeView } from "../../src/notices-d94";
import { NOTICE_TEXT, SecurityNotices } from "../../src/SecurityNotices";

const PHONE = "phonesession0000000001";
const HERE = "thissession00000000001";
const at = "2026-12-08T10:00:00.000Z";
const a: NoticeView = { id: 1, action: "vault_used", device: "Safari on iPhone", deviceId: PHONE, createdAt: at };
const b: NoticeView = { id: 2, action: "invite_created", device: "Firefox", createdAt: at };
const c: NoticeView = { id: 3, action: "browser_download", device: "", createdAt: at, download: { agentId: "ada", file: "r.pdf" } };

function mount(list: NoticeView[], over: Record<string, unknown> = {}) {
  let shown = list;
  const api = {
    notices: vi.fn(async () => shown),
    dismissNotice: vi.fn(async (id: number) => { shown = shown.filter((n) => n.id !== id); }),
    sessions: vi.fn(async () => [{ id: PHONE, current: false }, { id: HERE, current: true }] as never),
    revokeSession: vi.fn(async () => undefined),
    browserClearDownloads: vi.fn(async (_a: string, name?: string) => { shown = shown.filter((n) => n.download?.file !== name); }),
    ...over,
  };
  render(<div data-testid="needs-panel" tabIndex={0}><SecurityNotices api={api} changes={0} rooms={[]} agents={[{ id: "ada", name: "Ada" }]} onCount={() => undefined} onOpenConversation={() => undefined} onSignedOut={() => undefined} /></div>);
  return api;
}
const card = (id: number) => screen.getAllByTestId("notice").find((e) => e.dataset["id"] === String(id))!;
const inCard = (id: number, testid: string) => card(id).querySelector<HTMLElement>(`[data-testid="${testid}"]`)!;
const focusedAt = () => {
  const e = document.activeElement as HTMLElement;
  return `${e.dataset["testid"]}${e.closest("[data-id]") ? "@" + e.closest<HTMLElement>("[data-id]")!.dataset["id"] : ""}`;
};

afterEach(() => act(() => setLocale("en")));

describe("#212 security notices by keyboard", () => {
  it("Dismiss moves focus to the next card's first control, then to the card before when it was the last", async () => {
    mount([a, b, c]);
    await screen.findAllByTestId("notice");
    await waitFor(() => expect(inCard(1, "notice-sign-out")).toBeInTheDocument());
    inCard(1, "notice-dismiss").focus();
    fireEvent.click(inCard(1, "notice-dismiss"));
    await waitFor(() => expect(screen.getAllByTestId("notice")).toHaveLength(2));
    await waitFor(() => expect(focusedAt()).toBe("notice-dismiss@2"));
    // The last card: focus goes to the one before.
    inCard(3, "notice-allow").focus();
    fireEvent.click(inCard(3, "notice-allow"));
    await waitFor(() => expect(screen.getAllByTestId("notice")).toHaveLength(1));
    await waitFor(() => expect(focusedAt()).toBe("notice-dismiss@2"));
  });

  it("the last notice gone: focus goes to the 'signed out' line, or to the panel when there is none", async () => {
    mount([a]);
    await waitFor(() => expect(screen.getByTestId("notice-sign-out")).toBeInTheDocument());
    screen.getByTestId("notice-sign-out").focus();
    fireEvent.click(screen.getByTestId("notice-sign-out"));
    await waitFor(() => expect(screen.queryByTestId("notice")).toBeNull());
    expect(screen.getByTestId("notices-done").parentElement).toHaveAttribute("role", "status");
    await waitFor(() => expect(focusedAt()).toBe("notices-done"));
  });

  it("with nothing left and nothing to say, focus goes to the Needs panel, not the top of the page", async () => {
    mount([b]);
    const dismiss = await screen.findByTestId("notice-dismiss");
    dismiss.focus(); fireEvent.click(dismiss);
    await waitFor(() => expect(screen.queryByTestId("notices")).toBeNull());
    await waitFor(() => expect(focusedAt()).toBe("needs-panel"));
  });

  it("focus the owner moved elsewhere is left alone", async () => {
    const api = mount([a, b]);
    let release!: () => void;
    api.dismissNotice.mockImplementationOnce(() => new Promise<void>((r) => { release = r; }));
    const dismiss = await screen.findAllByTestId("notice-dismiss");
    dismiss[0]!.focus(); fireEvent.click(dismiss[0]!);
    screen.getByTestId("needs-panel").focus();
    await act(async () => { release(); });
    await waitFor(() => expect(focusedAt()).toBe("needs-panel"));
  });

  it("each button says which notice it answers, and the error once it failed; the section is named by its heading", async () => {
    mount([a, b], { dismissNotice: vi.fn(async () => { throw new ApiError(500, "internal"); }) });
    await screen.findAllByTestId("notice");
    expect(screen.getByTestId("notices")).toHaveAccessibleName(NOTICE_TEXT.heading);
    const dismiss = inCard(2, "notice-dismiss");
    expect(dismiss).toHaveAccessibleDescription(inCard(2, "notice-text").textContent!);
    expect(inCard(1, "notice-dismiss")).toHaveAccessibleDescription(inCard(1, "notice-text").textContent!);
    dismiss.focus(); fireEvent.click(dismiss);
    await waitFor(() => expect(inCard(2, "notice-error")).toBeInTheDocument());
    expect(dismiss).toHaveAccessibleDescription(`${inCard(2, "notice-text").textContent} ${NOTICE_TEXT.failed}`);
    await waitFor(() => expect(document.activeElement).toBe(dismiss)); // back on it, enabled again
    expect(inCard(1, "notice-dismiss")).not.toHaveAccessibleDescription(new RegExp(NOTICE_TEXT.failed));
  });

  it("zh-CN: the heading names the section, and the download card's Allow says which file", async () => {
    act(() => setLocale("zh-CN"));
    mount([c]);
    const allow = await screen.findByTestId("notice-allow");
    expect(screen.getByTestId("notices")).toHaveAccessibleName("安全提醒");
    expect(allow).toHaveAccessibleName("允许智能体读取");
    expect(allow).toHaveAccessibleDescription(/r\.pdf/);
  });
});
