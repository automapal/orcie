import { mkdtempSync, rmSync } from "node:fs";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { browserStateOf } from "../../src/domain/browser-state.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";

// The owner's browser routes (agent-browser B3, contract ca8cd07) over a fake sidecar: the answers it gives are untrusted.
let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("rest")]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);
function sidecar() {
  const s = { holder: "agent", pending: false, reason: null as string | null, note: null as string | null, typed: [] as unknown[], up: true, calls: [] as string[], widths: [] as number[],
    gate: undefined as Promise<void> | undefined, badJpeg: false, starts: 0, removes: 0, startFails: false, container: "running" as "running" | "exited" | "missing",
    title: "Bank \u202eevil\u0007 login", host: "Example.COM" };
  const answer = (c: Record<string, unknown>): Record<string, unknown> | undefined => {
    s.calls.push(String(c["cmd"]));
    if (!s.up) return undefined;
    const control = { holder: s.holder, since: 1_700_000_000_000, pending: s.pending, reason: s.reason, note: s.note };
    switch (c["cmd"]) {
      case "state": return { running: true, host: s.host, title: s.title, control, active: false, session: 3, extra: "<script>" };
      case "take": s.holder = "human"; return control;
      case "release": s.holder = "agent"; s.note = (c["note"] as string) ?? null; return control;
      case "restart": s.holder = "agent"; return { restarted: true };
      case "type": if (s.holder !== "human") return { error: "take control first" }; s.typed.push(c); return { ok: true };
      case "screenshot": if (c["width"] !== undefined) { s.widths.push(c["width"] as number); return { jpeg: (s.badJpeg ? PNG : JPG).toString("base64"), png: PNG.toString("base64") }; } return { png: PNG.toString("base64") };
    }
    return { error: "unknown command" };
  };
  const containers = { useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    // The sidecar manager's side: a start brings the fake back up, unless a test makes it fail.
    startBrowser: async () => { s.starts++; if (s.startFails) throw new Error("start failed"); s.up = true; s.container = "running"; },
    inspectBrowser: async () => ({ state: s.container }),
    removeBrowser: async () => { s.removes++; }, freeMemoryMb: async () => undefined,
    egressHold: async () => true, browserControl: async (_id: string, c: Record<string, unknown>) => { if (c["cmd"] === "screenshot" && s.gate) await s.gate; return answer(c); } } as unknown as AgentContainers;
  return { s, containers };
}

async function boot(available = true, enroll = true) {
  dir = mkdtempSync(join(tmpdir(), "orcie-brr-"));
  const sc = sidecar();
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers: sc.containers, browserAvailable: available, serverKeyPath: keyPath() });
  const { cookie, csrf } = await ownerSession(srv.url, dir, enroll);
  const call = (method: string, path: string, body?: unknown, extra: Record<string, string> = {}) =>
    fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf, ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { sc, call, cookie };
}

