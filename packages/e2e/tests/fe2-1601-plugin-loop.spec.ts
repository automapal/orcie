// #1601 box 5 [automapal-orcie-fe-2]: the whole plugin loop in a browser, on a server of the spec's own with a real plugin process.
// There is no Docker here, so the server runs with ORCIE_TEST_PLUGIN_HOST=1 (test login only): the package's entry runs as a plain
// `node` child. The plugin is a small JSON-RPC script that acts like packages/server/test/plugins/1601-e2e.test.ts's FakePlugin:
// it registers notify dm, hooks inbound and messages chat, and on each hook call posts the hook's text to its room.
// Steps: install through Settings (the unsigned tick, the room picked for messages chat) -> the plugin runs -> the target shows the
// room and can be set again (PUT /api/plugins/acme-chat/messages/chat/target) -> a hook call posts in the room, shown in the page,
// marked as the plugin's and tainted -> Remove through Settings -> nothing is left: no row, no hook, no notify channel, no target
// route. The room keeps the plugin's old posts.
import { expect, test, type APIRequestContext } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";
import { tar } from "./plugin-package";

const ID = "acme-chat";
const manifest = {
  id: ID, name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM" }], hooks: [{ path: "inbound" }], messages: [{ id: "chat", label: "Acme chat", as: ["self"] }] },
  net: [],
};
// CommonJS (no package.json in the package), newline-delimited JSON-RPC 2.0 on stdio.
const MAIN = String.raw`"use strict";
let next = 1, buf = "", thread;
const waiting = new Map();
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const call = (method, params) => new Promise((ok) => { const id = next++; waiting.set(id, ok); send({ jsonrpc: "2.0", id, method, params }); });
async function onHook(m) {
  const { text } = JSON.parse(Buffer.from(String(m.params.body), "base64").toString("utf8"));
  const r = await call("messages.post", Object.assign({ entry: "chat", text }, thread ? { thread } : {}));
  if (!thread && r.result && r.result.thread) thread = r.result.thread;
  const out = { seq: r.result ? r.result.seq : null, error: r.error && r.error.data ? r.error.data.code : null };
  send({ jsonrpc: "2.0", id: m.id, result: { status: 202, body: Buffer.from(JSON.stringify(out)).toString("base64") } });
}
function onLine(line) {
  const m = JSON.parse(line);
  if (typeof m.method !== "string") { const w = waiting.get(m.id); waiting.delete(m.id); if (w) w(m); return; }
  if (m.method === "hook.request") { void onHook(m); return; }
  send({ jsonrpc: "2.0", id: m.id, result: {} });
  if (m.method === "initialize") void (async () => {
    await call("register", { port: "notify", id: "dm", label: "Acme DM" });
    await call("register", { port: "hooks", path: "inbound" });
    await call("register", { port: "messages", id: "chat" });
    await call("ready", {});
  })();
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { buf += c; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) onLine(l); } });
process.stdin.on("end", () => process.exit(0));
`;
const pkg = tar([["orcie-plugin.json", JSON.stringify(manifest)], ["dist/", null], ["dist/main.js", MAIN]]);

const srv = ownServer("fe2-1601e", { ORCIE_TEST_PLUGIN_HOST: "1" });
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

