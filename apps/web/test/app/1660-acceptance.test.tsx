// #1660 acceptance audit [automapal-orcie-be-3], web half: the three error messages of docs/design/d1660-sessions.md §6 in en
// and zh-CN, against main as it is. A plain `it` is a criterion main meets; each `it.fails` marks a gap, with the reason on the
// line above it. The server half is packages/server/test/signin/1660-acceptance.test.ts.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, classify, type Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";
import { forbiddenText } from "../../src/notEncrypted";
import { noteSignedIn, SignedOut } from "../../src/SignedOut";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); sessionStorage.clear(); });

const DESIGN = {
  en: {
    "session.ended": "Your session has ended. Please sign in again.",
    "session.forbidden": "You don't have permission to see this. Ask the workspace owner.",
    "session.retry": "Can't reach the server. Retrying…",
    "session.signinUnavailable": "Sign-in service unavailable. You stay signed in; retrying…",
  },
  "zh-CN": {
    "session.ended": "登录已过期，请重新登录。",
    "session.forbidden": "你没有权限查看此内容，请联系工作区所有者。",
    "session.retry": "无法连接服务器，正在重试…",
    "session.signinUnavailable": "登录服务暂不可用。你仍保持登录，正在重试…",
  },
} as const;

describe("#1660 acceptance: the three errors in en and zh-CN", () => {
  it("each message is in both catalogs with the design's words, and the three read differently", () => {
    for (const [cat, want] of [[en, DESIGN.en], [zh, DESIGN["zh-CN"]]] as const) {
      for (const [k, v] of Object.entries(want)) expect((cat as Record<string, unknown>)[k], k).toBe(v);
      expect(new Set(Object.values(want)).size).toBe(4);
    }
  });

  it("the client tells the three apart: ended signs out, forbidden_perm stays signed in, unreachable retries", () => {
    const res = (status: number) => new Response(null, { status });
    expect(classify(res(401), { code: "session_expired" })).toEqual({ kind: "signed_out", code: "session_expired" });
    expect(classify(res(401), { code: "signed_out" })).toEqual({ kind: "signed_out", code: "signed_out" });
    expect(classify(res(403), { code: "forbidden_perm", perm: "rooms.read" })).toEqual({ kind: "forbidden", perm: "rooms.read" });
    expect(classify(res(503))).toEqual({ kind: "retry", reason: "network" });
    expect(classify(new TypeError("fetch failed"))).toEqual({ kind: "retry", reason: "network" });
  });

  // Gap: session.ended is never shown; the sign-in page after a session ends says signin.title.ended ("Your sign-in has ended").
  it.fails("the sign-in page after a session ended shows session.ended, in en and zh-CN", async () => {
    const api = { authMethods: vi.fn(async () => ({ google: true })) } as unknown as Api;
    for (const loc of ["en", "zh-CN"] as const) {
      act(() => setLocale(loc));
      noteSignedIn();
      const { unmount } = render(<SignedOut api={api} />);
      expect(screen.getByTestId("signed-out").textContent).toContain(DESIGN[loc]["session.ended"]);
      unmount();
    }
  });

  // Gap: session.forbidden is never shown; forbiddenText (notEncrypted.ts) falls back to settings.lan.forbidden for forbidden_perm.
  it.fails("a 403 forbidden_perm reads session.forbidden, in en and zh-CN", () => {
    for (const loc of ["en", "zh-CN"] as const) {
      act(() => setLocale(loc));
      expect(forbiddenText(new ApiError(403, "forbidden_perm"))).toBe(DESIGN[loc]["session.forbidden"]);
      expect(t("session.forbidden")).toBe(DESIGN[loc]["session.forbidden"]);
    }
  });
});
