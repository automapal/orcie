// D140: the Hire form in 简体中文: labels, hints, the "why not yet" line, sizes, the sign-in sentences and the host refusals follow
// the language; the request written for HR stays in English (HR reads it). Author: automapal-orcie-frontend-2.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type ProviderModels } from "../../src/api";
import { HireForm, hostHireErrorText } from "../../src/HireForm";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const prov = (id: string, name: string, signedIn: boolean): ProviderModels => ({ id, name, signedIn, models: ["m1", "m2"], defaultModel: "m1" } as ProviderModels);
const props = { agents: [], takenNames: ["Ada"], onDone: vi.fn(), onSkip: vi.fn(), onCancel: vi.fn() };

describe("D140 Hire in zh-CN", () => {
  it("the form, the why line and the sign-in hint are in Chinese; the request for HR stays English", async () => {
    act(() => setLocale("zh-CN"));
    const onDone = vi.fn();
    render(<HireForm {...props} onDone={onDone} onOpenSettings={() => undefined}
      loadProviders={async () => [prov("claude", "Claude", true), prov("deepseek", "DeepSeek", false)]} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("聘用智能体");
    expect(screen.getByTestId("hire-why")).toHaveTextContent("要写出请求，请先填写名称和职位。或者点“直接和 HR 聊”");
    expect(screen.getByTestId("hire-submit")).toHaveTextContent("给 HR 写请求");
    expect(screen.getByTestId("hire-cancel")).toHaveTextContent("取消");
    expect(screen.getByTestId("hire-name")).toHaveAttribute("placeholder", "例如：小艾");
    expect(screen.getByTestId("hire-size")).toHaveTextContent("标准 · 2 核 CPU，4 GB");
    expect(await screen.findByTestId("hire-ai-signin")).toHaveTextContent("要使用 DeepSeek，请先在设置中登录。");
    expect(screen.getByTestId("hire-ai-deepseek")).toHaveTextContent("请先登录");
    expect(screen.getByTestId("hire-ai-claude")).toHaveTextContent("2 个模型");
    expect(screen.getByTestId("hire-model")).toHaveTextContent("（推荐）");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Ada" } });
    expect(screen.getByTestId("hire-name-error")).toHaveTextContent("已有智能体使用这个名称。");
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Bo" } });
    expect(screen.getByTestId("hire-why")).toHaveTextContent("要写出请求，请先填写职位。");
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Writer" } });
    await waitFor(() => expect(screen.getByTestId("hire-submit")).toBeEnabled());
    fireEvent.click(screen.getByTestId("hire-submit"));
    expect(onDone.mock.calls[0]![0]).toMatch(/^Please hire an agent named Bo\.\nRole: Writer\n/);
    expect(onDone.mock.calls[0]![0]).toContain("Size: Standard · 2 CPUs, 4 GB");
  });
  it("no provider signed in: the sentence keeps its link", async () => {
    act(() => setLocale("zh-CN"));
    render(<HireForm {...props} onOpenSettings={() => undefined} loadProviders={async () => []} />);
    const n = await screen.findByTestId("hire-no-provider");
    expect(n).toHaveTextContent("请先在设置中登录。");
    expect(screen.getByTestId("hire-settings-link")).toHaveTextContent("在设置中登录");
  });
  it("every host refusal has its own Chinese sentence", () => {
    act(() => setLocale("zh-CN"));
    const codes = ["folder_not_absolute", "folder_missing", "folder_outside_home", "folder_is_home", "folder_in_data", "folder_unsafe", "host_agents_unavailable",
      "host_agents_off", "first_owner_only", "host_claude_only", "host_no_container_options", "name_taken", "provider_not_signed_in", "account_not_for_provider"];
    const texts = codes.map((c) => hostHireErrorText(new ApiError(400, c)));
    expect(new Set(texts).size).toBe(codes.length);
    const dflt = hostHireErrorText(new ApiError(400, "zzz"));
    expect(dflt).toBe("聘用没有成功。请再试一次。");
    for (const x of texts) expect(x).not.toBe(dflt);
    for (const x of [...texts, hostHireErrorText(new Error("x"))]) expect(x).toMatch(/[一-鿿]/);
  });
});