type Message = { seq: number; text: string; viaPlugin?: string; viaPluginName?: string; tainted?: boolean; senderRole?: string };
const hook = (text: string) => fetch(`${srv.base()}/plugins/${ID}/hook/inbound`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
const plugins = async (api: APIRequestContext) => ((await (await api.get("/api/plugins")).json()) as { plugins: { id: string; state: string }[] }).plugins;
const channels = async (api: APIRequestContext) => ((await (await api.get("/api/me/notifications")).json()) as { channels: { id: string }[] }).channels.map((c) => c.id);
const messages = async (api: APIRequestContext, room: string) => ((await (await api.get(`/api/conversations/${room}/messages`)).json()) as { messages: Message[] }).messages;

test("install -> hook posts in the room -> Remove -> nothing left, with a real plugin process", async ({ page }) => {
  test.setTimeout(150_000);
  const { request: api, csrf, cookies } = await srv.owner();
  const H = { [CSRF]: csrf };
  const agent = await api.post("/api/agents", { data: { name: "Ada", providerId: "fake" }, headers: H });
  expect(agent.status(), await agent.text()).toBeLessThan(300);
  const ada = ((await agent.json()) as { id: string }).id;
  const made = await api.post("/api/rooms", { data: { title: "Acme support", agentIds: [ada] }, headers: H });
  expect(made.status(), await made.text()).toBeLessThan(300);
  const room = ((await made.json()) as { id: string }).id;
  const other = ((await (await api.post("/api/rooms", { data: { title: "Acme other", agentIds: [] }, headers: H })).json()) as { id: string }).id;

  await page.context().addCookies(cookies);
  await page.goto(`${srv.base()}/settings/connectors`);
  const block = page.getByTestId("plugins-installed");
  const row = block.locator(`[data-testid="plugins-row"][data-plugin="${ID}"]`);
  await expect(block.getByTestId("plugins-loading")).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect((await hook("before install")).status).toBe(404);

  // 1. Install: unsigned, so the tick; messages chat needs its room before Approve goes through.
  await page.getByTestId("plugins-install").click();
  await page.getByTestId("plugins-install-file").setInputFiles({ name: `${ID}-1.0.0.orcieplugin`, mimeType: "application/octet-stream", buffer: pkg });
  await page.getByTestId("plugins-install-check").click();
  const form = page.getByTestId("plugins-approve");
  await expect(form).toBeVisible();
  await form.getByTestId("plugins-approve-unsigned").check();
  await expect(form.getByTestId("plugins-messages-blocks")).toBeVisible();
  await expect(form.getByTestId("plugins-approve-submit")).toHaveAttribute("aria-disabled", "true");
  await form.locator('[data-testid="plugins-messages-target"][data-entry="chat"]').selectOption(room);
  await expect(form.getByTestId("plugins-messages-blocks")).toHaveCount(0);
  await form.getByTestId("plugins-approve-submit").click();
  await expect(form).toHaveCount(0);
  await expect(row).toHaveCount(1);

  // 2. The process starts, registers its ports and says ready.
  await expect.poll(async () => (await plugins(api)).find((p) => p.id === ID)?.state, { timeout: 30_000 }).toBe("running");
  expect(await channels(api)).toContain(`${ID}--dm`);

  // 3. The target: the row shows the room; the route sets it to another room and back.
  await page.reload();
  await row.getByTestId("plugins-settings").click();
  const target = row.locator('[data-testid="plugins-target"][data-entry="chat"]');
  await expect(target.getByTestId("plugins-target-state")).toHaveAttribute("data-has", "true");
  await expect(target.getByTestId("plugins-target-state")).toContainText("Acme support");
  const put = (conversationId: string) => api.put(`/api/plugins/${ID}/messages/chat/target`, { data: { target: { conversationId } }, headers: H });
  expect((await put(other)).status()).toBe(200);
  expect((await put(room)).status()).toBe(200);

  // 4. The loop: a hook call is posted in the room as the plugin's, tainted, and the room page shows it.
  const h = await hook("Customer 42: I can't log in");
  expect(h.status).toBe(202);
  const res = (await h.json()) as { seq: number | null; error: string | null };
  expect(res.error).toBeNull();
  expect(res.seq).toEqual(expect.any(Number));
  const post = (await messages(api, room)).find((m) => m.seq === res.seq);
  expect(post).toMatchObject({ text: "Customer 42: I can't log in", viaPlugin: ID, viaPluginName: "Acme Chat", tainted: true, senderRole: "member" });
  expect((await messages(api, other)).some((m) => m.viaPlugin === ID)).toBe(false);
  await page.goto(`${srv.base()}/c/${room}`);
  await expect(page.getByText("Customer 42: I can't log in").first()).toBeVisible();

  // 5. Remove through Settings (the owner passed two-step): the confirm shows first, Yes deletes it (DELETE /api/plugins/acme-chat).
  await page.goto(`${srv.base()}/settings/connectors`);
  await row.getByTestId("plugins-remove").click();
  await expect(row.getByTestId("plugins-remove-confirm")).toBeVisible();
  await row.getByTestId("plugins-remove-yes").click();
  await expect(row).toHaveCount(0);

  // 6. Nothing left: no row, no hook, no notify channel, no target route. The room keeps the post.
  await expect.poll(async () => (await plugins(api)).map((p) => p.id)).not.toContain(ID);
  expect((await hook("after remove")).status).toBe(404);
  expect(await channels(api)).not.toContain(`${ID}--dm`);
  expect((await put(room)).status()).toBe(404);
  const kept = await messages(api, room);
  expect(kept.filter((m) => m.viaPlugin === ID).map((m) => m.text)).toEqual(["Customer 42: I can't log in"]);
  expect(kept.some((m) => m.text === "after remove")).toBe(false);
  await page.reload();
  await expect(row).toHaveCount(0);
});
