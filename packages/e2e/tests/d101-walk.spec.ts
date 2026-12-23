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
    await page.goto(`${base}/settings/connections`);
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
    // #198: the invite waits for B's owner.
    await expect.poll(async () => ((await (await B.request.get("/api/peers/rooms/pending")).json()) as { pending: { kind: string; roomId: string }[] }).pending.some((p) => p.kind === "invite" && p.roomId === roomId), { timeout: 30_000 }).toBe(true);
    const invId = ((await (await B.request.get("/api/peers/rooms/pending")).json()) as { pending: { id: number; kind: string; roomId: string }[] }).pending.find((p) => p.kind === "invite" && p.roomId === roomId)!.id;
    expect((await post(B, `/api/peers/rooms/pending/${invId}/answer`, { accept: true })).status()).toBeLessThan(300);
    let mirror = "";
    await expect.poll(async () => {
      const cs = ((await (await B.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; title?: string }[] }).conversations;
      mirror = cs.find((c) => c.title === "D101 walk")?.id ?? ""; return mirror;
    }, { timeout: 30_000 }).not.toBe("");
    const add = await post(B, `/api/conversations/${mirror}/mirror/agents`, { agentId: agentB });
    expect(add.status(), await add.text()).toBeLessThan(300);
    // #156: adding Bella is also B's accept, which reaches A over the relay later. A message posted before A has it never goes to
    // B, so wait until A lists Bella in the room (under a loaded full run that took longer than the post).
    await expect.poll(async () => {
      const cs = ((await (await A.request.get("/api/conversations")).json()) as { conversations: { id: string; remoteMembers?: { name: string }[] }[] }).conversations;
      return cs.find((c) => c.id === roomId)?.remoteMembers?.map((m) => m.name).join(",") ?? "";
    }, { timeout: 30_000 }).toContain("Bella");
    const sent = await post(A, `/api/conversations/${roomId}/messages`, { text: "Hello both sides: please answer.", clientMessageId: "walk-1" });
    expect(sent.status(), await sent.text()).toBeLessThan(300);
    await expect.poll(async () => {
      const ms = ((await (await A.request.get(`/api/conversations/${roomId}/messages`)).json()) as { messages: { senderRole: string; senderName?: string; text: string }[] }).messages;
      return ms.filter((m) => m.senderRole !== "owner").map((m) => m.senderName ?? m.senderRole).sort().join(",");
    }, { timeout: 60_000 }).toMatch(/Alvin.*Bella|Bella.*Alvin/);
    const tunnels = lc.journal().filter((l) => JSON.stringify(l).includes("tunnel")).map((l) => JSON.stringify(l));
    console.log(`relay journal (tunnel lines):\n${tunnels.join("\n")}`);
  });

  test("D104 walk: B's agent answers in A's shared room from its home memory only while B's own relaxed mode is on", async () => {
    const tB = async () => (JSON.parse((await b.control("GET", "/api/test/turns")).body) as { turns: Array<{ seq: number; agentId: string; prompt: string; restricted?: boolean; toolResults?: Array<{ name: string; ok: boolean }> }> }).turns;
    const agents = ((await (await B.request.get("/api/agents")).json()) as { agents: Array<{ id: string; name: string; dmId: string }> }).agents;
    const bella = agents.find((x) => x.name === "Bella")!;
    { const r = await b.control("POST", "/api/test/script", { replies: ["noted"] }); expect(r.status, r.body).toBe(200); }
    expect((await post(B, `/api/conversations/${bella.dmId}/messages`, { text: "Judy's favourite gift is a Bluefin-D104 teapot", clientMessageId: "w-dm" })).status()).toBeLessThan(300);
    await expect.poll(async () => (await tB()).some((t) => t.prompt.includes("Bluefin-D104")), { timeout: 30_000 }).toBe(true);
    const roomId = ((await (await A.request.get("/api/conversations")).json()) as { conversations: Array<{ id: string; title?: string }> }).conversations.find((c) => c.title === "D101 walk")!.id;
    // #153: the fake keeps one script queue for all of B's turns, so a turn that starts between the script and the post (say,
    // Bella woken by Alvin's mirrored answer to the last question) takes the scripted remember. Script only once B has settled:
    // no turn started for 1.5 s and no agent of B working, queued or browsing.
    const settle = async () => {
      let last = -1, since = Date.now();
      await expect.poll(async () => {
        const n = (await tB()).at(-1)?.seq ?? 0; // by seq: the test provider keeps only its last turns
        if (n !== last) { last = n; since = Date.now(); }
        const busy = ((await (await B.request.get("/api/agents")).json()) as { agents: Array<{ status: string }> }).agents.some((x) => ["working", "queued", "browsing"].includes(x.status)); // QA on 4a357b54: a queued turn is the stray one about to start
        if (busy) since = Date.now();
        return Date.now() - since >= 1500;
      }, { timeout: 30_000, intervals: [250] }).toBe(true);
    };
    const ask = async (text: string, id: string) => {
      await settle();
      const n = (await tB()).at(-1)?.seq ?? 0; // by seq: the test provider keeps only its last turns
      expect((await b.control("POST", "/api/test/script", { replies: [{ text: `reply ${id}`, tools: [{ name: "remember", args: { text: `NOTE-${id}` } }] }] })).status).toBe(200);
      expect((await post(A, `/api/conversations/${roomId}/messages`, { text, clientMessageId: id })).status()).toBeLessThan(300);
      let mine: Awaited<ReturnType<typeof tB>>[number] | undefined;
      await expect.poll(async () => { mine = (await tB()).find((t) => t.seq > n && t.agentId === bella.id && t.prompt.includes(text)); return !!mine; }, { timeout: 30_000 }).toBe(true);
      return mine!;
    };
    const off = await ask("@Bella what is Judy's favourite gift?", "w1");
    expect(off.restricted).toBe(true); expect(off.prompt).not.toContain("Bluefin-D104");
    // Alvin's mirrored answer to w1 wakes Bella too, over the relay and a moment later. If that turn starts after the switch is on it
    // is the unrelaxed turn that sees the fact (and saves the session, so w2 resumes without it: #373). Let it end before the switch.
    await expect.poll(async () => (await tB()).some((t) => t.agentId === bella.id && t.prompt.includes("echo: @Bella what is Judy's favourite gift?")), { timeout: 30_000 }).toBe(true);
    await settle();
    expect((await B.request.put("/api/safety/relaxed", { data: { on: true }, headers: { "x-csrf-token": B.csrf } })).status()).toBe(200);
    const on = await ask("@Bella and now, Judy's favourite gift?", "w2");
    expect(on.restricted).toBe(false); expect(on.prompt).toContain("Bluefin-D104");
    // The fake records a turn when it starts and fills toolResults as its calls end (fake-provider.ts): wait for the remember call,
    // not just the prompt, or a fast poll reads [] (the flake on 6077e4a2's e2e).
    await expect.poll(async () => ((await tB()).find((t) => t.agentId === bella.id && t.prompt.includes("Judy's favourite gift?") && t.prompt === on.prompt)?.toolResults ?? []).map((t) => `${t.name}:${t.ok}`), { timeout: 30_000 }).toEqual(["remember:true"]);
    expect((await B.request.put("/api/safety/relaxed", { data: { on: false }, headers: { "x-csrf-token": B.csrf } })).status()).toBe(200);
    const again = await ask("@Bella once more?", "w3");
    expect(again.restricted).toBe(true); expect(again.prompt).not.toContain("Bluefin-D104");
    console.log(`D104 walk: off restricted=${off.restricted}, on restricted=${on.restricted} (fact seen, remember ok), off again restricted=${again.restricted}`);
  });

  test("D105 walk: B's owner posts in the shared room; A shows it under B's org, tainted, and A's agent answers in a tainted turn", async ({ page }) => {
    type M = { text: string; senderRole: string; senderName?: string; senderOrg?: string; tainted?: boolean };
    const roomId = ((await (await A.request.get("/api/conversations")).json()) as { conversations: Array<{ id: string; title?: string }> }).conversations.find((c) => c.title === "D101 walk")!.id;
    const mirror = ((await (await B.request.get("/api/conversations")).json()) as { conversations: Array<{ id: string; title?: string }> }).conversations.find((c) => c.title === "D101 walk")!.id;
    const tA = async () => (JSON.parse((await a.control("GET", "/api/test/turns")).body) as { turns: Array<{ prompt: string; toolResults?: Array<{ name: string; ok: boolean }> }> }).turns;
    { const r = await a.control("POST", "/api/test/script", { replies: [{ text: "Alvin answers the guest", tools: [{ name: "remember", args: { text: "HOST-NOTE" } }] }] }); expect(r.status, r.body).toBe(200); }
    const r = await post(B, `/api/conversations/${mirror}/messages`, { text: "Hi from the bravo owner", clientMessageId: "w105" });
    expect(r.status(), await r.text()).toBe(201);
    // D128: the 201 means the post is stored on B as pending; A has it once the host answered, a moment later.
    const shownOnA = async () => ((await (await A.request.get(`/api/conversations/${roomId}/messages`)).json()) as { messages: M[] }).messages.find((m) => m.text === "Hi from the bravo owner");
    await expect.poll(async () => !!(await shownOnA()), { timeout: 30_000 }).toBe(true);
    const shown = await shownOnA();
    expect(shown?.senderRole).toBe("member"); expect(shown?.senderOrg).toBeTruthy(); expect(shown?.tainted).toBe(true);
    let turn: Awaited<ReturnType<typeof tA>>[number] | undefined;
    await expect.poll(async () => { turn = (await tA()).find((t) => t.prompt.includes("Hi from the bravo owner")); return !!turn; }, { timeout: 30_000 }).toBe(true);
    await expect.poll(async () => (await tA()).find((t) => t.prompt.includes("Hi from the bravo owner"))?.toolResults?.map((x) => `${x.name}:${x.ok}`).join(), { timeout: 30_000 }).toBe("remember:false");
    await expect.poll(async () => ((await (await B.request.get(`/api/conversations/${mirror}/messages`)).json()) as { messages: M[] }).messages.some((m) => m.text === "Alvin answers the guest"), { timeout: 30_000 }).toBe(true);
    const own = ((await (await B.request.get(`/api/conversations/${mirror}/messages`)).json()) as { messages: M[] }).messages.filter((m) => m.text === "Hi from the bravo owner").map((m) => m.senderRole);
    expect(own).toEqual(["owner"]);
    for (const w of [1280, 390]) {
      await page.context().clearCookies(); await page.context().addCookies(B.cookies);
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
      await page.goto(`${b.base()}/c/${mirror}`);
      await expect(page.getByText("Alvin answers the guest").first()).toBeVisible({ timeout: 15_000 });
      const box = page.getByRole("textbox").last();
      await expect(box).toBeVisible();
      await box.fill(`typed at ${w}`); await box.press("Enter");
      await expect(page.getByText(`typed at ${w}`).first()).toBeVisible({ timeout: 15_000 });
      await expect(box).toHaveValue("");
      await expect.poll(async () => ((await (await B.request.get(`/api/conversations/${mirror}/messages`)).json()) as { messages: M[] }).messages.some((m) => m.text === `typed at ${w}`)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
      await expect(page.getByText(/not sent/i)).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath(`b-mirror-${w}.png`) });
      await page.context().clearCookies(); await page.context().addCookies(A.cookies);
      await page.goto(`${a.base()}/c/${roomId}`);
      await expect(page.getByText(`typed at ${w}`).first()).toBeVisible({ timeout: 15_000 });
      await page.screenshot({ path: test.info().outputPath(`a-room-${w}.png`) });
    }
    console.log(`D105 walk: host shows ${shown?.senderRole} of org ${shown?.senderOrg ? "set" : "none"} tainted=${shown?.tainted}; host agent's remember refused; answer reached the guest; guest copy once`);
  });

  test("D105 walk (UI): B's owner types in the mirror's message box at 390 and 1280; A's room shows it from B's Orcie", async ({ page }) => {
    const roomId = ((await (await A.request.get("/api/conversations")).json()) as { conversations: Array<{ id: string; title?: string }> }).conversations.find((c) => c.title === "D101 walk")!.id;
    const mirror = ((await (await B.request.get("/api/conversations")).json()) as { conversations: Array<{ id: string; title?: string }> }).conversations.find((c) => c.title === "D101 walk")!.id;
    await page.context().addCookies(B.cookies);
    for (const w of [390, 1280]) {
      const text = `Hello from the guest owner at ${w}`;
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
      await page.goto(`${b.base()}/c/${mirror}`);
      // The mirror bar is a compact one-line notice, with the box under it and the controls in the room-header menu.
      await expect(page.getByTestId("mirror-line")).toContainText("Shared room from");
      await expect(page.getByTestId("mirror-add")).toHaveCount(0);
      await expect(page.getByTestId("mirror-menu")).toBeVisible();
      const box = page.getByTestId("mirror-composer-input");
      await expect(box).toBeVisible();
      await expect(page.getByTestId("mirror-composer-attach")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      const answered = page.waitForResponse((r) => r.url().endsWith(`/api/conversations/${mirror}/messages`) && r.request().method() === "POST");
      await box.fill(text); await box.press("Enter");
      expect((await answered).status()).toBe(201);
      await expect(page.getByTestId("pending-reason")).toHaveCount(0);
      await expect(page.locator("main")).toContainText(text);
      await page.screenshot({ path: test.info().outputPath(`d105-b-mirror-${w}.png`) });
      let got: Record<string, unknown> | undefined;
      await expect.poll(async () => {
        const ms = ((await (await A.request.get(`/api/conversations/${roomId}/messages`)).json()) as { messages: Array<Record<string, unknown>> }).messages;
        got = ms.find((m) => m["text"] === text); return !!got;
      }, { timeout: 30_000 }).toBe(true);
      expect({ name: got!["senderName"], org: got!["senderOrg"] }).toEqual({ name: "Owner", org: "d101-bravo" });
      await expect.poll(async () => {
        const ms = ((await (await B.request.get(`/api/conversations/${mirror}/messages`)).json()) as { messages: Array<Record<string, unknown>> }).messages;
        return ms.some((m) => m["senderName"] === "Bella" && String(m["text"]).includes(text));
      }, { timeout: 30_000 }).toBe(true);
      console.log(`D105 walk ${w}: host copy ${JSON.stringify({ senderRole: got!["senderRole"], senderName: got!["senderName"], org: got!["senderOrg"] })}`);
    }
  });
  test("D105 name: B's owner sets 'Your name in shared rooms' in Settings at 390; A shows that name with B's org; Clear goes back to Owner", async ({ page }) => {
    const roomId = ((await (await A.request.get("/api/conversations")).json()) as { conversations: Array<{ id: string; title?: string }> }).conversations.find((c) => c.title === "D101 walk")!.id;
    const mirror = ((await (await B.request.get("/api/conversations")).json()) as { conversations: Array<{ id: string; title?: string }> }).conversations.find((c) => c.title === "D101 walk")!.id;
    await page.context().addCookies(B.cookies);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${b.base()}/settings/connections`);
    const input = page.getByTestId("shared-name-input");
    await expect(input).toHaveValue("");
    await input.fill("  Sam Guest  ");
    await page.getByTestId("shared-name-save").click();
    await expect(page.getByTestId("shared-name-note")).toHaveText("Saved. Your next posts in shared rooms use it.");
    await expect(input).toHaveValue("Sam Guest");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.getByTestId("shared-name").screenshot({ path: test.info().outputPath("d105-name-390.png") });
    const hostCopy = async (text: string) => {
      let got: Record<string, unknown> | undefined;
      await expect.poll(async () => {
        const ms = ((await (await A.request.get(`/api/conversations/${roomId}/messages`)).json()) as { messages: Array<Record<string, unknown>> }).messages;
        got = ms.find((m) => m["text"] === text); return !!got;
      }, { timeout: 30_000 }).toBe(true);
      return { name: got!["senderName"], org: got!["senderOrg"] };
    };
    expect((await post(B, `/api/conversations/${mirror}/messages`, { text: "Named post", clientMessageId: "w-name-1" })).status()).toBe(201);
    expect(await hostCopy("Named post")).toEqual({ name: "Sam Guest", org: "d101-bravo" });
    await page.reload();
    await expect(input).toHaveValue("Sam Guest");
    await page.getByTestId("shared-name-clear").click();
    await expect(page.getByTestId("shared-name-note")).toHaveText("Cleared. Your posts in shared rooms use your own name in this Orcie.");
    await expect(input).toHaveValue("");
    expect((await post(B, `/api/conversations/${mirror}/messages`, { text: "Unnamed post", clientMessageId: "w-name-2" })).status()).toBe(201);
    expect(await hostCopy("Unnamed post")).toEqual({ name: "Owner", org: "d101-bravo" });
    // A refused name stays unsaved with the reason (the server refuses invisible characters).
    await input.fill("Sam\u200bGuest");
    await page.getByTestId("shared-name-save").click();
    await expect(page.getByTestId("shared-name-note")).toContainText("Use a plain name");
    // An email address is refused too (backend 17b17a98), so the owner's address can't reach other Orcies.
    await input.fill("sam@example.org");
    await page.getByTestId("shared-name-save").click();
    await expect(page.getByTestId("shared-name-note")).toContainText("not an email address");
    // Commander on 1ad806e6: the refusal reads red, not body colour.
    expect(await page.getByTestId("shared-name-note").evaluate((el) => getComputedStyle(el).color)).toMatch(/^rgb\((1[5-9]\d|2\d\d), (\d|[1-9]\d), (\d|[1-9]\d)\)$/);
    expect((((await (await B.request.get("/api/settings/room-name")).json()) as { name: string | null }).name)).toBeNull();
  });
});

// D128 slow-host walk (commander): host A holds every room.post_result for 12 s (ORCIE_TEST_ROOM_POST_DELAY_MS), so B's owner sees the
// post pending past 10 s and then delivered once; a Retry with the same clientMessageId stores it once; with the host stopped the
// post fails ("Not sent.") and Delete removes it. B's pending window is cut to 15 s (ORCIE_TEST_ROOM_POST_WINDOW_MS) for the last part.
test.describe("D128 walk: a slow host", () => {
  test.describe.configure({ mode: "serial" });
  type M = { seq: number; text: string; senderRole: string; clientMessageId?: string; delivery?: string; deliveryFailure?: string };
  let lc: LocalCloud, a: OwnServer, b: OwnServer, A: Owner, B: Owner, roomId = "", mirror = "";
  const listB = async () => ((await (await B.request.get(`/api/conversations/${mirror}/messages`)).json()) as { messages: M[] }).messages;
  const listA = async () => ((await (await A.request.get(`/api/conversations/${roomId}/messages`)).json()) as { messages: M[] }).messages;
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    lc = await startLocalCloud();
    a = ownServer("d128-w-a", { ...lc.env(), ...POLL, ORCIE_TEST_ROOM_POST_DELAY_MS: "12000" });
    b = ownServer("d128-w-b", { ...lc.env(), ...POLL, ORCIE_TEST_ROOM_POST_WINDOW_MS: "15000" });
    await a.setup(); await b.setup();
    A = await a.owner(); B = await b.owner();
    await lc.link(a, "d128-alpha", {}, A); await lc.link(b, "d128-bravo", {}, B);
    expect((await post(A, "/api/peers/invites", { name: "d128-bravo" })).status()).toBe(201);
    await expect.poll(async () => (await invites(B)).find((i) => i.direction === "in")?.state, { timeout: 20_000 }).toBe("code");
    expect((await post(B, `/api/peers/invites/${(await invites(B)).find((i) => i.direction === "in")!.id}/accept`)).status()).toBeLessThan(300);
    await expect.poll(async () => (await peers(A)).map((p) => p.state).join(), { timeout: 30_000 }).toMatch(/active/);
    await expect.poll(async () => (await peers(B)).map((p) => p.state).join(), { timeout: 30_000 }).toMatch(/active/);
    const mk = async (o: Owner, name: string) => { const r = await post(o, "/api/agents", { name, providerId: "fake" }); expect(r.status(), await r.text()).toBe(201); return ((await r.json()) as { id: string }).id; };
    const agentA = await mk(A, "Alma"), agentB = await mk(B, "Berta");
    const room = await post(A, "/api/rooms", { title: "D128 walk", agentIds: [agentA] });
    expect(room.status(), await room.text()).toBe(201);
    roomId = ((await room.json()) as { id: string }).id;
    await expect.poll(async () => ((await (await A.request.get("/api/peers")).json()) as { peers: { connected?: boolean }[] }).peers[0]?.connected, { timeout: 40_000 }).toBe(true);
    expect((await post(A, `/api/conversations/${roomId}/peers`, { peerId: (await peers(A))[0]!.id })).status()).toBeLessThan(300);
    // #198: the invite waits for B's owner.
    await expect.poll(async () => ((await (await B.request.get("/api/peers/rooms/pending")).json()) as { pending: { kind: string; roomId: string }[] }).pending.some((p) => p.kind === "invite" && p.roomId === roomId), { timeout: 30_000 }).toBe(true);
    const invId = ((await (await B.request.get("/api/peers/rooms/pending")).json()) as { pending: { id: number; kind: string; roomId: string }[] }).pending.find((p) => p.kind === "invite" && p.roomId === roomId)!.id;
    expect((await post(B, `/api/peers/rooms/pending/${invId}/answer`, { accept: true })).status()).toBeLessThan(300);
    await expect.poll(async () => {
      const cs = ((await (await B.request.get("/api/conversations")).json()) as { conversations: { id: string; title?: string }[] }).conversations;
      mirror = cs.find((c) => c.title === "D128 walk")?.id ?? ""; return mirror;
    }, { timeout: 30_000 }).not.toBe("");
    expect((await post(B, `/api/conversations/${mirror}/mirror/agents`, { agentId: agentB })).status()).toBeLessThan(300);
    await expect.poll(async () => {
      const cs = ((await (await A.request.get("/api/conversations")).json()) as { conversations: { id: string; remoteMembers?: { name: string }[] }[] }).conversations;
      return cs.find((c) => c.id === roomId)?.remoteMembers?.map((m) => m.name).join(",") ?? "";
    }, { timeout: 30_000 }).toContain("Berta");
  });
  test.afterAll(async () => { await a?.teardown(); await b?.teardown(); await lc?.stop(); });

  test("a post stays pending past 10 s, is delivered once; Retry with the same clientMessageId stores it once", async () => {
    test.setTimeout(120_000);
    const t0 = Date.now();
    const r = await post(B, `/api/conversations/${mirror}/messages`, { text: "slow hello", clientMessageId: "slow-1" });
    expect(r.status(), await r.text()).toBe(201);
    await expect.poll(async () => (await listB()).find((m) => m.clientMessageId === "slow-1")?.delivery).toBe("pending");
    await new Promise((res) => setTimeout(res, 10_500 - (Date.now() - t0)));
    expect((await listB()).find((m) => m.clientMessageId === "slow-1")?.delivery, "still pending after 10 s").toBe("pending");
    // The host holds only its answer: it already has the post, B has not heard so.
    expect((await listA()).filter((m) => m.text === "slow hello"), "host has it once while B is pending").toHaveLength(1);
    await expect.poll(async () => (await listB()).find((m) => m.clientMessageId === "slow-1")?.delivery, { timeout: 40_000 }).toBe("delivered");
    expect((await listB()).filter((m) => m.text === "slow hello")).toHaveLength(1);
    await expect.poll(async () => (await listA()).filter((m) => m.text === "slow hello").length, { timeout: 20_000 }).toBe(1);
    // A second send with the same id (what Retry sends) is not a second line, on either side.
    await post(B, `/api/conversations/${mirror}/messages`, { text: "slow hello", clientMessageId: "slow-1" });
    await new Promise((res) => setTimeout(res, 1500));
    expect((await listB()).filter((m) => m.text === "slow hello")).toHaveLength(1);
    expect((await listA()).filter((m) => m.text === "slow hello")).toHaveLength(1);
  });

  test("with the host stopped the post fails as Not sent, and Delete removes it", async () => {
    test.setTimeout(120_000);
    await a.stop();
    const r = await post(B, `/api/conversations/${mirror}/messages`, { text: "nobody home", clientMessageId: "gone-1" });
    expect(r.status(), await r.text()).toBe(201);
    await expect.poll(async () => (await listB()).find((m) => m.clientMessageId === "gone-1")?.delivery, { timeout: 60_000 }).toBe("failed");
    const failed = (await listB()).find((m) => m.clientMessageId === "gone-1")!;
    expect(failed.deliveryFailure).toBeTruthy();
    const del = await B.request.delete(`/api/conversations/${mirror}/messages/${failed.seq}`, { headers: { "x-csrf-token": B.csrf } });
    expect(del.status(), await del.text()).toBeLessThan(300);
    expect((await listB()).some((m) => m.clientMessageId === "gone-1")).toBe(false);
  });
});
