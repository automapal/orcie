// #229 s8: a connected agent's failed call says why in chat, as a coded notice (reason, params, the agent) the web can show in the
// person's language, never the service's own text. Author: automapal-orcie-be.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { connectorFailure } from "../src/domain/conversation-router.js";
import { CONNECTOR_RATE, ConnectorError, type ConnectorErrorCode } from "../src/ports.js";
import en from "../../../apps/web/src/i18n/en.json" with { type: "json" };
import zh from "../../../apps/web/src/i18n/zh-CN.json" with { type: "json" };

const LEAK = "SERVICE_TEXT_do_not_show_789";
let dir: string; let srv: RunningServer;
let mode: "ok" | "500" | "garbage" | "302" | "down" | "401" = "ok";
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  mode = "ok";
  dir = mkdtempSync(join(tmpdir(), "orcie-conn8-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true,
    connectorResolve: async () => ["93.184.216.34"],
    connectorSend: async (r) => {
      if (r.url.pathname.endsWith("/probe") || r.url.pathname.endsWith("/end")) return { status: 200, body: "{}" };
      if (mode === "down") throw new Error(`ECONNREFUSED ${LEAK}`);
      if (mode === "500") return { status: 500, body: LEAK };
      if (mode === "302") return { status: 302, body: LEAK };
      if (mode === "401") return { status: 401, body: LEAK };
      if (mode === "garbage") return { status: 200, body: `<html>${LEAK}</html>` };
      return { status: 200, body: JSON.stringify({ reply: "hello", session: "sess-1" }) };
    } });
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

async function login() {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
type S = { cookie: string; csrf: string };
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
let n = 0;

describe("#229 s8: a connected agent's failure is a coded notice", () => {
  it("each failure posts its own reason with the agent's name and id; the service's text is never shown", async () => {
    const s = await login();
    const r = await send(s, "POST", "/api/connectors", { name: "svc", service: "Example", url: "https://agent.example.com/v1/chat", consent: true });
    expect(r.status).toBe(201);
    const a = (await j(r)).agent as { id: string; dmId: string };
    expect((await send(s, "POST", `/api/connectors/${a.id}/signin`, { token: "tok_x" })).status).toBe(200);
    const last = async () => {
      expect((await send(s, "POST", `/api/conversations/${a.dmId}/messages`, { text: `go ${++n}`, clientMessageId: `c${n}` })).status).toBe(201);
      await srv.idle();
      const ms = (await j(await fetch(`${srv.url}/api/conversations/${a.dmId}/messages`, { headers: { cookie: s.cookie } }))).messages as any[];
      const m = ms[ms.length - 1];
      expect(JSON.stringify(m)).not.toContain(LEAK);
      return m;
    };
    const seen: Array<[string, string, unknown, string]> = [];
    for (const m of ["500", "garbage", "302", "down", "401"] as const) {
      mode = m;
      const x = await last();
      expect(x.senderRole).toBe("system");
      expect(x.noticeCode).toBe("agent-failed");
      expect(x.noticeAgentId).toBe(a.id);
      seen.push([m, x.noticeReason, x.noticeParams, x.text]);
    }
    expect(seen.map(([m, reason, params]) => [m, reason, params])).toEqual([
      ["500", "turn.connector_error_status", { agent: "svc", status: 500 }],
      ["garbage", "turn.connector_bad_reply", { agent: "svc" }],
      ["302", "turn.connector_redirect", { agent: "svc" }],
      ["down", "turn.connector_unreachable", { agent: "svc" }],
      ["401", "turn.connector_signed_out", { agent: "svc" }],
    ]);
    expect(seen[0]![3]).toBe("svc could not answer: its service answered with an error (HTTP 500). Send the message again or try later.");
    // Signed out now: the next turn calls nothing and says the same, until the owner signs in again.
    mode = "ok";
    expect((await last()).noticeReason).toBe("turn.connector_signed_out");
    expect((await send(s, "POST", `/api/connectors/${a.id}/signin`, { token: "tok_y" })).status).toBe(200);
    const ok = await last();
    expect([ok.senderRole, ok.text]).toEqual(["agent", "hello"]);
  });

  it("every connector code but stop has a notice, and the web has both languages for each", () => {
    const codes: ConnectorErrorCode[] = ["login_expired", "unreachable", "egress_refused", "redirect", "bad_reply", "service_error", "timeout", "stopped", "rate_limited"];
    const out = Object.fromEntries(codes.map((c) => [c, connectorFailure(new ConnectorError(c))?.reason]));
    expect(out).toEqual({ login_expired: "turn.connector_signed_out", unreachable: "turn.connector_unreachable", egress_refused: "turn.connector_refused", redirect: "turn.connector_redirect",
      bad_reply: "turn.connector_bad_reply", service_error: "turn.connector_error", timeout: "turn.connector_timeout", stopped: undefined, rate_limited: "turn.connector_rate_limited" });
    expect(connectorFailure(new ConnectorError("rate_limited"))?.params).toEqual({ count: CONNECTOR_RATE.calls });
    const reasons = [...Object.values(out), "turn.connector_error_status"].filter((x): x is string => x !== undefined);
    for (const r of reasons) for (const dict of [en, zh] as unknown as Array<Record<string, unknown>>) expect(dict[`notice.reason.${r}`], `${r}`).toMatch(/\{agent\}/);
  });
});
