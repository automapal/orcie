import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// #198: the C3 (shared agents) and C4 (shared rooms) walk between two real Orcie processes, A = host "Alpha", B = guest "Beta",
// both started here from the built server with fresh data folders (like peers.spec.ts; the suite's shared server is not used).
// The two instances need different ORCIE_INSTANCE_NAMEs: with the same name the guest refuses the host's room lines as own_org.
// Each C4 step is checked in both UIs. Run from the repo root with the server and web built (npm run build).
// [automapal-orcie-fe-2]

const ROOT = path.resolve(__dirname, "../../..");
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const CSRF = "x-csrf-token";

/** A minimal owner client: signs in with the service token and sends the CSRF header and Origin on writes. */
class Owner {
  cookie = ""; csrf = "";
  constructor(readonly base: string, readonly token: string) {}
  async signIn() {
    const l = await fetch(`${this.base}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.token}` }, body: JSON.stringify({ as: "owner" }) });
    expect(l.status).toBe(200);
    this.cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    this.csrf = ((await (await fetch(`${this.base}/api/session`, { headers: { cookie: this.cookie } })).json()) as { csrfToken: string }).csrfToken;
    return this;
  }
  async req(method: string, route: string, body?: unknown) {
    const headers: Record<string, string> = { cookie: this.cookie };
    if (method !== "GET") { headers.origin = this.base; headers[CSRF] = this.csrf; }
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(this.base + route, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: r.status, json, text };
  }
  /** The cookie for a browser context. */
  async openIn(page: Page) {
    const r = await page.context().request.post(`${this.base}/api/test/login`, { data: { as: "owner" }, headers: { authorization: `Bearer ${this.token}` } });
    expect(r.status()).toBe(200);
  }
}

function instance(name: string) {
  const h = { dir: "", home: "", port: 0, peerPort: 0, server: undefined as ChildProcess | undefined };
  const token = () => fs.readFileSync(path.join(h.dir, "service-token"), "utf8").trim();
  return {
    h, token,
    get base() { return `http://127.0.0.1:${h.port}`; },
    async start() {
      h.dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-c3c4-")); h.home = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-c3c4-home-"));
      h.port = await freePort(); h.peerPort = await freePort();
      const log = fs.openSync(path.join(h.home, "server.log"), "a");
      h.server = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
        cwd: ROOT, stdio: ["ignore", log, log],
        env: { PATH: process.env.PATH, HOME: h.home, XDG_CONFIG_HOME: path.join(h.home, ".config"), ORCIE_TEST_LOGIN: "1", ORCIE_SHARED_AGENTS: "1", ORCIE_DATA_DIR: h.dir, ORCIE_PORT: String(h.port),
          ORCIE_HOST: "127.0.0.1", ORCIE_WEB_DIR: "apps/web/dist", ORCIE_WORKSPACE: `qa-c3c4-${name.toLowerCase()}`, ORCIE_INSTANCE_NAME: name,
          ORCIE_PEER_HOST: "127.0.0.1", ORCIE_PEER_PORT: String(h.peerPort), ORCIE_EXTERNAL_HOST: "off" },
      });
      fs.closeSync(log);
      try {
        await expect.poll(async () => (await fetch(`${this.base}/api/health`).catch(() => undefined))?.status, { timeout: 20_000 }).toBe(200);
      } catch (e) {
        const tail = (() => { try { return fs.readFileSync(path.join(h.home, "server.log"), "utf8").split("\n").slice(-15).join("\n"); } catch { return "(no log)"; } })();
        throw new Error(`instance ${name} never answered /api/health; its log:\n${tail}`, { cause: e });
      }
      await expect.poll(() => fs.existsSync(path.join(h.dir, "service-token"))).toBe(true);
    },
    async stop() {
      const s = h.server; h.server = undefined;
      if (s && s.exitCode === null) { const gone = new Promise((r) => s.once("exit", r)); s.kill("SIGTERM"); await gone; }
      for (const d of [h.dir, h.home]) if (d) fs.rmSync(d, { recursive: true, force: true });
    },
  };
}

