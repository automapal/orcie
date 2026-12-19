import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { withDecide, type Runner } from "../src/claude.js";
import { createAgentService } from "../src/service.js";

const TOKEN = "t".repeat(32);
const auth = { authorization: `Bearer ${TOKEN}` };
let server: ReturnType<typeof createAgentService> | undefined;
afterEach(() => { server?.close(); server = undefined; });

async function start(dshDecide: () => boolean) {
  let release: () => void = () => {};
  const hold = new Promise<void>((r) => { release = r; });
  let releaseDefault: () => void = () => {};
  const defaultHold = new Promise<void>((r) => { releaseDefault = r; });
  let dshHookToken = "";
  let defaultHookToken = "";
  const defaultRunner: Runner = withDecide(async function* (input) {
    defaultHookToken = input.hook?.token ?? "";
    yield { type: "session", id: "default-session" };
    await defaultHold;
    yield { type: "text", text: "from the default runner" };
  }, () => true);
  const dshRunner: Runner = withDecide(async function* (input) {
    dshHookToken = input.hook?.token ?? "";
    yield { type: "session", id: "dsh-session" };
    await hold;
    yield { type: "text", text: "from the dsh runner" };
  }, dshDecide, { restricted: true });
  server = createAgentService({ token: TOKEN, runner: defaultRunner, runners: { dsh: dshRunner }, port: 1 });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, release: () => release(), releaseDefault: () => releaseDefault(), hookToken: () => dshHookToken, defaultHookToken: () => defaultHookToken };
}

async function* lineStream(r: Response): AsyncGenerator<Record<string, unknown>> {
  const reader = (r.body as ReadableStream<Uint8Array>).getReader();
  const dec = new TextDecoder(); let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) { yield JSON.parse(buf.slice(0, nl)) as Record<string, unknown>; buf = buf.slice(nl + 1); }
  }
  if (buf.trim()) yield JSON.parse(buf) as Record<string, unknown>;
}

const post = (base: string, path: string, body: object) =>
  fetch(`${base}${path}`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) });

describe("D150 runtime selection in the agent service", () => {
  it("runtime names the runner; no runtime keeps the default; an unknown one is refused", async () => {
    const s = await start(() => true);
    const rd = await post(s.base, "/turn", { prompt: "p", model: "m", runtime: "dsh" });
    s.release();
    const d: Record<string, unknown>[] = [];
    for await (const l of lineStream(rd)) d.push(l);
    expect(d.find((l) => l["type"] === "session")).toEqual({ type: "session", id: "dsh-session" });
    const rf = await post(s.base, "/turn", { prompt: "p", model: "m" });
    const fallbackIt = lineStream(rf);
    expect((await fallbackIt.next()).value).toEqual({ type: "session", id: "default-session" });
    s.releaseDefault();
    for await (const _ of fallbackIt) { /* drain */ }
    expect((await post(s.base, "/turn", { prompt: "p", model: "m", runtime: "nope" })).status).toBe(400);
    expect((await post(s.base, "/turn", { prompt: "p", model: "m", runtime: "bad runtime!" })).status).toBe(400);
  });

  it("/capabilities answers for the named runtime (and the default without one)", async () => {
    const s = await start(() => true);
    expect(await (await fetch(`${s.base}/capabilities`)).json()).toEqual({ restricted: false });
    expect(await (await fetch(`${s.base}/capabilities?runtime=dsh`)).json()).toEqual({ restricted: true });
    expect(await (await fetch(`${s.base}/capabilities?runtime=nope`)).json()).toEqual({ restricted: false });
  });

  it("/decide asks the selected runtime's tool rule", async () => {
    const s = await start(() => false);
    const r = await post(s.base, "/turn", { prompt: "p", model: "m", runtime: "dsh" });
    const it = lineStream(r);
    const first = await it.next();
    expect(first.value).toEqual({ type: "session", id: "dsh-session" });
    // The runner has captured the hook token by the time its session line is read; ask as the hook does.
    const d = await fetch(`${s.base}/decide`, { method: "POST", headers: { authorization: `Bearer ${s.hookToken()}`, "content-type": "application/json" }, body: JSON.stringify({ tool: "read" }) });
    expect(await d.json()).toMatchObject({ allow: false });
    s.release();
    for await (const _ of it) { /* drain the rest of the turn */ }
    // The default runner's rule is a different function: on its turn the same call is allowed.
    const rf = await post(s.base, "/turn", { prompt: "p", model: "m" });
    const defaultIt = lineStream(rf);
    await defaultIt.next();
    const a = await fetch(`${s.base}/decide`, { method: "POST", headers: { authorization: `Bearer ${s.defaultHookToken()}`, "content-type": "application/json" }, body: JSON.stringify({ tool: "read" }) });
    expect(await a.json()).toEqual({ allow: true });
    s.releaseDefault();
    for await (const _ of defaultIt) { /* drain */ }
  });
});
