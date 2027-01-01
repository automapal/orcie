// #301 acceptance audit (Q73) [automapal-orcie-fe-3]: one test per Done-when item of D99 "Unlink this Orcie", against main as it
// is. A plain `it` is an item main meets; an `it.fails` marks a gap, with the reason on the line above it. Criteria 1–3 render
// Settings → Automapal cloud in en and zh-CN. Criteria 4–8 are the server and cloud wants, read from their sources and from the
// tests that drive them end to end (c1-instance.test.ts for the server, names.test.ts and web.test.ts for the cloud).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloudStatus } from "../../src/api";
import { CloudSection } from "../../src/CloudSection";
import { NAME_DOMAIN } from "../../src/contract";
import { setLocale, t } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

afterEach(() => { cleanup(); act(() => setLocale("en")); });

const ROOT = resolve(__dirname, "../../../..");
const src = (p: string) => readFileSync(resolve(ROOT, p), "utf8");
const LINKED: CloudStatus = { offered: true, registered: true, signInReady: true, nameState: "active", name: "ann", address: `https://ann.${NAME_DOMAIN}`, tunnel: "on" };
const UNLINKED: CloudStatus = { offered: true, registered: false, signInReady: false };
const D99_ASK = "Unlink this Orcie? Your public address stops working, and your name is held for this Google account under the usual rules.";

function shown(states: CloudStatus[]) {
  let i = 0;
  const cloudDisconnect = vi.fn(async () => ({ cloud: "deleted" as const }));
  const api = { cloudStatus: vi.fn(async () => states[Math.min(i++, states.length - 1)]!), cloudRegister: vi.fn(), cloudClaimName: vi.fn(), cloudDisconnect };
  render(<CloudSection api={api} onSignedOut={() => undefined} pollMs={0} />);
  return { cloudDisconnect };
}
/** The body of the server's `cloudDisconnect`, from its declaration to the function after it. */
const disconnectBody = () => {
  const s = src("packages/server/src/adapters/http/server.ts");
  const from = s.indexOf("const cloudDisconnect = async");
  const to = s.indexOf("let c1DelReason", from);
  expect([from > 0, to > from]).toEqual([true, true]);
  return s.slice(from, to);
};

describe.each(["en", "zh-CN"] as const)("#301 audit: Settings → Automapal cloud (%s)", (locale) => {
  const use = () => act(() => setLocale(locale));

  it("1. when linked there is an Unlink button; when not linked there is none", async () => {
    use();
    shown([LINKED]);
    expect(await screen.findByTestId("cloud-disconnect")).toHaveTextContent(t("settings.cloud.disconnect.open"));
    cleanup();
    shown([UNLINKED]);
    await screen.findByTestId("cloud-connect");
    expect(screen.queryByTestId("cloud-disconnect")).toBeNull();
  });

  it("2. it asks first with D99's text in an alert dialog; Cancel unlinks nothing, Unlink unlinks once", async () => {
    use();
    const { cloudDisconnect } = shown([LINKED, UNLINKED]);
    fireEvent.click(await screen.findByTestId("cloud-disconnect"));
    const box = screen.getByTestId("cloud-disconnect-confirm");
    expect(box).toHaveAttribute("role", "alertdialog");
    expect(box).toHaveAccessibleName(t("settings.cloud.disconnect.aria"));
    expect(box).toHaveAccessibleDescription(t("settings.cloud.disconnect.stops"));
    expect(box).toHaveTextContent(`${t("settings.cloud.disconnect.title")}${t("settings.cloud.disconnect.stops")}`);
    fireEvent.click(screen.getByTestId("cloud-disconnect-cancel"));
    await waitFor(() => expect(screen.getByTestId("cloud-disconnect")).toHaveFocus());
    expect(cloudDisconnect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("cloud-disconnect"));
    fireEvent.click(screen.getByTestId("cloud-disconnect-yes"));
    expect(await screen.findByTestId("cloud-disconnected")).toHaveTextContent(t("settings.cloud.disconnected"));
    expect(cloudDisconnect).toHaveBeenCalledTimes(1);
    // D99's words, as amended by the lead on 2026-12-18 (#301): "You can then link any Google account." waits for the rebind.
    expect(`${en["settings.cloud.disconnect.title"]} ${en["settings.cloud.disconnect.stops"]}`).toBe(D99_ASK);
    expect(src("docs/ARCHITECTURE.md")).toContain(`**Unlink:** "${D99_ASK}" (Lead, 2026-12-18, #301: the sentence "You can then link any Google account." is out`);
  });

  it("3. every #301 string has its own text in both languages", () => {
    use();
    const keys = ["disconnect.aria", "disconnect.title", "disconnect.stops", "disconnect.signedOut", "disconnecting", "disconnect", "disconnect.open", "disconnected"].map((k) => `settings.cloud.${k}`);
    for (const k of keys) {
      const e = (en as unknown as Record<string, string>)[k], z = (zh as unknown as Record<string, string>)[k];
      expect([k, typeof e, typeof z]).toEqual([k, "string", "string"]);
      expect([k, z === e, /[一-鿿]/.test(z!)]).toEqual([k, false, true]);
      expect(t(k as Parameters<typeof t>[0])).toBe(locale === "en" ? e : z);
    }
  });
});

