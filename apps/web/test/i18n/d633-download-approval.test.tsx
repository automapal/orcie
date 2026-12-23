// #633 item 6: the big-download approval reads in the owner's language from the server's facts (name, bytes, host, caps), with the
// address from the approval's action; a request without them, or with bad ones, keeps its own title and body. [automapal-orcie-fe-2]
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { NeedsPage } from "../../src/NeedsPage";
import { normalizeRequests, requestDownloadOf, type Api } from "../../src/api";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const URL_ = "https://mirror.example/big.iso";
const TITLE = "Allow big.iso (3.0 MB) from mirror.example?";
const BODY = "server English body";
const facts = (over: Record<string, unknown> = {}) => ({ name: "big.iso", bytes: 3 * 1024 * 1024, host: "mirror.example", capMb: 1, limitMb: 16384, ...over });
const req = (over: Record<string, unknown> = {}) => ({
  id: 9, agentId: "cy", conversationId: "dm-cy", kind: "approval", state: "open", urgency: "normal", title: TITLE, body: BODY,
  action: `download ${URL_}`, createdAt: "2026-12-04T10:00:00Z", download: facts(), ...over,
});
async function card(r: Record<string, unknown>) {
  const requests = vi.fn(async () => ({ requests: normalizeRequests([r]), openCount: 1 }));
  render(<NeedsPage api={{ promises: async () => [], requests } as unknown as Api} agents={[{ id: "cy", name: "Cy" }]} changes={0} onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} />);
  await screen.findByTestId("request-card");
  return { title: screen.getByTestId("request-title").textContent, body: screen.getByTestId("request-body").textContent };
}

describe("#633 the big-download approval in the owner's language", () => {
  it("English, with a size", async () => {
    expect(await card(req())).toEqual({
      title: TITLE,
      body: `Cy's browser downloaded a file over the 1 MB per-file cap. Approve to let this one file from ${URL_} through, up to 16384 MB (the browser disk); it still counts against the agent's storage quota. The file name and address come from the web page.`,
    });
  });
  it("English, size unknown", async () => {
    expect((await card(req({ download: facts({ bytes: undefined }) }))).title).toBe("Allow big.iso (size unknown) from mirror.example?");
  });
  it("Chinese, with a size; keeps the web-page warning", async () => {
    act(() => setLocale("zh-CN"));
    const c = await card(req());
    expect(c.title).toBe("允许下载来自 mirror.example 的 big.iso（3.0 MB）吗？");
    expect(c.body).toContain(`来自 ${URL_} 的这一个文件`);
    expect(c.body).toContain("Cy 的浏览器"); expect(c.body).toContain("1 MB"); expect(c.body).toContain("16384 MB");
    expect(c.body).toContain("文件名和地址来自网页");
  });
  it("Chinese, size unknown", async () => {
    act(() => setLocale("zh-CN"));
    expect((await card(req({ download: facts({ bytes: undefined }) }))).title).toBe("允许下载来自 mirror.example 的 big.iso（大小未知）吗？");
  });
  it("the page's name and host are plain text, and braces in them are not filled", async () => {
    act(() => setLocale("zh-CN"));
    await card(req({ download: facts({ name: "<img src=x onerror=alert(1)>{host}", host: "{name}.example" }) }));
    const t = screen.getByTestId("request-title");
    expect(t.querySelector("img")).toBeNull();
    expect(t.textContent).toBe("允许下载来自 {name}.example 的 <img src=x onerror=alert(1)>{host}（3.0 MB）吗？");
  });
  it("a long address (the server asks only for actions up to 500 characters) is shown whole", async () => {
    const long = `https://x.example/${"a".repeat(470)}`;
    const c = await card(req({ action: `download ${long}` }));
    expect(c.body).toContain(`from ${long} through`);
  });
  it("falls back to the title and body when the facts are missing or invalid, or the request is not an approval", async () => {
    for (const bad of [undefined, null, "x", facts({ name: "" }), facts({ host: 3 }), facts({ bytes: -1 }), facts({ bytes: 1.5 }), facts({ capMb: 0 }), facts({ limitMb: "16384" }), facts({ name: "n".repeat(65) })]) {
      expect(requestDownloadOf(bad)).toBeUndefined();
      expect(normalizeRequests([req({ download: bad })])[0]!.download).toBeUndefined();
    }
    expect(normalizeRequests([req({ kind: "decision", options: ["A", "B"] })])[0]!.download).toBeUndefined();
    act(() => setLocale("zh-CN"));
    expect(await card(req({ download: facts({ capMb: -1 }) }))).toEqual({ title: TITLE, body: BODY });
  });
});