describe("browser routes (B3)", () => {
  it("state, take, type, release and restart; bad bodies, not_holding, audit; untrusted fields cleaned", async () => {
    const { sc, call } = await boot();
    // features.browser follows browserAvailable (BROWSER_AVAILABLE), never an agent's own browser switch.
    expect(((await (await call("GET", "/api/session")).json()) as { features: { browser: boolean } }).features.browser).toBe(true);
    await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: false });
    expect((await call("GET", "/api/agents/cy/browser")).status).toBe(409); // browser_off: the owner hired it with the browser off
    expect((await call("PATCH", "/api/agents/cy", { web: true, browser: true })).status).toBe(200);
    const v = await (await call("GET", "/api/agents/cy/browser")).json() as Record<string, unknown>;
    expect(v).toEqual({ agentId: "cy", running: true, active: false, holder: "agent", since: new Date(1_700_000_000_000).toISOString(), helpPending: false, host: "example.com", title: "Bank evil login", session: 3 });
    // Typing needs control; bad bodies are refused before the sidecar is asked.
    const nh = await call("POST", "/api/agents/cy/browser/type", { text: "hi" });
    expect([nh.status, (await nh.json() as { code: string }).code]).toEqual([409, "not_holding"]);
    for (const b of [{}, { text: "" }, { text: 3 }, { text: "x".repeat(10_001) }, { text: "a", submit: "yes" }, { text: "a", extra: 1 }]) expect((await call("POST", "/api/agents/cy/browser/type", b)).status, JSON.stringify(b).slice(0, 40)).toBe(400);
    expect((await call("POST", "/api/agents/cy/browser/take", { x: 1 })).status).toBe(400);
    const t = await (await call("POST", "/api/agents/cy/browser/take", {})).json() as Record<string, unknown>;
    expect([t["holder"], t["active"]]).toEqual(["owner", true]);
    expect((await call("POST", "/api/agents/cy/browser/type", { text: "pässwörd", submit: true })).status).toBe(200);
    expect(sc.s.typed).toEqual([{ cmd: "type", text: "pässwörd", submit: true }]);
    expect((await call("POST", "/api/agents/cy/browser/release", { note: "x".repeat(1001) })).status).toBe(400);
    const r = await (await call("POST", "/api/agents/cy/browser/release", { note: "Signed in." })).json() as Record<string, unknown>;
    expect(r["holder"]).toBe("agent");
    expect(sc.s.note).toBe("Signed in.");
    expect((await call("POST", "/api/agents/cy/browser/restart", {})).status).toBe(200);
    // Audited, without the typed text or the note.
    const log = JSON.stringify(await (await call("GET", "/api/audit")).json());
    for (const k of ["browser.take", "browser.type", "browser.release", "browser.restart"]) expect(log).toContain(k);
    expect(log).not.toContain("pässwörd");
    expect(log).not.toContain("Signed in.");
    // Writes need CSRF.
    expect((await call("POST", "/api/agents/cy/browser/take", {}, { "x-csrf-token": "nope" })).status).toBe(403);
    // Screenshot: a PNG with no-store; anything else from the sidecar is browser_down.
    const shot = await call("GET", "/api/agents/cy/browser/screenshot");
    expect([shot.status, shot.headers.get("content-type"), shot.headers.get("cache-control")]).toEqual([200, "image/png", "no-store"]);
    expect(Buffer.from(await shot.arrayBuffer()).equals(PNG)).toBe(true);
    sc.s.up = false; sc.s.container = "missing";
    const d = await call("GET", "/api/agents/cy/browser");
    expect([d.status, (await d.json() as { code: string }).code]).toEqual([503, "browser_down"]);
    expect((await call("GET", "/api/agents/nobody/browser")).status).toBe(404);
  });

  it("thumbnails: exact widths only, checked JPEG, nosniff and no-store, one capture per (agent, width), cleared on control and restart", async () => {
    const { sc, call } = await boot();
    await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true, web: true });
    const thumb = (q: string) => call("GET", `/api/agents/cy/browser/screenshot?${q}`);
    for (const q of ["w=100", "w=481", "w=abc", "w=0960", "w=", "w=0", "w=480abc", "w=480.0", "w=+480", "w=%20480", "w=480&w=480", "w=480&w=960"]) {
      const bad = await thumb(q);
      expect([bad.status, (await bad.json() as { code: string }).code], q).toEqual([400, "bad_width"]);
    }
    expect(sc.s.widths).toEqual([]);
    // Three viewers at once: one capture.
    let open!: () => void; sc.s.gate = new Promise((r) => { open = r; });
    const three = [thumb("w=480"), thumb("w=480"), thumb("w=480")];
    await new Promise((r) => setTimeout(r, 50)); open(); sc.s.gate = undefined;
    for (const th of await Promise.all(three)) {
      expect([th.status, th.headers.get("content-type"), th.headers.get("cache-control"), th.headers.get("x-content-type-options")]).toEqual([200, "image/jpeg", "no-store", "nosniff"]);
      expect(Buffer.from(await th.arrayBuffer()).equals(JPG)).toBe(true);
    }
    expect(sc.s.widths).toEqual([480]);
    // Within the window: from the cache; another width is its own capture.
    expect((await thumb("w=480")).status).toBe(200);
    expect((await thumb("w=960")).status).toBe(200);
    expect(sc.s.widths).toEqual([480, 960]);
    // Taking control, handing it back and restarting each drop the agent's frames.
    for (const [path, body] of [["take", {}], ["release", {}], ["restart", {}]] as const) {
      const before = sc.s.widths.length;
      expect((await call("POST", `/api/agents/cy/browser/${path}`, body)).status, path).toBe(200);
      expect((await thumb("w=480")).status).toBe(200);
      expect(sc.s.widths.length, path).toBe(before + 1);
    }
    // Switching the browser off and on again (its sidecar goes) drops them too.
    expect((await call("PATCH", "/api/agents/cy", { browser: false })).status).toBe(200);
    expect((await call("PATCH", "/api/agents/cy", { browser: true })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    const n = sc.s.widths.length;
    expect((await thumb("w=480")).status).toBe(200);
    expect(sc.s.widths.length).toBe(n + 1);
    // Not a JPEG in the jpeg field: 502, never passed through, never the png field instead, and not cached.
    sc.s.badJpeg = true;
    expect((await call("POST", "/api/agents/cy/browser/restart", {})).status).toBe(200);
    const bad = await thumb("w=480");
    expect([bad.status, (await bad.json() as { code: string }).code]).toEqual([502, "bad_screenshot"]);
    sc.s.badJpeg = false;
    expect((await thumb("w=480")).status).toBe(200);
    // A capture in flight across a take: that frame is from before, so it is neither shown nor kept (QA on #126).
    expect((await call("POST", "/api/agents/cy/browser/restart", {})).status).toBe(200);
    let release!: () => void; sc.s.gate = new Promise((r) => { release = r; });
    const pending = thumb("w=320");
    await new Promise((r) => setTimeout(r, 50));
    expect((await call("POST", "/api/agents/cy/browser/take", {})).status).toBe(200);
    release(); sc.s.gate = undefined;
    const stale = await pending;
    expect([stale.status, (await stale.json() as { code: string }).code]).toEqual([503, "browser_busy"]);
    const fresh = sc.s.widths.length;
    expect((await thumb("w=320")).status).toBe(200);
    expect(sc.s.widths.length).toBe(fresh + 1);
    // The PNG path is unchanged.
    const png = await call("GET", "/api/agents/cy/browser/screenshot");
    expect([png.status, png.headers.get("content-type")]).toEqual([200, "image/png"]);
    // The sidecar not answering: 503 browser_down, the same as the PNG route (QA on #126).
    sc.s.up = false; sc.s.container = "missing";
    const gone = await thumb("w=960&n=9");
    expect([gone.status, (await gone.json() as { code: string }).code]).toEqual([503, "browser_down"]);
    const gonePng = await call("GET", "/api/agents/cy/browser/screenshot");
    expect(gonePng.status).toBe(503);
  });
  it("while the browser is held, every route is browser_off and the sidecar is never asked", async () => {
    const { sc, call } = await boot(false);
    await call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true });
    for (const [m, p] of [["GET", ""], ["POST", "/take"], ["GET", "/screenshot"]] as const) {
      const r = await call(m, `/api/agents/cy/browser${p}`, m === "POST" ? {} : undefined);
      expect([r.status, (await r.json() as { code: string }).code]).toEqual([409, "browser_off"]);
    }
    expect(sc.s.calls).toEqual([]);
  });

  it("D94: an owner session with no code set up controls the browser; no route asks for two-step after sign-in", async () => {
    const { sc, call } = await boot(true, false);
    await call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true, browser: true });
    expect((await call("GET", "/api/agents/cy/browser")).status).toBe(200);
    const t = await call("POST", "/api/agents/cy/browser/take", {});
    expect([t.status, ((await t.json()) as { holder: string }).holder]).toEqual([200, "owner"]);
    expect((await call("POST", "/api/agents/cy/browser/type", { text: "x" })).status).toBe(200);
    expect(sc.s.typed).toEqual([{ cmd: "type", text: "x" }]);
  });

  it("a sidecar's out-of-range since can't crash the server (QA on ca26f1b)", async () => {
    const { sc, call, cookie } = await boot();
    await call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true, browser: true });
    let polled = 0;
    (sc.containers as unknown as { browserControl: unknown }).browserControl = async () => { polled++; return { running: true, control: { holder: "agent", since: 1e300 }, session: 1 }; };
    const r = await call("GET", "/api/agents/cy/browser");
    expect(r.status).toBe(200);
    expect((await r.json() as { since: string }).since).toBe(new Date(0).toISOString());
    // The owner stream's poll gets the same answer and the server keeps answering.
    const ctl = new AbortController();
    const es = await fetch(`${srv!.url}/api/events`, { headers: { cookie }, signal: ctl.signal });
    expect(es.status).toBe(200);
    const before = polled;
    await new Promise((res) => setTimeout(res, 2300));
    expect(polled).toBeGreaterThan(before); // the poll ran on that answer
    expect((await call("GET", "/api/agents/cy/browser")).status).toBe(200);
    ctl.abort();
  });

  it("browserStateOf keeps only checked fields: a hostile host, title, reason or session is dropped or bounded", () => {
    const st = browserStateOf({ running: true, host: "evil.com/../x", title: "\u0000".repeat(5), session: -1, active: "yes", control: { holder: "root", since: "now", pending: true, reason: "r".repeat(600) } })!;
    expect(st.host).toBeUndefined();
    expect(st.title).toBeUndefined();
    expect(st.session).toBe(0);
    expect(st.holder).toBe("agent");
    expect(st.helpReason).toHaveLength(500);
    expect(st.active).toBe(true); // help pending
    for (const since of [1e300, -5, 1.5, Number.NaN, 8.64e15 + 1]) expect(browserStateOf({ control: { since } })!.since).toBe(new Date(0).toISOString());
    expect(browserStateOf({ control: { since: 8.64e15 } })!.since).toBe(new Date(8.64e15).toISOString());
    expect(browserStateOf("x")).toBeUndefined();
    expect(browserStateOf([1])).toBeUndefined();
  });
  it("Restart and Take start a sidecar that isn't running (idle-stopped or gone) before telling it; a start that fails is browser_down", async () => {
    const { sc, call } = await boot();
    await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true });
    sc.s.up = false; sc.s.container = "missing"; // removed after its idle time, as D62 does
    const r = await call("POST", "/api/agents/cy/browser/restart", {});
    expect(r.status).toBe(200);
    expect((await r.json() as { running: boolean }).running).toBe(true);
    expect(sc.s.starts).toBe(1);
    // #633: the start pushes the download cap once (on ready), before the restart is told.
    expect(sc.s.calls.filter((c) => c === "download_limits")).toHaveLength(1);
    expect(sc.s.calls.filter((c) => c !== "downloads" && c !== "download_limits").slice(-3)).toEqual(["state", "restart", "state"]);
    // Running: no new start.
    expect((await call("POST", "/api/agents/cy/browser/restart", {})).status).toBe(200);
    expect(sc.s.starts).toBe(1);
    // Take on an exited browser starts it too, and the owner holds it.
    sc.s.up = false; sc.s.container = "exited";
    const t = await call("POST", "/api/agents/cy/browser/take", {});
    expect([t.status, (await t.json() as { holder: string }).holder]).toEqual([200, "owner"]);
    expect(sc.s.starts).toBe(2);
    // A start that fails: browser_down, and nothing is told.
    sc.s.up = false; sc.s.container = "missing"; sc.s.startFails = true;
    const before = sc.s.calls.filter((c) => c === "restart").length;
    const f = await call("POST", "/api/agents/cy/browser/restart", {});
    expect([f.status, (await f.json() as { code: string }).code]).toEqual([503, "browser_down"]);
    expect(sc.s.calls.filter((c) => c === "restart").length).toBe(before);
  });

  it("a sidecar that is running but doesn't answer (slow, mid-turn) is never removed or restarted by Restart or Take: browser_busy", async () => {
    const { sc, call } = await boot();
    await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true });
    expect((await call("POST", "/api/agents/cy/browser/restart", {})).status).toBe(200);
    const { starts, removes } = sc.s;
    sc.s.up = false; sc.s.container = "running"; // `state` times out, the container is alive
    for (const path of ["restart", "take"]) {
      const r = await call("POST", `/api/agents/cy/browser/${path}`, {});
      expect([path, r.status, (await r.json() as { code: string }).code]).toEqual([path, 503, "browser_busy"]);
    }
    expect([sc.s.starts, sc.s.removes]).toEqual([starts, removes]);
    expect(sc.s.calls.slice(-2)).toEqual(["state", "state"]); // nothing but the state checks was sent
  });

  it("the view and screenshot polls answer browser_busy while the container runs, browser_down once it is gone", async () => {
    const { sc, call } = await boot();
    await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true });
    sc.s.up = false; sc.s.container = "running";
    for (const p of ["/api/agents/cy/browser", "/api/agents/cy/browser/screenshot", "/api/agents/cy/browser/screenshot?w=480"]) {
      const r = await call("GET", p);
      expect([p, r.status, (await r.json() as { code: string }).code]).toEqual([p, 503, "browser_busy"]);
    }
    sc.s.container = "missing";
    const g = await call("GET", "/api/agents/cy/browser");
    expect([g.status, (await g.json() as { code: string }).code]).toEqual([503, "browser_down"]);
    expect(sc.s.starts).toBe(0); // a poll never starts or removes anything
  });

  it("two Restarts at the same moment on a stopped sidecar start it exactly once", async () => {
    const { sc, call } = await boot();
    await call("POST", "/api/agents", { name: "Cy", providerId: "fake", browser: true });
    sc.s.up = false; sc.s.container = "missing";
    const before = sc.s.starts;
    const [a, b] = await Promise.all([call("POST", "/api/agents/cy/browser/restart", {}), call("POST", "/api/agents/cy/browser/restart", {})]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(sc.s.starts - before).toBe(1);
  });
});