describe("#301 audit: the server's unlink route and the cloud's signed delete", () => {
  it("4. DELETE /api/cloud is an owner route (CSRF, second factor) that records cloud_unlinked only when it worked, with tests for each", () => {
    const server = src("packages/server/src/adapters/http/server.ts");
    const route = server.slice(server.indexOf('case "DELETE /api/cloud": {'), server.indexOf('case "POST /api/cloud/name": {'));
    expect(route).toMatch(/const r = await cloudDisconnect\(\);\s*if \(r\.status === 200\) recordSensitive\(session!, "cloud_unlinked"\);/);
    expect(src("packages/server/src/domain/sensitive.ts")).toMatch(/SENSITIVE_ACTIONS[^\n]*"cloud_unlinked"/);
    const test = src("packages/server/test/cloud/c1-instance.test.ts");
    for (const name of [
      "D99 unlink is a sensitive action: recorded as cloud_unlinked; a refused one records nothing",
      "D99 unlink from a new device raises the Needs-you notice 'cloud_unlinked'",
      "D99 unlink: second factor set up but not passed is refused with 2fa_required; nothing is unlinked",
      "D99 unlink is owner only: a person signed in is refused and nothing is unlinked",
    ]) expect(test).toContain(name);
    // The CSRF refusal is in the first of those: no x-csrf-token is a 403 and nothing is recorded.
    expect(test).toContain("expect((await disconnect(o, { csrf: false })).status).toBe(403);");
  });

  it("5. the tunnel stops and the LAN certificate goes before the cloud is asked to delete (and hold) the name; a test locks the order", () => {
    const body = disconnectBody();
    const reset = body.indexOf("c1Reset();"), cert = body.indexOf("c1CertForget();"), del = body.indexOf("await c1Deregister()");
    expect([reset > 0, cert > reset, del > cert]).toEqual([true, true, true]);
    expect(src("packages/server/src/adapters/http/server.ts")).toMatch(/const c1CertForget = \(\): void => \{[^\n]*lanTlsOrderer\?\.forget\(\)/);
    expect(src("packages/server/src/adapters/lan-tls-order.ts")).toContain("the server was unlinked: its certificate and key go");
    expect(src("packages/server/test/cloud/c1-instance.test.ts")).toContain("D99 unlink: the tunnel closes before the cloud is asked to delete (and hold) the name, even when the cloud never answers");
  });

  it("6. D98 pins survive an unlink: the disconnect never touches the pairing store", () => {
    expect(disconnectBody()).not.toMatch(/pairing/i);
  });

  it("7. the cloud's delete is instance-signed and leaves the name held for the key and its Google account, with tests", () => {
    const names = src("packages/cloud/src/names.ts");
    const del = names.slice(names.indexOf("deleteInstance(raw: Buffer, sigHeader: unknown): Reply {"));
    expect(del).toContain("const s = this.signed(raw, sigHeader, SIGN_DELETE);\n    if (!s) return NOT_FOUND;");
    expect(del).toMatch(/INSERT OR REPLACE INTO name_holds \(name, instance_id, until, owner\)[^\n]*DISCONNECT_HOLD_S, inst\?\.owner/);
    expect(src("packages/cloud/test/names.test.ts")).toContain("D99: the same key linked to another Google account doesn't get the held name; the account that held it does");
    expect(src("packages/cloud/test/web.test.ts")).toContain("D99: after an unlink, the same key registering with its name under another Google account is refused; the same account gets it");
  });

  // Gap: "re-link with a different account = owner rebind". D99 says the rebind is not built and waits for the owner's decision
  // (it needs the second factor and recordSensitive, writes owner.rebound and ends every other session). Today another account
  // is refused the held name, and the only owner.rebound on main is the pairwise-sub to Google-sub one (D94), not a D99 rebind.
  it.fails("8. re-linking with a different Google account is an owner rebind (owner.rebound, other sessions end)", () => {
    const server = src("packages/server/src/adapters/http/server.ts");
    const rebinds = server.split("\n").filter((l) => l.includes('kind: "owner.rebound"'));
    expect(rebinds.some((l) => !l.includes("pairwise"))).toBe(true);
  });
});
