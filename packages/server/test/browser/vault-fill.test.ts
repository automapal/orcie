// D67 vault_fill: the server, never the model, puts a saved login into the sign-in form open in the agent's browser. The owner's
// report (2026-12-05 18:24): an agent that had browsed could no longer use the vault, so every sign-in failed.
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
// The very function the sidecar runs in the page's isolated world.
import { FILL_FN } from "@orcie/browser/fill";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createVaultTools } from "../../src/domain/vault-tools.js";
import { BROWSER_NOTE, VAULT_SIGNIN_LINES } from "../../src/domain/profile.js";
import { VAULT_FILL_ENABLED } from "../../src/vault-flag.js";
import type { AuditEvent, ToolContext } from "../../src/ports.js";

type Fill = (want: string, account: string, secret: string) => { ok?: boolean; error?: string; password?: boolean; account?: boolean };
function page(url: string, html: string) {
  const dom = new JSDOM(`<body>${html}</body>`, { url, runScripts: "outside-only" });
  dom.window.HTMLElement.prototype.getClientRects = (() => [1]) as never; // jsdom has no layout: every field counts as shown
  const fill = dom.window.eval(`(${FILL_FN})`) as Fill;
  const val = (sel: string) => (dom.window.document.querySelector(sel) as HTMLInputElement).value;
  const events: string[] = [];
  dom.window.document.addEventListener("input", (e: Event) => events.push((e.target as HTMLInputElement).type), true);
  return { fill, val, events };
}
const FORM = `<form action="/session" method="post"><input type="email" id="u"><input type="password" id="p"><button>Sign in</button></form>`;

describe("the fill script in the page", () => {
  it("fills the account and password on the entry's own origin, with input events, and returns no value", () => {
    const p = page("https://accounts.example.com/signin", FORM);
    const r = p.fill("https://accounts.example.com", "me@example.com", "s3cret-pw");
    expect(r).toEqual({ ok: true, password: true, account: true });
    expect(JSON.stringify(r)).not.toContain("s3cret");
    expect(p.val("#u")).toBe("me@example.com"); expect(p.val("#p")).toBe("s3cret-pw");
    expect(p.events).toEqual(["email", "password"]);
  });
  it("refuses a page of another origin, which is also what a redirect before the call leaves", () => {
    for (const url of ["https://evil.example.net/signin", "http://accounts.example.com/signin", "https://accounts.example.com:8443/x"]) {
      const p = page(url, FORM);
      expect(p.fill("https://accounts.example.com", "me", "s3cret-pw")).toEqual({ error: "origin_mismatch" });
      expect(p.val("#p")).toBe("");
    }
  });
  it("refuses a form that submits to another origin, or has a button that does (QA's point)", () => {
    for (const form of [
      `<form action="https://evil.example.net/steal"><input type="password" id="p"></form>`,
      `<form action="/ok"><input type="password" id="p"><button formaction="https://evil.example.net/x">Go</button></form>`,
      `<base href="https://evil.example.net/"><form action="/session"><input type="password" id="p"></form>`,
    ]) {
      const p = page("https://accounts.example.com/signin", form);
      expect(p.fill("https://accounts.example.com", "me", "s3cret-pw")).toEqual({ error: "form_mismatch" });
      expect(p.val("#p")).toBe("");
    }
  });
  it("a two-page sign-in: the account on the first page, the password on the second; no field at all is no_field", () => {
    const first = page("https://accounts.example.com/", `<form action="/next"><input type="email" id="u"></form>`);
    expect(first.fill("https://accounts.example.com", "me@example.com", "s3cret-pw")).toEqual({ ok: true, password: false, account: true });
    expect(first.val("#u")).toBe("me@example.com");
    const none = page("https://accounts.example.com/", `<p>hello</p>`);
    expect(none.fill("https://accounts.example.com", "me", "s3cret-pw")).toEqual({ error: "no_field" });
  });
});

