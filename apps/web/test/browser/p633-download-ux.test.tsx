// #633 walk fixes: an approval's expiry reads as time to come, the big-download Audit kinds have words, Audit shows
// download sizes in MB, the cap hint is gone once the owner was asked, and the Settings hint says a new cap applies
// right away. English and 简体中文. Author: automapal-orcie-fe-2.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale, t } from "../../src/i18n";
import { auditWords, capHint, detailParts } from "../../src/AuditPage";
import { NeedsPage } from "../../src/NeedsPage";
import { normalizeRequests, type Api } from "../../src/api";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const text = (kind: string, detail: string) => detailParts(kind, detail).map((p) => p.text).join("");

describe("#633 fix 1: Needs you shows an approval's expiry as time to come", () => {
  const needs = (expiresAt: string) => {
    const requests = vi.fn(async () => ({ requests: normalizeRequests([{ id: 4, agentId: "ada", conversationId: "dm-ada", kind: "approval", state: "open",
      urgency: "normal", title: "Allow big.zip (3.0 MB) from example.com?", action: "download https://example.com/big.zip",
      createdAt: new Date().toISOString(), expiresAt }]), openCount: 1 }));
    render(<NeedsPage api={{ promises: async () => [], requests } as unknown as Api} agents={[{ id: "ada", name: "Ada" }]} changes={0}
      onOpenConversation={() => undefined} onSignedOut={() => undefined} onCount={() => undefined} />);
  };
  it("in English", async () => {
    needs(new Date(Date.now() + 3 * 86_400_000).toISOString());
    const card = await screen.findByTestId("request-card");
    expect(card).toHaveTextContent("Expires in 3 days");
    expect(card).not.toHaveTextContent("Expires just now");
  });
  it("in 简体中文", async () => {
    act(() => setLocale("zh-CN"));
    needs(new Date(Date.now() + 5 * 3_600_000).toISOString());
    expect(await screen.findByTestId("request-card")).toHaveTextContent("5 小时后过期");
  });
});

describe("#633 fix 2: the big-download Audit kinds read in words", () => {
  it("in English and 简体中文", () => {
    expect(auditWords("browser.download_asked")).toBe("Owner asked to allow a big download");
    expect(auditWords("browser.download_allowed")).toBe("Big download allowed");
    expect(auditWords("browser.download_allowance_used")).toBe("Download allowance used");
    act(() => setLocale("zh-CN"));
    expect(auditWords("browser.download_asked")).toBe("已请所有者允许大文件下载");
    expect(auditWords("browser.download_allowed")).toBe("已允许大文件下载");
    expect(auditWords("browser.download_allowance_used")).toBe("下载许可已使用");
  });
});

describe("#633 fix 3: Audit shows download sizes, not raw bytes", () => {
  it("asked, allowed and saved", () => {
    expect(text("browser.download_asked", "#3 3145728 bytes from storage.googleapis.com")).toBe("#3 3.0 MB from storage.googleapis.com");
    expect(text("browser.download_allowed", "#3 3145728 bytes from storage.googleapis.com, up to 16384 MB")).toBe("#3 3.0 MB from storage.googleapis.com, up to 16384 MB");
    expect(text("browser.download_saved", "\"a.zip\" (file name chosen by the web page) 3145728")).toBe("\"a.zip\" (file name chosen by the web page) 3.0 MB");
    expect(text("browser.download_saved", "\"a.txt\" (file name chosen by the web page) 12")).toBe("\"a.txt\" (file name chosen by the web page) 12 bytes");
  });
  it("leaves a file name with digits and other kinds alone", () => {
    expect(text("browser.download_saved", "\"2048 bytes 99.txt\" (file name chosen by the web page) 2048")).toBe("\"2048 bytes 99.txt\" (file name chosen by the web page) 2.0 KB");
    expect(text("browser.download_refused", "\"5 bytes.bin\" (file name chosen by the web page): the disk is full")).toBe("\"5 bytes.bin\" (file name chosen by the web page): the disk is full");
    expect(text("agent.created", "3145728 bytes")).toBe("3145728 bytes");
  });
  it("in 简体中文", () => {
    act(() => setLocale("zh-CN"));
    expect(text("browser.download_saved", "\"a.txt\" (file name chosen by the web page) 12")).toBe("\"a.txt\" (file name chosen by the web page) 12 字节");
  });
});

describe("#633 fix 4: no cap hint once the owner was asked about the file", () => {
  it("hint for a plain cap refusal, none for an asked one", () => {
    expect(capHint("browser.download_refused", "\"big.iso\" (file name chosen by the web page): over the 100 MB per-file cap; ask the owner to raise it in Settings > Browser (up to 10240 MB)")).toBeDefined();
    expect(capHint("browser.download_refused", "\"big.iso\" (file name chosen by the web page): over the 1 MB per-file cap; the owner was asked to allow this one file. Once they approve, download it again from the same URL")).toBeUndefined();
  });
});

describe("#633 fix 5: Settings says an open browser uses a new cap right away", () => {
  it("in English and 简体中文", () => {
    expect(t("settings.browser.capHint", { max: 100 })).toBe("From 1 to 100 MB, for every agent. A browser that is already open uses the new cap right away.");
    act(() => setLocale("zh-CN"));
    expect(t("settings.browser.capHint", { max: 100 })).toBe("1 到 100 MB，适用于所有智能体。已打开的浏览器会立即使用新上限。");
  });
});
