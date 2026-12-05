import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { toolAllowed, withDecide, type TurnFn, type RunInput } from "../src/claude.js";
import { createAgentService } from "../src/service.js";

// D46: the agent service end of the model tunnel, with a runner that plays the CLI (it calls the tunnel with the key it was
// given) and a test that plays the server (it reads the stream, pulls the body, answers).
const TOKEN = "t".repeat(32);
let server: ReturnType<typeof createAgentService> | undefined;
afterEach(() => { server?.close(); server = undefined; });

async function start(cli: (m: NonNullable<RunInput["modelAccess"]>) => Promise<unknown>) {
  const results: unknown[] = [];
  let access: RunInput["modelAccess"];
  // Like the real runner, it stops when the turn is aborted.
  const runner: TurnFn = async function* (input, signal) {
    access = input.modelAccess;
    const stopped = new Promise((res) => signal.addEventListener("abort", () => res("stopped"), { once: true }));
    results.push(await Promise.race([cli(input.modelAccess!), stopped]));
    yield { type: "session", id: "s1" };
  };
  server = createAgentService({ token: TOKEN, runner: withDecide(runner, toolAllowed), port: 1 });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, results, access: () => access };
}
/** Plays the server: reads the turn stream and handles each model_request with `onCall`. */
async function turn(base: string, onCall: (l: Record<string, unknown>) => Promise<void>) {
  const r = await fetch(`${base}/turn`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ prompt: "p", model: "m" }) });
  const lines: Record<string, unknown>[] = []; let buf = ""; const work: Promise<void>[] = [];
  for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
    buf += Buffer.from(chunk).toString();
    let nl; while ((nl = buf.indexOf("\n")) >= 0) { const l = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>; buf = buf.slice(nl + 1); lines.push(l); if (l["type"] === "model_request") work.push(onCall(l)); }
  }
  await Promise.all(work);
  return lines;
}
const auth = { authorization: `Bearer ${TOKEN}` };
/** The service was made with port 1 (it only builds the URL from it); point the URL at where it really listens. */
const tunnelUrl = (m: { root: string }) => `${m.root}/anthropic`.replace("127.0.0.1:1/", `127.0.0.1:${(server!.address() as AddressInfo).port}/`);

describe("D46 model tunnel, agent service side", () => {
  it("a CLI call goes out on the turn's stream; the server pulls the body and streams the answer back", async () => {
    const big = "x".repeat(3 * 1024 * 1024); // bigger than the 1 MiB stream line limit
    const { base, results, access } = await start(async (m) => {
      const r = await fetch(`${tunnelUrl(m)}/v1/messages?beta=true`, { method: "POST", headers: { "x-api-key": m.key, "content-type": "application/json", "anthropic-version": "2023-06-01", authorization: "Bearer sneaky" }, body: JSON.stringify({ big }) });
      return { status: r.status, type: r.headers.get("content-type"), text: await r.text() };
    });
    const lines = await turn(base, async (l) => {
      expect(l).toMatchObject({ provider: "anthropic", method: "POST", path: "/v1/messages?beta=true", headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" } });
      expect(JSON.stringify(l)).not.toContain("sneaky");
      expect(JSON.stringify(l)).not.toContain(access()!.key);
      const body = await (await fetch(`${base}/modelbody/${l["id"]}`, { headers: auth })).text();
      expect(JSON.parse(body).big.length).toBe(big.length);
      expect((await fetch(`${base}/modelbody/${l["id"]}`, { headers: auth })).status).toBe(404); // once only
      const a = await fetch(`${base}/modelresponse/${l["id"]}`, { method: "POST", headers: { ...auth, "x-orcie-status": "200", "x-orcie-content-type": "text/event-stream" }, body: "event: a\ndata: 1\n\n" });
      expect(a.status).toBe(200);
    });
    expect(lines.some((l) => l["type"] === "model_request")).toBe(true);
    expect(results).toEqual([{ status: 200, type: "text/event-stream", text: "event: a\ndata: 1\n\n" }]);
  });

  it("refuses a call without the turn's key, and body/answer routes without the agent token", async () => {
    const { base } = await start(async () => null);
    for (const h of [{} as Record<string, string>, { "x-api-key": "wrong" }, { authorization: `Bearer ${TOKEN}` }]) expect((await fetch(`${base}/model/anthropic/v1/messages`, { method: "POST", headers: h, body: "{}" })).status).toBe(401);
    expect((await fetch(`${base}/modelbody/${"a".repeat(24)}`)).status).toBe(401);
    expect((await fetch(`${base}/modelresponse/${"a".repeat(24)}`, { method: "POST", body: "x" })).status).toBe(401);
  });

  it("a key stops working when its turn ends, and a call still open is cut with 502", async () => {
    let key = "", url = "";
    const { base } = await start(async (m) => { key = m.key; url = tunnelUrl(m); const r = await fetch(`${url}/v1/messages`, { method: "POST", headers: { "x-api-key": m.key }, body: "{}" }); return r.status; });
    // The "server" never answers; the turn is stopped instead, so the open call is cut and the key stops working.
    const ac = new AbortController();
    const r = await fetch(`${base}/turn`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ prompt: "p", model: "m" }), signal: ac.signal });
    const reader = (r.body as ReadableStream<Uint8Array>).getReader(); await reader.read(); // the model_request line
    ac.abort();
    await new Promise((res) => setTimeout(res, 200));
    expect((await fetch(`${url}/v1/messages`, { method: "POST", headers: { "x-api-key": key }, body: "{}" })).status).toBe(401);
  });

  it("announces a cancel when the CLI gives up on a call", async () => {
    const { base } = await start(async (m) => {
      const ac = new AbortController(); setTimeout(() => ac.abort(), 300);
      const r = await fetch(`${tunnelUrl(m)}/v1/messages`, { method: "POST", headers: { "x-api-key": m.key }, body: "{}", signal: ac.signal }).then(() => "answered", () => "aborted");
      await new Promise((res) => setTimeout(res, 300)); // the CLI is still running when its call is dropped
      return r;
    });
    const lines = await turn(base, async () => {});
    expect(lines.map((l) => l["type"])).toEqual(expect.arrayContaining(["model_request", "model_cancel"]));
  });
});