describe("D67 switch (VAULT_FILL_ENABLED)", () => {
  it("is off for 0.0.78; the agent package's copy matches; the browser note sends agents to vault_get before browsing", () => {
    expect(VAULT_FILL_ENABLED).toBe(false);
    const agentLine = readFileSync(createRequire(import.meta.url).resolve("@orcie/agent/tools"), "utf8").match(/export const VAULT_FILL_ENABLED = (true|false);/);
    expect(agentLine?.[1]).toBe(String(VAULT_FILL_ENABLED));
    expect(BROWSER_NOTE).not.toContain("vault_fill");
    expect(BROWSER_NOTE).toContain("call vault_get first, before any browser step in that turn");
    expect(VAULT_SIGNIN_LINES(true).join(" ")).toContain("vault_fill");
  });
  it("off: refused with 'disabled' and audited, before the vault, the grant or the browser is touched", async () => {
    const audits: AuditEvent[] = []; let touched = 0;
    const t = createVaultTools({
      enabled: true, fillEnabled: false, vault: () => { touched++; return undefined; }, audit: { record: (e: AuditEvent) => { audits.push(e); }, recent: () => [] } as never, clock: { now: () => new Date() },
      fill: async () => { touched++; return { filled: true }; },
    });
    await expect(t.call({ agentId: "ada", conversationId: "dm-ada", tainted: false }, "vault_fill", { service: "Google" })).rejects.toThrow("disabled");
    expect(touched).toBe(0);
    expect(audits.map((e) => `${e.kind} ${e.detail}`)).toEqual(["vault.fill disabled"]);
  });
});

