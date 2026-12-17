// D143 (#142, lead on af78e973): an owner who skipped two-step signs in over the cloud address with the account alone; passwords
// and admin actions there answer 403 2fa_setup_required. Every shared refusal helper says so plainly, in en and zh-CN.
// Author: automapal-frontend-dev.
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../src/api";
import { setLocale } from "../src/i18n";
import { forbiddenText, tryAgainText, twoStepNeededText } from "../src/notEncrypted";
import { linkErrorText } from "../src/InviteLinks";

afterEach(() => { act(() => setLocale("en")); });
const EN = "Passwords and admin actions need two-step sign-in. To set it up, run sudo orcie 2fa enroll on the server.";

describe("2fa_setup_required on a power or secret route", () => {
  it("says what needs two-step and how to set it up, from every shared helper", () => {
    const e = new ApiError(403, "2fa_setup_required");
    expect(twoStepNeededText(e)).toBe(EN);
    expect(forbiddenText(e)).toBe(EN);
    expect(tryAgainText(e)).toBe(EN);
    expect(linkErrorText(e)).toBe(EN);
    act(() => setLocale("zh-CN"));
    expect(forbiddenText(e)).toBe("密码和管理操作需要双重验证。要设置它，请在服务器上运行 sudo orcie 2fa enroll。");
  });
  it("only for that code on a 403", () => {
    expect(twoStepNeededText(new ApiError(400, "2fa_setup_required"))).toBeUndefined();
    expect(twoStepNeededText(new ApiError(403, "forbidden"))).toBeUndefined();
    expect(forbiddenText(new ApiError(403, "lan_owner_power"))).toContain("home-network address");
  });
});
