// D140: the agent profile in 简体中文: fields, hints, the manager-written note, the status line and the save refusals follow the
// language. Author: automapal-orcie-frontend-2.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { EditProfileForm } from "../../src/EditProfileForm";
import { profileErrorText } from "../../src/formError";
import { setLocale } from "../../src/i18n";
import { reportedWhen } from "../../src/reportStatus";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const profile = { role: "Writer", description: "", instructions: "", skills: "", startingMemory: "" };
const base = { name: "Ada", profile, onSave: vi.fn(async () => undefined), onCancel: vi.fn() };

describe("D140 agent profile in zh-CN", () => {
  it("title, fields, hints, why-line and the web warning", () => {
    act(() => setLocale("zh-CN"));
    render(<EditProfileForm {...base} />);
    expect(screen.getByTestId("profile-form")).toHaveAttribute("aria-label", "Ada的资料");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Ada的资料");
    expect(screen.getByTestId("profile-role").closest("label")).toHaveTextContent("几个字：它做什么");
    expect(screen.getByTestId("profile-skills")).toHaveAttribute("placeholder", "例如：TypeScript、代码审查、发布说明");
    expect(screen.getByTestId("profile-memory-section")).toHaveTextContent(/初始记忆 （可选）/);
    expect(screen.getByTestId("profile-instructions-section")).toHaveTextContent(/长期指示 （可选，很少需要）/);
    expect(screen.getByTestId("profile-save-why")).toHaveTextContent("还没有任何修改。");
    fireEvent.click(screen.getByTestId("profile-web"));
    expect(screen.getByTestId("web-warning")).toHaveTextContent("这会让 Ada 接入开放的互联网。");
    expect(screen.getByTestId("web-warning")).toHaveTextContent("没有任何过滤");
    expect(screen.getByTestId("web-warning")).toHaveTextContent("不能记忆、读取房间、聘用或创建房间");
    expect(screen.getByTestId("profile-save-why")).toHaveTextContent("请勾选“联网访问”下面的框再保存。");
    expect(screen.getByTestId("form-cancel")).toHaveTextContent("取消");
  });
  it("the manager-written note and the status line", () => {
    act(() => setLocale("zh-CN"));
    render(<EditProfileForm {...base} profileBy={{ role: "p1", skills: "p2" }} personName={(id) => (id === "p1" ? "Mia" : undefined)}
      report={{ text: "working", at: new Date().toISOString() }} onClearReport={async () => undefined} />);
    expect(screen.getByTestId("profile-by")).toHaveTextContent("Mia和一位经理写了这些字段：职位、技能。");
    expect(screen.getByTestId("profile-keep-mine")).toHaveTextContent("保留为我的");
    expect(screen.getByTestId("profile-report-when")).toHaveTextContent("Ada 汇报于刚刚。这是它自己设置的，你并未核实。");
    expect(screen.getByTestId("profile-report-clear")).toHaveTextContent("清除");
  });
  it("save refusals are Chinese; the number follows the language", () => {
    act(() => setLocale("zh-CN"));
    expect(profileErrorText(new ApiError(400, "profile_too_long", "instructions"))).toBe("指示太长了。最多 4,000 个字符。");
    expect(profileErrorText(new ApiError(400, "needs_web"))).toBe("浏览器需要联网访问。请先开启联网访问。");
    expect(profileErrorText(new ApiError(409, "browser_unavailable"))).toBe("这个版本还不能使用浏览器。");
    expect(profileErrorText(new Error("x"))).toBe("无法保存资料。请再试一次。");
    expect(reportedWhen({ text: "x", at: "2026-12-14T10:00:00Z" }, new Date("2026-12-14T10:05:00Z").getTime())).toMatch(/^汇报于/);
  });
});
