// #636 acceptance audit (Q56) [automapal-orcie-fe-2]: one check per Done-when box, web side. The server side (the notice on
// save, the agent's "waiting for owner to clear downloads/<name>", clearing by name) is in
// packages/server/test/browser/d636-audit.test.ts. A box that holds is a plain `it`; a gap would be an `it.fails` with its reason.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { SecurityNotices } from "../../src/SecurityNotices";
import { parseNotices, type NoticeView } from "../../src/notices-d94";

const WEB = join(__dirname, "../..");
const src = (rel: string) => readFileSync(join(WEB, rel), "utf8");
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const dl: NoticeView = { id: 20, action: "browser_download", device: "", createdAt: "2026-12-08T10:00:00.000Z", download: { agentId: "ada", file: "report.pdf" } };
function card(list: NoticeView[][] = [[dl], []]) {
  let i = 0;
  const api = { notices: vi.fn(async () => list[Math.min(i++, list.length - 1)]!), dismissNotice: vi.fn(async () => undefined), sessions: vi.fn(async () => []),
    revokeSession: vi.fn(async () => undefined), browserClearDownloads: vi.fn(async () => undefined) };
  render(<SecurityNotices api={api as never} changes={0} rooms={[]} agents={[{ id: "ada", name: "Ada" }]} lan={false} onCount={() => undefined} onOpenConversation={() => undefined} onSignedOut={() => undefined} />);
  return api;
}

describe("#636 audit", () => {
  it("a: the server's browser.download notice becomes a card naming the agent and file, with one 'Allow agent to read' button", async () => {
    expect(parseNotices({ notices: [{ id: 20, type: "browser.download", agentId: "ada", file: "report.pdf", createdAt: dl.createdAt }] })).toEqual([dl]);
    card([[dl]]);
    expect(await screen.findByTestId("notice-text")).toHaveTextContent("Ada's browser saved downloads/report.pdf from the web.");
    expect(screen.getAllByTestId("notice-allow")).toHaveLength(1);
    expect(screen.getByTestId("notice-allow")).toHaveTextContent("Allow agent to read");
  });

  it("a (zh-CN): the card and its button are in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    card([[dl]]);
    expect(await screen.findByTestId("notice-text")).toHaveTextContent("Ada 的浏览器从网上保存了 downloads/report.pdf");
    expect(screen.getByTestId("notice-allow")).toHaveTextContent("允许智能体读取");
  });

  it("c: the notice can be found: it counts on the Needs bell and shows on Needs > Open; the agent's Downloads has Clear", () => {
    const app = src("src/App.tsx");
    expect(app).toMatch(/needsCount=\{needsCount \+ accessCount \+ noticesCount \+/);
    expect(app).toContain("onNoticesCount={setNoticesCount}");
    expect(src("src/NeedsPage.tsx")).toMatch(/tab === "open" && onNoticesCount \? <SecurityNotices /);
    expect(src("src/browser/DownloadsSection.tsx")).toContain("await api.browserClearDownloads(agentId);");
  });

  it("d: one click clears just that file for that agent and the card goes", async () => {
    const api = card();
    fireEvent.click(await screen.findByTestId("notice-allow"));
    await waitFor(() => expect(screen.queryByTestId("notice")).toBeNull());
    expect(api.browserClearDownloads).toHaveBeenCalledTimes(1);
    expect(api.browserClearDownloads).toHaveBeenCalledWith("ada", "report.pdf");
    expect(api.dismissNotice).not.toHaveBeenCalled();
    expect(src("src/api.ts")).toContain("`/api/agents/${Api.id(agentId)}/browser/downloads/clear`, name === undefined ? {} : { name }");
  });
});
