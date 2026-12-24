// The browser sidecar's managed Chromium policy (packages/browser/chromium-policy.json, copied to
// /etc/chromium/policies/managed/ in the image). A managed policy beats anything in the persistent profile, so an old
// profile can't turn these back on. Password saving and autofill stay off: after a vault_fill, a reload of the same page
// must not get the value back from Chromium (the filled-page window in fillguard ends with that document, D67/D77).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const policy = JSON.parse(readFileSync(new URL("../../../browser/chromium-policy.json", import.meta.url), "utf8")) as Record<string, unknown>;
const dockerfile = readFileSync(new URL("../../../browser/Dockerfile", import.meta.url), "utf8");

describe("the sidecar's managed Chromium policy", () => {
  it("turns off password saving and every kind of autofill, and no longer blocks downloads (#568: the sidecar caps them)", () => {
    expect(policy).toMatchObject({
      PasswordManagerEnabled: false,
      AutofillAddressEnabled: false,
      AutofillCreditCardEnabled: false,
      PasswordLeakDetectionEnabled: false,
    });
  });
  it("points the default download folder at the capped staging dir, with no prompt", () => {
    expect(policy).toMatchObject({ DownloadDirectory: "/browser/saved/.part", PromptForDownloadLocation: false });
  });
  it("does not set DownloadRestrictions, which would block the downloads the sidecar now allows", () => {
    expect(policy).not.toHaveProperty("DownloadRestrictions");
  });
  it("is installed as a managed policy in the image", () => {
    expect(dockerfile).toMatch(/COPY packages\/browser\/chromium-policy\.json \/etc\/chromium\/policies\/managed\/orcie\.json/);
  });
});
