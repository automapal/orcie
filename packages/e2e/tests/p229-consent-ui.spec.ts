import { expect, test, type Page, type Route } from "@playwright/test";
import { CSRF, ECHO_DM, signInAsOwner } from "./helpers";

// #229 slice 2 web: a connected service agent is added only after the owner allows it (its DM when it is connected, a room
// when it joins), the dialog names the host its messages go to, and its posts carry the "untrusted reply" mark. At 1280 and
// 390, in English and 简体中文. The server slice lags this branch, so /api/connectors is answered here, "echo" is dressed as
// a connected agent in GET /api/agents, and the consent fields are checked and then left out of what reaches the server.
// Rooms, membership and echo's replies are the real server's. Author: automapal-orcie-fe-3.

const HOST = "agent.example.com";
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

async function stub(page: Page) {
  const sent = { connect: [] as unknown[], rooms: [] as unknown[], members: [] as unknown[] };
  await page.route((u) => u.pathname === "/api/agents" && u.search === "", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch();
    const body = (await res.json()) as { agents: { id: string }[] };
    return json(route, { ...body, agents: body.agents.map((a) => (a.id === "echo" ? { ...a, connector: { service: "Example Agents", host: HOST } } : a)) });
  });
  await page.route((u) => u.pathname === "/api/connectors", async (route) => {
    if (route.request().method() === "GET") return json(route, []);
    const b = route.request().postDataJSON() as { name: string };
    sent.connect.push(b);
    return json(route, { id: "c1", name: b.name, host: HOST, status: "connected" });
  });
  // Seen, then passed on without the slice 2 field, so a server that predates it answers as it does today.
  const passOn = (list: unknown[], field: string) => async (route: Route) => {
    if (route.request().method() !== "POST") return route.continue();
    const b = route.request().postDataJSON() as Record<string, unknown>;
    list.push(b);
    const { [field]: _drop, ...rest } = b;
    return route.continue({ postData: JSON.stringify(rest) });
  };
  await page.route((u) => u.pathname === "/api/rooms", passOn(sent.rooms, "connectorConsent"));
  await page.route((u) => /^\/api\/rooms\/[^/]+\/members$/.test(u.pathname), passOn(sent.members, "consent"));
  return sent;
}

async function consent(page: Page, where: "dm" | "room", zh: boolean, shot: string, info: import("@playwright/test").TestInfo) {
  const dlg = page.getByRole("alertdialog");
  await expect(dlg).toBeVisible();
  await expect(dlg).toHaveAttribute("data-where", where);
  await expect(dlg).toContainText(HOST);
  await expect(page.getByTestId("connector-consent-no")).toBeFocused();
  if (zh) await expect(dlg).not.toContainText(/Allow|Cancel|untrusted|Continue/);
  // The dialog fits the screen: both buttons visible without scrolling sideways.
  for (const id of ["connector-consent-no", "connector-consent-yes"]) await expect(page.getByTestId(id)).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await info.attach(shot, { body: await page.screenshot(), contentType: "image/png" });
}

for (const [locale, width, height] of [["en", 1280, 800], ["en", 390, 844], ["zh-CN", 1280, 800], ["zh-CN", 390, 844]] as const) {
  const zh = locale === "zh-CN";
  test(`connected agent consent and untrusted mark at ${locale} ${width}`, async ({ page }, info) => {
    const s = await signInAsOwner(page.request);
    await page.setViewportSize({ width, height });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const sent = await stub(page);

    // 1. Connecting asks about the DM first; Cancel sends nothing, Allow sends consent for the DM.
    await page.goto("/settings/safety");
    await page.getByTestId("connect-name").fill("Acme");
    await page.getByTestId("connect-endpoint").fill(`https://${HOST}/v1`);
    await page.getByTestId("connect-credential").fill("sk-e2e-secret");
    await page.getByTestId("connect-submit").click();
    await consent(page, "dm", zh, `dm-${locale}-${width}`, info);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByTestId("connect-submit")).toBeFocused(); // focus goes back where it was
    expect(sent.connect).toHaveLength(0);
    await page.getByTestId("connect-submit").click();
    await page.getByTestId("connector-consent-yes").click();
    await expect(page.getByTestId("connector-card")).toBeVisible();
    expect(sent.connect).toEqual([{ name: "Acme", endpoint: `https://${HOST}/v1`, credential: "sk-e2e-secret", consent: { dm: true } }]);
    await expect(page.getByTestId("connect-credential")).toHaveValue("");

    // 2. A new room with the connected agent asks about that room; Allow creates it and says who was allowed.
    const title = `svc ${letters()}`;
    await page.goto("/");
    await page.getByTestId("new-room").click();
    await page.getByTestId("room-title").fill(title);
    await page.getByRole("checkbox", { name: "echo", exact: true }).check();
    await page.getByTestId("room-create").click();
    await consent(page, "room", zh, `room-create-${locale}-${width}`, info);
    await expect(page.getByRole("alertdialog")).toContainText(title);
    await page.getByTestId("connector-consent-yes").click();
    await expect(page.getByTestId("room-agents")).toBeVisible();
    expect(sent.rooms).toEqual([expect.objectContaining({ title, agentIds: ["echo"], connectorConsent: ["echo"] })]);

    // 3. Adding it to a room from the Agents list asks too; Cancel keeps the list open and adds nothing.
    await page.getByTestId("room-agents").click();
    const echoBox = page.getByTestId("room-agents-menu").getByRole("checkbox", { name: "echo", exact: true });
    await echoBox.uncheck();
    await expect(echoBox).not.toBeChecked();
    await echoBox.click();
    await consent(page, "room", zh, `room-add-${locale}-${width}`, info);
    await page.getByTestId("connector-consent-no").click();
    await expect(page.getByTestId("room-agents-menu")).toBeVisible();
    await expect(echoBox).not.toBeChecked();
    expect(sent.members).toHaveLength(0);
    await echoBox.click();
    await page.getByTestId("connector-consent-yes").click();
    await expect(echoBox).toBeChecked();
    expect(sent.members).toEqual([{ agentId: "echo", consent: true }]);

    // 4. Its replies carry the untrusted mark, in the owner's own words.
    const text = `hello ${letters()}`;
    await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text, clientMessageId: `p229-${letters()}` }, headers: { [CSRF]: s.csrfToken } });
    await page.goto(`/c/${ECHO_DM}`);
    const reply = page.getByTestId("message").filter({ hasText: `echo: ${text}` });
    await expect(reply.getByTestId("connected-untrusted")).toHaveText(zh ? /不可信/ : "untrusted reply", { timeout: 20_000 });
    await expect(page.getByTestId("message").filter({ hasText: text }).first().getByTestId("connected-untrusted")).toHaveCount(0);
    await info.attach(`mark-${locale}-${width}`, { body: await page.screenshot(), contentType: "image/png" });
  });
}
