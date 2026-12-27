// #257 [automapal-orcie-fe]: two of the three fixes from a zh-CN review of every Settings section (the third, the
// browser cap field's styling, is checked in packages/e2e/tests/p257-zh-settings-review.spec.ts).
// 1. Settings called the same thing 两步登录 / 两步验证码 in some places and 双重验证 (the button and the sidebar) in others.
// 2. Export's "set up two-step" action was an inline link mid-sentence; Skills and Connectors use a plain button below it.
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import zh from "../../src/i18n/zh-CN.json";
import { ExportImportSection } from "../../src/ExportImportSection";
import type { Api } from "../../src/api";

describe("#257 zh-CN Settings review", () => {
  it("Settings strings name two-step 双重验证, never 两步登录 or 两步验证码", () => {
    const keys = ["settings.cloud.lan.codeLead", "settings.cloud.lan.needsTwoStep", "peerShare.err.twoStep", "skills.needs2fa",
      "connectors.needs2fa", "skills.settings.needs2fa", "relaxedChat.needs2fa"];
    const cat = zh as unknown as Record<string, string>;
    for (const k of keys) {
      expect(cat[k], k).toContain("双重验证");
      expect(cat[k], k).not.toMatch(/两步登录|两步验证码/);
    }
    const stray = Object.entries(cat).filter(([k, v]) => !k.startsWith("audit.") && /两步登录|两步验证码/.test(JSON.stringify(v))).map(([k]) => k);
    expect(stray).toEqual([]);
  });

  it("Export's set-up action is a plain button below the note, not a link inside it", () => {
    const onSetUp = vi.fn();
    const api = { agents: vi.fn(async () => []), listExports: vi.fn(async () => []) } as unknown as Api;
    render(<ExportImportSection api={api} onSignedOut={() => undefined} twoFactor={false} onSetUpTwoFactor={onSetUp} />);
    const btn = screen.getByTestId("export-setup-2fa");
    expect(btn.tagName).toBe("BUTTON");
    expect(btn).not.toHaveClass("link");
    expect(screen.getByTestId("export-needs-2fa")).not.toContainElement(btn);
    btn.click();
    expect(onSetUp).toHaveBeenCalledOnce();
  });
});
