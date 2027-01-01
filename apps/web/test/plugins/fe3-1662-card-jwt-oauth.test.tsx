// #1795 / d1662 §14.4 [automapal-orcie-fe-3]: the install card's `jwt` and `oauth` lines, the `key` slot hint, and an audience slot
// shown in clear on the binding page. en + zh-CN in §14.4's words. Fails on base: pluginPendingOf drops `oauth`, `jwt`, key slots and
// audience slots, and the plugins-channel-jwt, plugins-oauth and plugins-key-hint testids don't exist there.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../src/i18n";
import { pluginPendingOf, pluginRowOf, type Api, type PluginPending } from "../../src/api";
import type { ConversationView } from "../../src/contract";
import { PluginChannels } from "../../src/PluginChannels";
import { PluginApproveForm } from "../../src/PluginApproveForm";
import type { PluginChannelsView } from "../../src/channelBindings";

const OAUTH = { tokenUrl: "https://oauth2.example.com/token", scopes: ["chat.bot", "chat.read"] };
const JWT = { issuer: "https://issuer.example.com", jwksUrl: "https://keys.example.com/certs" };
const KEY = { name: "SA_KEY", label: "Service key", key: "rs256" };
const manifest = (over: Record<string, unknown> = {}) => ({
  id: "bridge", name: "Bridge", version: "1.0.0", author: "Ex", orcieApi: "^1", entry: "dist/index.js", runtime: "node20", net: [], people: [],
  ports: { hooks: [{ path: "team" }], channels: [{ id: "team", label: "Team chat", hook: "team", jwt: JWT, secrets: [{ name: "AUD", label: "Audience", audience: true }] }] },
  oauth: OAUTH, secrets: [KEY], ...over,
});
const pending = (over: Record<string, unknown> = {}): PluginPending | undefined =>
  pluginPendingOf({ pendingId: "p_1", badge: "verified", manifest: manifest(over) });
const form = (p: PluginPending) => render(<PluginApproveForm pending={p} busy={false} error={false} errorId="e" onApprove={vi.fn()} onCancel={vi.fn()}
  rooms={[]} agents={[]} loadThreads={vi.fn(async () => [])} />);
const box = (k: string) => screen.getAllByTestId("plugins-grant").find((el) => el.getAttribute("data-grant") === k) as HTMLInputElement;

afterEach(() => { act(() => setLocale("en")); });

describe("§14.4 manifest parse", () => {
  it("keeps oauth, a channel's jwt, a key slot and an audience slot", () => {
    const m = pending()!.manifest;
    expect(m.oauth).toEqual(OAUTH);
    expect(m.secrets).toEqual([{ name: "SA_KEY", label: "Service key", key: "rs256" }]);
    const e = m.ports.channels?.[0];
    expect(e?.jwt).toEqual(JWT);
    expect(e?.secrets).toEqual([{ name: "AUD", label: "Audience", audience: true }]);
  });
  it("drops a bad oauth, and a key slot with no oauth", () => {
    for (const oauth of [
      { ...OAUTH, tokenUrl: "http://oauth2.example.com/token" }, { ...OAUTH, tokenUrl: "https://OAUTH2.example.com/token" },
      { ...OAUTH, tokenUrl: "https://oauth2.example.com:8443/token" }, { ...OAUTH, tokenUrl: "https://u@oauth2.example.com/token" },
      { ...OAUTH, scopes: [] }, { ...OAUTH, scopes: ["a", "a"] }, { ...OAUTH, scopes: ["has space"] },
    ]) {
      const m = pending({ oauth })?.manifest;
      expect(m?.oauth, JSON.stringify(oauth)).toBeUndefined();
      expect(m?.secrets ?? [], JSON.stringify(oauth)).toEqual([]);
    }
    expect(pending({ oauth: undefined })?.manifest.secrets ?? []).toEqual([]);
    expect(pending({ secrets: [{ ...KEY, hosts: ["a.example.com"] }] })?.manifest.secrets ?? []).toEqual([]);
  });
  it("drops a channel entry whose jwt is bad or has no hook", () => {
    const ch = (e: Record<string, unknown>) => pending({ ports: { hooks: [{ path: "team" }], channels: [{ id: "team", label: "Team chat", ...e }] } })?.manifest.ports.channels ?? [];
    expect(ch({ hook: "team", jwt: { ...JWT, jwksUrl: "http://keys.example.com/certs" } })).toEqual([]);
    expect(ch({ hook: "team", jwt: { ...JWT, issuer: "ftp://x" } })).toEqual([]);
    expect(ch({ jwt: JWT })).toEqual([]);
    expect(ch({ hook: "team", jwt: { ...JWT, issuer: "accounts.example.com" } })[0]?.jwt?.issuer).toBe("accounts.example.com");
    expect(ch({ hook: "team", secrets: [{ name: "AUD", label: "A", audience: true, hosts: ["x.example.com"] }] })).toEqual([]);
  });
});

