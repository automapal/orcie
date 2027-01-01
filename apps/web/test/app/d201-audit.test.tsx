// #201 acceptance audit (Q54) [automapal-orcie-fe-3]: one test per criterion of the issue, against main as it is, in en and
// zh-CN. A plain `it` is a criterion main meets; an `it.fails` would mark a gap, with the reason on the line above it.
// The web half: once the cloud link finishes, the owner's Orcie names the linked Google account in full, once, with a way to
// disconnect; dismissing tells the server; a member never sees it; Settings masks the address until "Show full address".
// The register page and the server session are audited in packages/cloud/test/d201-audit.test.ts and
// packages/server/test/cloud/d201-audit.test.ts.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { CloudSection } from "../../src/CloudSection";
import { parseAccount } from "../../src/account";
import type { Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.pushState({}, "", "/"); });

const ACCOUNT = "ann.smith@example.com";
const cloud = { name: null, email: null, linked: true, account: ACCOUNT, linkNotice: true };
const fakeApi = (role: "owner" | "member" = "owner", c: Record<string, unknown> = cloud) => {
  const session = { personId: role, displayName: "Ann", role, secondFactorPassed: true, csrfToken: "t", me: { email: ACCOUNT, role }, cloud: c };
  return {
    session: vi.fn(async () => session), conversations: vi.fn(async () => []), messages: vi.fn(async () => []),
    hirePlan: vi.fn(async () => undefined), providers: vi.fn(async () => []), agents: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), csrfToken: () => "t", version: vi.fn(async () => ({ version: "0.0.53", build: "x" })),
    people: vi.fn(async () => []), cloudLinkNoticeSeen: vi.fn(async () => undefined),
  } as unknown as Api & { cloudLinkNoticeSeen: ReturnType<typeof vi.fn> };
};
const app = (api: Api, isOwner = true) => render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={isOwner} />);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

const cloudApi = () => ({
  cloudStatus: vi.fn(async () => ({ offered: true, registered: true, signInReady: true, nameState: "none" })),
  csrfToken: () => "t",
} as unknown as Api);

describe.each(["en", "zh-CN"] as const)("#201 audit (%s)", (lang) => {
  it("#201: after the link the owner sees the full linked address, unmasked, in a status note", async () => {
    act(() => setLocale(lang));
    app(fakeApi());
    const n = await screen.findByTestId("cloud-linked-notice");
    expect(n).toHaveAttribute("role", "status");
    expect(n).toHaveTextContent(t("app.cloudLinked", { account: ACCOUNT }));
    expect(n).not.toHaveTextContent("•");
  });

  it("#201: Dismiss hides it at once and tells the server once", async () => {
    act(() => setLocale(lang));
    const api = fakeApi();
    app(api);
    await screen.findByTestId("cloud-linked-notice");
    const ok = screen.getByTestId("cloud-linked-notice-ok");
    expect(ok).toHaveTextContent(t("app.dismiss"));
    fireEvent.click(ok);
    expect(screen.queryByTestId("cloud-linked-notice")).toBeNull();
    await waitFor(() => expect(api.cloudLinkNoticeSeen).toHaveBeenCalledTimes(1));
  });

  it("#201: the notice offers Disconnect, which opens Settings → Connections", async () => {
    act(() => setLocale(lang));
    app(fakeApi());
    await screen.findByTestId("cloud-linked-notice");
    const d = screen.getByTestId("cloud-linked-notice-disconnect");
    expect(d.tagName).toBe("BUTTON");
    expect(d).toHaveTextContent(t("app.cloudLinked.disconnect"));
    fireEvent.click(d);
    await waitFor(() => expect(window.location.pathname).toBe("/settings/connections"));
  });

  it("#201: no notice once seen, nor for a member", async () => {
    act(() => setLocale(lang));
    const { linkNotice: _, ...seen } = cloud;
    app(fakeApi("owner", seen));
    await settle();
    expect(screen.queryByTestId("cloud-linked-notice")).toBeNull();
    cleanup();
    app(fakeApi("member"), false);
    await settle();
    expect(screen.queryByTestId("cloud-linked-notice")).toBeNull();
  });

  it("#201: Settings masks the address; a pressed toggle shows it in full and hides it again", async () => {
    act(() => setLocale(lang));
    render(<CloudSection api={cloudApi()} onSignedOut={() => undefined} pollMs={0} account="ann@example.com" />);
    const show = await screen.findByTestId("cloud-linked-show");
    const line = screen.getByTestId("cloud-linked");
    expect(line).toHaveTextContent("a•••@example.com");
    expect(line).not.toHaveTextContent("ann@");
    expect(show.tagName).toBe("BUTTON");
    expect(show).toHaveAttribute("aria-pressed", "false");
    expect(show).toHaveTextContent(t("settings.cloud.linked.show"));
    fireEvent.click(show);
    expect(line).toHaveTextContent("ann@example.com");
    expect(show).toHaveAttribute("aria-pressed", "true");
    expect(show).toHaveTextContent(t("settings.cloud.linked.hide"));
    fireEvent.click(show);
    expect(line).not.toHaveTextContent("ann@");
    expect(show).toHaveAttribute("aria-pressed", "false");
  });
});

describe("#201 audit: the wire and the tests", () => {
  it("#201: the session's cloud.linkNotice is read only when it is true", () => {
    const me = { email: "o@e.t", role: "owner" };
    expect(parseAccount({ me, cloud }).cloud?.linkNotice).toBe(true);
    expect(parseAccount({ me, cloud: { ...cloud, linkNotice: "yes" } }).cloud?.linkNotice).toBeUndefined();
  });

  // App.tsx also checks `isOwner` before showing the notice; that second guard is redundant with this one (mutation M5 survives).
  it("#201: a member's session never carries the linked account or the notice, even if the server sent them", () => {
    for (const role of ["member", "viewer"]) expect(parseAccount({ me: { email: "sam@example.com", role }, cloud }).cloud).toBeUndefined();
  });

  it("#201: unit tests cover the notice and the Settings toggle", () => {
    const notice = readFileSync(resolve(__dirname, "d84-link-notice.test.tsx"), "utf8");
    expect(notice).toContain('expect(n).not.toHaveTextContent("•")');
    expect(notice).toContain("cloudLinkNoticeSeen).toHaveBeenCalledTimes(1)");
    expect(notice).toContain('app(fakeApi("member"), false)');
    const section = readFileSync(resolve(__dirname, "../settings/cloud-section.test.tsx"), "utf8");
    expect(section).toContain('toHaveAttribute("aria-pressed", "true")');
  });
});
