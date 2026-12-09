import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { startLocalCloud, type LocalCloud } from "./local-cloud";
import { ownServer, type OwnServer } from "./own-server";

// D101 walk (lead, after owner #98): two Orcies on the local cloud link by name with the 6-digit code read off each screen, then
// share a room in which an agent from each side answers. Names are test names; the code shows on both screens (1280 and 390).
type Invite = { id: string; direction: "out" | "in"; name: string; state: string; code?: string };
type Owner = { request: APIRequestContext; csrf: string; cookies: Parameters<import("@playwright/test").BrowserContext["addCookies"]>[0] };
const POLL = { ORCIE_TEST_PAIRING_POLL_MS: "200" };
const post = (o: Owner, route: string, data: unknown = {}) => o.request.post(route, { data, headers: { "x-csrf-token": o.csrf } });
const invites = async (o: Owner) => ((await (await o.request.get("/api/peers/invites")).json()) as { invites: Invite[] }).invites;
const peers = async (o: Owner) => ((await (await o.request.get("/api/peers")).json()) as { peers: { id: string; name: string; state: string }[] }).peers;

test.describe("D101 walk: link by name, then a shared room with an agent from each side", () => {
  test.describe.configure({ mode: "serial" });
  let lc: LocalCloud, a: OwnServer, b: OwnServer, A: Owner, B: Owner;
  test.beforeAll(async () => {
    lc = await startLocalCloud();
    a = ownServer("d101-w-a", { ...lc.env(), ...POLL }); b = ownServer("d101-w-b", { ...lc.env(), ...POLL });
    await a.setup(); await b.setup();
    A = await a.owner(); B = await b.owner();
    await lc.link(a, "d101-alpha", {}, A); await lc.link(b, "d101-bravo", {}, B);
  });
  test.afterAll(async () => { await a?.teardown(); await b?.teardown(); await lc?.stop(); });

  const shot = async (page: Page, o: Owner, base: string, width: number, file: string) => {
    await page.context().addCookies(o.cookies);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    await page.goto(`${base}/settings`);
    const sec = page.getByTestId("invite-section");
    await expect(sec).toBeVisible();
    await sec.screenshot({ path: test.info().outputPath(file) });
    return sec.innerText();
  };

  test("A invites B by name; both screens show the same code at 1280 and 390; B accepts; both list the other", async ({ page }) => {
    expect((await post(A, "/api/peers/invites", { name: "d101-bravo" })).status()).toBe(201);
    await expect.poll(async () => (await invites(B)).find((i) => i.direction === "in")?.state, { timeout: 20_000 }).toBe("code");
    await expect.poll(async () => (await invites(A)).find((i) => i.direction === "out")?.state, { timeout: 20_000 }).toBe("code");
    const codeA = (await invites(A)).find((i) => i.direction === "out")!.code!, codeB = (await invites(B)).find((i) => i.direction === "in")!.code!;
    expect(codeA.replace(/\s/g, "")).toMatch(/^\d{6}$/);
    expect(codeB).toBe(codeA);
    const fmt = `${codeA.replace(/\s/g, "").slice(0, 3)} ${codeA.replace(/\s/g, "").slice(3)}`;
    for (const w of [1280, 390]) {
      expect(await shot(page, A, a.base(), w, `a-code-${w}.png`)).toContain(fmt);
      expect(await shot(page, B, b.base(), w, `b-code-${w}.png`)).toContain(fmt);
    }
    const inB = (await invites(B)).find((i) => i.direction === "in")!;
    expect((await post(B, `/api/peers/invites/${inB.id}/accept`)).status()).toBeLessThan(300);
    await expect.poll(async () => (await peers(A)).map((p) => `${p.name}:${p.state}`).join(","), { timeout: 30_000 }).toMatch(/:active/);
    await expect.poll(async () => (await peers(B)).map((p) => `${p.name}:${p.state}`).join(","), { timeout: 30_000 }).toMatch(/:active/);
    for (const w of [1280, 390]) { await shot(page, A, a.base(), w, `a-linked-${w}.png`); await shot(page, B, b.base(), w, `b-linked-${w}.png`); }
  });

  test("A shares a room with B; B adds its own agent; a message gets an answer from an agent on each side", async () => {
    const mk = async (o: Owner, name: string) => { const r = await post(o, "/api/agents", { name, providerId: "fake" }); expect(r.status(), await r.text()).toBe(201); return ((await r.json()) as { id: string }).id; };
    const agentA = await mk(A, "Alvin"), agentB = await mk(B, "Bella");
    const room = await post(A, "/api/rooms", { title: "D101 walk", agentIds: [agentA] });
    expect(room.status(), await room.text()).toBe(201);
    const roomId = ((await room.json()) as { id: string }).id;
    await expect.poll(async () => ((await (await A.request.get("/api/peers")).json()) as { peers: { connected?: boolean }[] }).peers[0]?.connected, { timeout: 40_000 }).toBe(true);
    const peerB = (await peers(A))[0]!;
    const share = await post(A, `/api/conversations/${roomId}/peers`, { peerId: peerB.id });
    expect(share.status(), await share.text()).toBeLessThan(300);
    let mirror = "";
    await expect.poll(async () => {
      const cs = ((await (await B.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; title?: string }[] }).conversations;
      mirror = cs.find((c) => c.title === "D101 walk")?.id ?? ""; return mirror;
    }, { timeout: 30_000 }).not.toBe("");
    const add = await post(B, `/api/conversations/${mirror}/mirror/agents`, { agentId: agentB });
    expect(add.status(), await add.text()).toBeLessThan(300);
    const sent = await post(A, `/api/conversations/${roomId}/messages`, { text: "Hello both sides: please answer.", clientMessageId: "walk-1" });
    expect(sent.status(), await sent.text()).toBeLessThan(300);
    await expect.poll(async () => {
      const ms = ((await (await A.request.get(`/api/conversations/${roomId}/messages`)).json()) as { messages: { senderRole: string; senderName?: string; text: string }[] }).messages;
      return ms.filter((m) => m.senderRole !== "owner").map((m) => m.senderName ?? m.senderRole).sort().join(",");
    }, { timeout: 60_000 }).toMatch(/Alvin.*Bella|Bella.*Alvin/);
    const tunnels = lc.journal().filter((l) => JSON.stringify(l).includes("tunnel")).map((l) => JSON.stringify(l));
    console.log(`relay journal (tunnel lines):\n${tunnels.join("\n")}`);
  });
});