describe("§14.4 approval card", () => {
  it("says who signs the channel's events, tied to its checkbox", () => {
    form(pending()!);
    const line = screen.getByTestId("plugins-channel-jwt");
    expect(line.textContent).toBe("Orcie checks that events for Team chat are signed by https://issuer.example.com, with keys from keys.example.com.");
    expect(box("port:channels:team").getAttribute("aria-describedby")?.split(" ")).toContain(line.id);
  });
  it("names the token host and scopes, and the key slot points at that line and its hint", () => {
    form(pending()!);
    const oauth = screen.getByTestId("plugins-oauth");
    expect(oauth.textContent).toBe("Orcie signs in to oauth2.example.com for this plugin with a service key you add, for: chat.bot, chat.read. The plugin gets short-lived access, never the key.");
    const k = box("secret:SA_KEY");
    expect(k.getAttribute("aria-describedby")).toBe(oauth.id);
    const input = screen.getAllByTestId("plugins-secret-input").find((el) => el.getAttribute("data-secret") === "SA_KEY")!;
    expect(input.getAttribute("type")).toBe("password");
    const hint = screen.getByTestId("plugins-key-hint");
    expect(hint.textContent).toBe("Paste the service key file. Orcie keeps it and never gives it to the plugin.");
    expect(input.getAttribute("aria-describedby")).toBe(hint.id);
    fireEvent.click(k);
    expect(screen.queryByTestId("plugins-key-hint")).toBeNull();
  });
  it("has no oauth or jwt lines without them", () => {
    form(pending({ oauth: undefined, secrets: [], ports: { hooks: [{ path: "team" }], channels: [{ id: "team", label: "Team chat", hook: "team" }] } })!);
    expect(screen.queryByTestId("plugins-oauth")).toBeNull();
    expect(screen.queryByTestId("plugins-channel-jwt")).toBeNull();
  });
  it("reads in zh-CN", () => {
    act(() => setLocale("zh-CN"));
    form(pending()!);
    expect(screen.getByTestId("plugins-channel-jwt").textContent).toBe("Orcie 会检查“Team chat”的事件是否由 https://issuer.example.com 签名，密钥来自 keys.example.com。");
    expect(screen.getByTestId("plugins-oauth").textContent).toMatch(/^Orcie 会用你添加的服务密钥替此插件登录 oauth2\.example\.com，范围：chat\.bot.*chat\.read。插件只获得短期访问权限，永远拿不到密钥。$/);
    expect(screen.getByTestId("plugins-key-hint").textContent).toBe("粘贴服务密钥文件。Orcie 保管它，绝不交给插件。");
  });
});

describe("§14.4 binding page", () => {
  it("shows an audience slot in clear and a key slot as a password with its hint", async () => {
    const row = pluginRowOf({
      id: "bridge", name: "Chat bridge", version: "1.0.0", author: "Ex", badge: "verified", state: "running", signInOnly: 0, slots: [],
      grants: { ports: { channels: [{ id: "team", label: "Team chat", hook: "team", secrets: [
        { name: "AUD", label: "Audience", audience: true }, { name: "SA_KEY", label: "Service key", key: "rs256" }, { name: "TOK", label: "Token", hosts: ["api.example.com"] },
      ] }] }, net: [], secrets: [], people: [] },
    })!;
    const view: PluginChannelsView = { tenants: ["T1"], bindings: [], audit: [], refusesGuests: [] };
    const api = { pluginChannels: vi.fn(async () => view), agents: vi.fn(async () => []) };
    const convs = [{ id: "c_1", kind: "room", title: "Support", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "" }] as unknown as ConversationView[];
    render(<PluginChannels api={api as unknown as Api} row={row} rowId="p1" blocked={undefined} noteFor={() => undefined} onNote={vi.fn()}
      signedOut={() => false} fail2fa={vi.fn()} markBusy={() => true} isBusy={() => false} conversations={convs} now={() => 0} />);
    fireEvent.click(await screen.findByTestId("plugins-channel-add"));
    const slot = (n: string) => screen.getAllByTestId("plugins-channel-secret").find((el) => el.getAttribute("data-secret") === n)!;
    expect(slot("AUD").getAttribute("type")).toBe("text");
    expect(slot("AUD").getAttribute("maxlength")).toBe("255");
    expect(slot("SA_KEY").getAttribute("type")).toBe("password");
    expect(slot("TOK").getAttribute("type")).toBe("password");
    const hints = screen.getAllByTestId("plugins-key-hint");
    expect(hints).toHaveLength(1);
    expect(slot("SA_KEY").getAttribute("aria-describedby")).toBe(hints[0]!.id);
    expect(slot("TOK").getAttribute("aria-describedby")).toBeNull();
  });
});