test.describe("#198: C3 shared agents and C4 shared rooms between two instances", () => {
  test.describe.configure({ mode: "serial" });
  const IA = instance("Alpha"), IB = instance("Beta");
  let A: Owner, B: Owner, aPeer: string, bPeer: string;

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    await Promise.all([IA.start(), IB.start()]);
    A = await new Owner(IA.base, IA.token()).signIn(); B = await new Owner(IB.base, IB.token()).signIn();
    // Pair them through the real owner routes: A makes a code, B accepts and confirms, then A confirms.
    const made = await A.req("POST", "/api/peers/codes", { label: "Beta" });
    expect(made.status, made.text).toBe(201);
    const acc = await B.req("POST", "/api/peers/accept", { code: made.json.code });
    expect(acc.status, acc.text).toBeLessThan(300);
    const pb = acc.json.peer ?? acc.json;
    expect((await B.req("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint })).status).toBeLessThan(300);
    await expect.poll(async () => (await A.req("GET", "/api/peers")).json.peers.find((p: any) => p.state === "pending_confirm" || p.state === "active")?.id).toBeTruthy();
    const pa = (await A.req("GET", "/api/peers")).json.peers[0];
    if (pa.state !== "active") expect((await A.req("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint })).status).toBeLessThan(300);
    aPeer = pa.id; bPeer = pb.id;
    await expect.poll(async () => [(await A.req("GET", "/api/peers")).json.peers[0].connected, (await B.req("GET", "/api/peers")).json.peers[0].connected]).toEqual([true, true]);
  });
  test.afterAll(async () => { await Promise.all([IA.stop(), IB.stop()]); });

  test("C3: a shared agent answers a remote DM, and unsharing it gives not_shared", async () => {
    const put = await A.req("PUT", `/api/peers/${aPeer}/shared-agents/echo`, { budgetPct: 20 });
    expect(put.status, put.text).toBeLessThan(300);
    let ref = "";
    await expect.poll(async () => { const l = (await B.req("GET", `/api/peers/${bPeer}/agents`)).json; const a = (l.agents ?? l)[0]; ref = a?.ref ?? a?.id ?? ""; return ref; }).not.toBe("");
    const sent = await B.req("POST", `/api/peers/${bPeer}/agents/${ref}/messages`, { text: "hello" });
    expect(sent.status, sent.text).toBe(202);
    const thread = async () => (await B.req("GET", `/api/peers/${bPeer}/agents/${ref}/messages`)).json;
    await expect.poll(async () => JSON.stringify(await thread())).toMatch(/answered/);
    expect((await A.req("DELETE", `/api/peers/${aPeer}/shared-agents/echo`)).status).toBeLessThan(300);
    const again = await B.req("POST", `/api/peers/${bPeer}/agents/${ref}/messages`, { text: "again" });
    expect(again.status, again.text).toBe(202);
    // The refusal is the reason the host gave: the new DM ends refused with not_shared, and no echo of it arrives.
    await expect.poll(async () => JSON.stringify(((await thread()).messages as any[]).filter((m) => m.dmId === again.json.dmId))).toMatch(/not_shared/);
    expect(JSON.stringify(((await thread()).messages as any[]).filter((m) => m.dmId === again.json.dmId))).not.toContain("echo: again");
  });

  const opened: import("@playwright/test").BrowserContext[] = [];
  test.afterEach(async () => { await Promise.all(opened.splice(0).map((c) => c.close().catch(() => undefined))); });
  /** One signed-in page per side, on a room. */
  async function sides(browser: import("@playwright/test").Browser, room: string) {
    const ca = await browser.newContext(), cb = await browser.newContext(); opened.push(ca, cb); // closed after the test: four test pairs of open pages crashed the browser
    const pa = await ca.newPage(), pb = await cb.newPage();
    await A.openIn(pa); await B.openIn(pb);
    await pa.goto(`${IA.base}/c/${room}`); await pb.goto(`${IB.base}/c/${room}`);
    return { pa, pb };
  }
  const status = (p: Page) => p.getByTestId("conversation-status");
  const noOverflow = async (p: Page) => expect(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  const sleepUntilMirror = (X: Owner, room: string, state: string) =>
    expect.poll(async () => ((await X.req("GET", "/api/conversations")).json.conversations ?? []).find((c: any) => c.id === room)?.mirror?.state).toBe(state);
  const share = async (room: string) => {
    expect((await A.req("POST", "/api/rooms", { title: room, agentIds: ["echo"] })).status).toBeLessThan(300);
    const r = await A.req("POST", `/api/conversations/${room}/peers`, { peerId: aPeer });
    expect(r.status, r.text).toBeLessThan(300);
    // #198: an invite waits for the guest's owner; nothing is mirrored until Accept.
    await expect.poll(async () => ((await B.req("GET", "/api/peers/rooms/pending")).json.pending ?? []).some((p: any) => p.kind === "invite" && p.roomId === room)).toBe(true);
    const inv = ((await B.req("GET", "/api/peers/rooms/pending")).json.pending as any[]).find((p) => p.kind === "invite" && p.roomId === room);
    expect((await B.req("POST", `/api/peers/rooms/pending/${inv.id}/answer`, { accept: true })).status).toBeLessThan(300);
    await sleepUntilMirror(B, room, "active");
  };
  const post = async (X: Owner, room: string, text: string) =>
    expect((await X.req("POST", `/api/conversations/${room}/messages`, { text, clientMessageId: "cm" + Math.random().toString(36).slice(2, 10) })).status).toBeLessThan(300);

  test("C4: share a room, mirror an agent, the guest leaves; both UIs say so at each step", async ({ browser }) => {
    const room = "c4left";
    await share(room);
    const { pa, pb } = await sides(browser, room);
    await expect(status(pb)).toContainText("Shared from Alpha");
    await expect(pb.getByTestId("mirror-bar")).toBeVisible();

    // The guest adds its echo: the host room lists it, the guest header names it.
    expect((await B.req("POST", `/api/conversations/${room}/mirror/agents`, { agentId: "echo" })).status).toBeLessThan(300);
    await expect(pa.getByText("echo (Beta) joined the room.")).toBeVisible();
    await expect(status(pa)).toContainText("2 members");
    await expect(status(pb)).toContainText("your agents: echo");
    await post(A, room, "hello from A"); await post(B, room, "hello from B");
    for (const p of [pa, pb]) {
      await expect(p.getByText("hello from A").first()).toBeVisible(); await expect(p.getByText("hello from B").first()).toBeVisible();
      await expect(p.getByText("echo: hello from A", { exact: true }).first()).toBeVisible(); await expect(p.getByText("echo: hello from B", { exact: true }).first()).toBeVisible();
    }

    // The guest leaves: the host sees the leave line, the guest's room is ended and readable, with no live dot.
    await pb.getByTestId("mirror-menu").click();
    await pb.getByTestId("mirror-menu-agents").click();
    await pb.getByTestId("mirror-leave").click();
    await sleepUntilMirror(B, room, "ended");
    await expect(pa.getByText("echo (Beta) left the room.")).toBeVisible();
    await expect(status(pa)).toContainText("1 member");
    await expect(status(pb)).toHaveText("Shared from Alpha (ended)");
    await expect(status(pb).getByTestId("status-dot")).toHaveCount(0);
    await expect(pb.getByTestId("mirror-line")).toContainText("You left this shared room");
    await expect(pb.getByText("hello from A").first()).toBeVisible();
    await pb.setViewportSize({ width: 390, height: 844 });
    await expect(status(pb)).toBeVisible(); await noOverflow(pb);
  });

  test("C4: the host cuts the guest; both UIs say so", async ({ browser }) => {
    const room = "c4cut";
    await share(room);
    expect((await B.req("POST", `/api/conversations/${room}/mirror/agents`, { agentId: "echo" })).status).toBeLessThan(300);
    const { pa, pb } = await sides(browser, room);
    await expect(pa.getByText("echo (Beta) joined the room.")).toBeVisible();
    // From the host's real control (the room's share menu, "stop sharing with Beta"); neither page reloads.
    await pa.getByTestId("room-share").click();
    await pa.getByTestId("share-org").filter({ hasText: "Beta" }).getByTestId("share-remove-org").click();
    await pa.getByTestId("share-remove-confirm").click();
    await sleepUntilMirror(B, room, "ended");
    await expect(status(pa)).toContainText("1 member");
    await expect(status(pb)).toHaveText("Shared from Alpha (ended)");
    await expect(pb.getByText("Removed by Alpha")).toBeVisible();
    await expect(pb.getByTestId("mirror-line")).toContainText("The host removed your Orcie");
    await expect(status(pb).getByTestId("status-dot")).toHaveCount(0);
    await pb.setViewportSize({ width: 390, height: 844 });
    await expect(status(pb)).toBeVisible(); await noOverflow(pb);
  });
  test("C4: the host archives the shared room; the guest's copy ends as room_ended, and the room can then be deleted", async ({ browser }) => {
    const room = "c4arch";
    await share(room);
    // While shared, delete is refused.
    expect((await A.req("DELETE", `/api/rooms/${room}`)).status).toBe(409);
    const { pa, pb } = await sides(browser, room);
    await expect(status(pb)).toContainText("Shared from Alpha");
    expect((await A.req("PATCH", `/api/rooms/${room}`, { archived: true })).status).toBeLessThan(300);
    await sleepUntilMirror(B, room, "ended");
    const mirror = ((await B.req("GET", "/api/conversations")).json.conversations as any[]).find((c) => c.id === room).mirror;
    expect(mirror.ended).toBe("room_ended");
    await expect(status(pb)).toHaveText("Shared from Alpha (ended)");
    await expect(pb.getByText("Ended by Alpha")).toBeVisible();
    await expect(pb.getByTestId("mirror-line")).toContainText("The host ended this shared room");
    await expect(status(pb).getByTestId("status-dot")).toHaveCount(0);
    await pb.setViewportSize({ width: 390, height: 844 });
    await expect(status(pb)).toBeVisible(); await noOverflow(pb);
    // The host wrote one audit entry for the paired guest, and archiving cleared the share, so delete now works.
    expect(JSON.stringify((await A.req("GET", "/api/audit")).json)).toContain(`room ${room}: ended for pairing`);
    expect((await A.req("DELETE", `/api/rooms/${room}`)).status).toBe(204);
    void pa;
  });
  test("#359: each side shows the other Orcie's agent working with its tool label, and idle again after the turn", async ({ browser }) => {
    const room = "c4live";
    await share(room);
    expect((await B.req("POST", `/api/conversations/${room}/mirror/agents`, { agentId: "echo" })).status).toBeLessThan(300);
    const { pa, pb } = await sides(browser, room);
    await expect(status(pa)).toContainText("2 members");
    const control = async (I: ReturnType<typeof instance>, route: string, body?: unknown) =>
      fetch(I.base + route, { method: "POST", headers: { authorization: `Bearer ${I.token()}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    // A's echo runs a held Bash call, with arguments that must never cross. B's echo runs restricted in A's room (its Bash is refused
    // before any call is held), so its next turn is gated instead.
    expect((await control(IA, "/api/test/script", { agentId: "echo", replies: [{ tools: [{ name: "Bash", args: { command: "SECRET-ARG-359" }, hold: true }] }] })).status).toBe(200);
    expect((await control(IB, "/api/test/block")).status).toBe(200);
    await post(A, room, "go on");
    await pa.getByTestId("member-stack").click();
    await pb.getByTestId("member-stack").click();
    const guestRow = pa.getByTestId("member-row").filter({ hasText: "from Beta" });
    await expect(guestRow.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "working", { timeout: 15_000 });
    // A mirror turn has no tools (server.ts), so the host sees the guest's state with no tool label.
    await expect(guestRow.getByTestId("member-tool")).toHaveText("Working…");
    await pb.getByTestId("mirror-menu").click();
    await pb.getByTestId("mirror-menu-agents").click();
    const hostRow = pb.getByTestId("mirror-host-agent").filter({ hasText: "echo" });
    await expect(hostRow.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "working", { timeout: 15_000 });
    await expect(hostRow.getByTestId("mirror-host-tool")).toHaveText("Bash");
    for (const p of [pa, pb]) await expect(p.getByText("SECRET-ARG-359")).toHaveCount(0);
    // The turns end: both sides are idle again, with no tool label left.
    for (const I of [IA, IB]) expect((await control(I, "/api/test/release")).status).toBe(200);
    await expect(guestRow.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "idle", { timeout: 30_000 });
    await expect(guestRow.getByTestId("member-tool")).toHaveCount(0);
    // An idle host agent the list never carried drops out of the bar (live-only rows show only while busy), so "idle" is no working row.
    await expect(pb.locator('[data-testid="mirror-host-agent"][data-state="working"]')).toHaveCount(0, { timeout: 30_000 });
    await expect(hostRow.getByTestId("mirror-host-tool")).toHaveCount(0);
  });
});
