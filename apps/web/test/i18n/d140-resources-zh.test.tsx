// D140: Resources and model in 简体中文. Author: automapal-orcie-frontend-2 (#189).
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/api";
import { modelLabel, ResourcesDialog, resourcesErrorText } from "../../src/ResourcesDialog";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const host = { cpus: 8, memoryMb: 16384, cpusMin: 1, cpusMax: 8, memoryMinMb: 1024, memoryMaxMb: 12288, presets: [{ label: "Small", cpus: 1, memoryMb: 2048 }] };

describe("D140 Resources and model in zh-CN", () => {
  it("title, rows, presets, host line and disk", async () => {
    act(() => setLocale("zh-CN"));
    render(<ResourcesDialog name="Ada" current={{ cpus: 1, memoryMb: 2048, model: "sonnet", diskGb: 10, diskUsedGb: 3 }} onSave={vi.fn()} onClose={() => undefined}
      load={async () => ({ host, models: ["sonnet", "opus"] })} />);
    expect(await screen.findByTestId("resources-host")).toHaveTextContent("Docker 有 8 核 CPU 和 16 GB 内存。单个智能体最多可用 12 GB");
    expect(screen.getByRole("dialog")).toHaveTextContent("资源和模型：Ada");
    expect(screen.getByTestId("resources-preset")).toHaveTextContent("小：1 核 CPU，2 GB");
    expect(screen.getByTestId("resources-model")).toHaveTextContent("Sonnet 5.5：均衡（当前）");
    expect(screen.getByTestId("resources-disk-used")).toHaveTextContent("已用 3 / 10 GB");
    expect(screen.getByTestId("resources-disk")).toHaveTextContent("文件磁盘");
    expect(screen.getByTestId("resources-save")).toHaveTextContent("保存");
    expect(screen.getByTestId("resources-cancel")).toHaveTextContent("取消");
  });
  it("the load error keeps the model picker and says so in Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<ResourcesDialog name="Ada" current={{ cpus: 1, memoryMb: 2048, model: "sonnet" }} onSave={vi.fn()} onClose={() => undefined}
      load={async () => ({ host: undefined, models: ["sonnet"] })} />);
    expect(await screen.findByTestId("resources-load-error")).toHaveTextContent("请确认 Docker 正在运行");
    expect(screen.getByTestId("resources-model")).toBeInTheDocument();
  });
  it("every refusal and model name is Chinese", () => {
    act(() => setLocale("zh-CN"));
    const codes = ["limits_failed", "model_not_supported", "model_not_for_provider", "provider_via_resources", "provider_switch_running", "provider_not_signed_in", "account_not_for_provider", "disk_too_small",
      "disk_shrink_needs_stop", "disk_resize_running", "disk_resize_failed", "no_disk", "bad_resources"];
    const texts = codes.map((c) => resourcesErrorText(new ApiError(400, c)));
    expect(new Set(texts).size).toBe(codes.length);
    for (const x of [...texts, resourcesErrorText(new Error("x")), resourcesErrorText(new ApiError(404, "x"))]) expect(x).toMatch(/[一-鿿]/);
    expect([modelLabel("sonnet"), modelLabel("opus"), modelLabel("haiku"), modelLabel("gpt-5.5"), modelLabel("deepseek-flash")]).toEqual(["Sonnet 5.5：均衡", "Opus 5.5：最强，最慢", "Haiku 5.5：最快，最轻", "GPT-5.5", "deepseek-flash"]);
  });
});
