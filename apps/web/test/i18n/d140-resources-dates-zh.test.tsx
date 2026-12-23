// zh-CN sweep (lead #29): two English leftovers on Chinese screens. The DM header's size line ("1 CPU, 2 GB memory") came
// from agentInfo.ts, which the D140 guard doesn't scan, and the limits dialog's reset time used the browser's language, not
// Orcie's ("Sat 12:00 AM"). Both now follow the chosen language; English stays word for word. Author: automapal-orcie-fe-3.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { formatResources } from "../../src/agentInfo";
import { LimitsDialog } from "../../src/LimitsDialog";
import { normalizeLimits } from "../../src/api";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });
const view = () => normalizeLimits({ agentId: "ada", autonomy: "supervised", paused: false, dailyTokens: null, dailyActions: null, effectiveDailyTokens: 5_000_000, effectiveDailyActions: 1000, usedTokens: 0, usedActions: 0, resetsAt: "2026-12-05T00:00:00.000Z" })!;

describe("resources line and limits reset time follow Orcie's language", () => {
  it("the DM header's size line is in Chinese", () => {
    act(() => setLocale("zh-CN"));
    expect(formatResources({ cpus: 1, memoryMb: 2048 })).toBe("1 个 CPU，2 GB 内存");
    expect(formatResources({ cpus: 4, memoryMb: 512, diskGb: 20 })).toBe("4 个 CPU，512 MB 内存，20 GB 磁盘");
    expect(formatResources({ cpus: 2, memoryMb: 4096, diskGb: 20, diskUsedGb: 3.25 })).toBe("2 个 CPU，4 GB 内存，已用 3.3 / 20 GB 磁盘");
  });

  it("the limits dialog's reset time is written the Chinese way", async () => {
    act(() => setLocale("zh-CN"));
    render(<LimitsDialog name="Ada" load={async () => view()} onSave={async () => view()} onPause={async () => view()} onClose={() => undefined} />);
    const state = await screen.findByTestId("limits-state");
    expect(state.textContent).toMatch(/周[一二三四五六日]/);
    expect(state.textContent).not.toMatch(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b|\b[AP]M\b/);
  });

  it("English is unchanged, word for word", async () => {
    expect(formatResources({ cpus: 1, memoryMb: 2048 })).toBe("1 CPU, 2 GB memory");
    expect(formatResources({ cpus: 2, memoryMb: 1536, diskGb: 20, diskUsedGb: 3.25 })).toBe("2 CPUs, 1.5 GB memory, 3.3 of 20 GB disk used");
    expect(formatResources({ cpus: 1, memoryMb: 2048, diskGb: 20 })).toBe("1 CPU, 2 GB memory, 20 GB disk");
    render(<LimitsDialog name="Ada" load={async () => view()} onSave={async () => view()} onPause={async () => view()} onClose={() => undefined} />);
    expect((await screen.findByTestId("limits-state")).textContent).toMatch(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/);
  });
});
