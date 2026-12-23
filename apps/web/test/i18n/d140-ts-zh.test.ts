// Lead #46: the words plain .ts files built for the screen, found by d140-ts-guard, in 简体中文. English stays word for word.
// The server's codes and the peer's own name are never translated. Author: automapal-orcie-fe-3.
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError, normalizePeer, versionText } from "../../src/api";
import { browserProblem } from "../../src/browser-status";
import { createErrorText } from "../../src/formError";
import { externalPresence } from "../../src/status";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const NOW = Date.parse("2026-12-18T12:00:00Z");
const peer = (name: unknown) => normalizePeer({ id: "peer1", state: "active", fingerprint: "aaaa bbbb cccc dddd eeee ffff", name });

describe("words from plain .ts files in zh-CN", () => {
  it("are in Chinese", () => {
    act(() => setLocale("zh-CN"));
    expect(createErrorText(new ApiError(409, "name_taken"), "agent")).toBe("这个名称已被另一个智能体使用。请换一个名称。");
    expect(createErrorText(new ApiError(400), "room")).toBe("服务器没有接受这个标题。");
    expect(createErrorText(new Error("x"), "room")).toBe("无法创建房间。请再试一次。");
    expect(browserProblem("no_capacity")).toBe("现在没有空间再开一个浏览器；有空位时它会启动。");
    expect(externalPresence(undefined, NOW, () => "").line).toBe("尚未连接");
    expect(externalPresence("2026-12-18T11:59:30Z", NOW, () => "").line).toBe("已连接");
    expect(externalPresence("2026-12-18T10:00:00Z", NOW, () => "2 小时前").line).toBe("最后在线 2 小时前");
    expect(peer("")?.name).toBe("未命名的 Orcie");
    expect(peer("Acme")?.name).toBe("Acme");
    expect(versionText({ version: "dev", build: "ca34a99" })).toBe("Orcie 开发版本 (ca34a99)");
  });

  it("English is unchanged, word for word", () => {
    expect(createErrorText(new ApiError(409, "agent_limit"), "agent")).toBe("This workspace already has the most agents it allows. Remove one before hiring another.");
    expect(createErrorText(new ApiError(400), "agent")).toBe("The server did not accept that name, provider, CPU or memory. The CPU and memory may be more than this machine can give.");
    expect(createErrorText(new ApiError(404), "room")).toBe("One of the chosen agents was not found.");
    expect(createErrorText(new ApiError(429), "agent")).toBe("Too many agents in the last hour. Try again later.");
    expect(createErrorText(new Error("x"), "agent")).toBe("Could not create the agent. Try again.");
    expect(browserProblem("wrong_profile")).toBe("The browser is off: its security profile isn't loaded on this computer.");
    expect(browserProblem("start_failed")).toBe("The browser didn't start. It will try again next time.");
    expect(browserProblem("running")).toBeUndefined();
    expect(externalPresence("2026-12-18T10:00:00Z", NOW, () => "2h ago")).toEqual({ line: "Last seen 2h ago", dot: "stopped" });
    expect(peer(" ")?.name).toBe("Unnamed Orcie");
    expect(versionText({ version: "dev" })).toBe("Orcie development build");
    expect(versionText({ version: "0.0.53", build: "0d41ba1" })).toBe("Orcie 0.0.53 (0d41ba1)");
  });
});