describe("vault_fill on the server", () => {
  const entry = (url: string | undefined) => ({ id: "v1", service: "Google", account: "me@example.com", short: false, ...(url ? { url } : {}) });
  function tools(o: { url?: string; answer?: Record<string, unknown> | undefined; withBrowser?: boolean; providerBrowser?: boolean; claude?: boolean; onFill?: (ctx: ToolContext, h: unknown) => void | Promise<void> } = {}) {
    const audits: AuditEvent[] = []; const sent: unknown[] = []; const order: string[] = [];
    const vault = { grantedEntry: (_a: string, s: string) => (s === "Google" ? entry("url" in o ? o.url : "https://accounts.example.com/signin") : undefined), secretFor: () => "s3cret-pw", grantedTo: () => [] };
    const t = createVaultTools({
      enabled: true, vault: () => vault as never, audit: { record: (e: AuditEvent) => { audits.push(e); }, recent: () => [] } as never, clock: { now: () => new Date() },
      serverDecides: () => o.claude !== false, // a Claude agent unless said otherwise
      ...(o.withBrowser === false ? {} : { fill: async (_id: string, cmd: unknown) => { sent.push(cmd); order.push("fill"); return "answer" in o ? o.answer : { filled: true, password: true, account: true }; } }),
      ...(o.providerBrowser !== undefined ? { hasBrowser: () => o.providerBrowser! } : {}),
      ...(o.onFill ? { onFill: async (ctx: ToolContext, h: unknown) => { order.push("hold"); await o.onFill!(ctx, h); } } : {}),
    });
    return { t, audits, sent, order };
  }
  const ctx = (tainted: boolean): ToolContext => ({ agentId: "ada", conversationId: "dm-ada", tainted });
  it("an agent off Claude (Codex) is refused before the vault is read, with an audit row, whatever its tool list says", async () => {
    const w = tools({ claude: false });
    await expect(w.t.call(ctx(false), "vault_fill", { service: "Google" })).rejects.toThrow(/not available to agents on this AI provider/);
    expect(w.sent).toEqual([]);
    expect(w.audits).toEqual([expect.objectContaining({ kind: "vault.off", agentId: "ada", detail: "vault_fill: provider" })]);
  });

  it("D100: an agent whose provider has no browser (switched to Codex) is refused no_browser, and nothing is sent to a sidecar", async () => {
    const w = tools({ providerBrowser: false });
    await expect(w.t.call(ctx(false), "vault_fill", { service: "Google" })).rejects.toThrow(/^no_browser/);
    expect(w.sent).toEqual([]);
    expect(w.audits.map((a) => a.detail)).toEqual(["v1 Google https://accounts.example.com no_browser"]);
    expect(JSON.stringify(w.audits)).not.toContain("s3cret-pw");
  });

  it("works in a tainted turn; the secret goes only to the sidecar, never into the answer or the audit", async () => {
    const w = tools();
    const out = await w.t.call(ctx(true), "vault_fill", { service: "Google" });
    expect(out).toBe(JSON.stringify({ filled: true, password: true, account: true }));
    expect(w.sent).toEqual([{ cmd: "fill", origin: "https://accounts.example.com", account: "me@example.com", secret: "s3cret-pw" }]);
    expect(w.audits.map((a) => [a.kind, a.detail])).toEqual([["vault.fill", "v1 Google https://accounts.example.com filled"]]);
    expect(JSON.stringify(w.audits)).not.toContain("s3cret");
  });
  it("refuses: not granted, no site saved, no browser; the sidecar's code comes back as is", async () => {
    await expect(tools().t.call(ctx(false), "vault_fill", { service: "Bank" })).rejects.toThrow(/no vault entry/);
    const noSite = tools({ url: undefined });
    await expect(noSite.t.call(ctx(false), "vault_fill", { service: "Google" })).rejects.toThrow(/no_site/);
    expect(noSite.sent).toEqual([]);
    await expect(tools({ withBrowser: false }).t.call(ctx(false), "vault_fill", { service: "Google" })).rejects.toThrow(/no_browser/);
    for (const code of ["origin_mismatch", "form_mismatch", "owner_holds", "no_field"]) {
      const w = tools({ answer: { error: code } });
      await expect(w.t.call(ctx(false), "vault_fill", { service: "Google" })).rejects.toThrow(code);
      expect(w.audits.at(-1)!.detail).toBe(`v1 Google https://accounts.example.com ${code}`);
    }
    await expect(tools({ answer: { error: "weird secret text" } }).t.call(ctx(false), "vault_fill", { service: "Google" })).rejects.toThrow(/^failed$/);
  });
  // D67 rule 3 (be-4): the network held to the entry's host. The hold comes first; no hold, nothing is sent.
  it("rule 3: holds the browser to the entry's host before the value is sent to the sidecar", async () => {
    const holds: unknown[] = [];
    const w = tools({ onFill: (_ctx, h) => { holds.push(h); } });
    await w.t.call(ctx(true), "vault_fill", { service: "Google" });
    expect(holds).toEqual([{ service: "Google", secret: "", host: "accounts.example.com", fill: true }]);
    expect(w.order).toEqual(["hold", "fill"]);
    expect(JSON.stringify(holds)).not.toContain("s3cret");
  });
  it("rule 3: a hold that throws or rejects refuses the fill hold_failed, audited, and nothing reaches the sidecar", async () => {
    for (const onFill of [() => { throw new Error("proxy down"); }, () => Promise.reject(new Error("sidecar didn't answer"))]) {
      const w = tools({ onFill });
      await expect(w.t.call(ctx(false), "vault_fill", { service: "Google" })).rejects.toThrow(/^hold_failed/);
      expect(w.sent).toEqual([]);
      expect(w.order).toEqual(["hold"]);
      expect(w.audits.map((a) => a.detail)).toEqual(["v1 Google https://accounts.example.com hold_failed"]);
    }
  });
  it("rule 3: an http entry is held to its host name too", async () => {
    const holds: Array<{ host?: string }> = [];
    await tools({ url: "http://Router.local/login", onFill: (_c, h) => { holds.push(h as { host?: string }); } }).t.call(ctx(false), "vault_fill", { service: "Google" });
    expect(holds.map((h) => h.host)).toEqual(["router.local"]);
  });
  it("an http entry fills only an http page of the same host: the origin carries the scheme", async () => {
    const w = tools({ url: "http://router.local/login" });
    await w.t.call(ctx(false), "vault_fill", { service: "Google" });
    expect(w.sent).toEqual([expect.objectContaining({ origin: "http://router.local" })]);
  });
});
