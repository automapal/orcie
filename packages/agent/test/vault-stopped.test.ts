// D69 follow-up: a vault_get in one turn clears the container, the agent's other running CLIs with it. Such a turn ends with
// STOPPED_BY_VAULT ("stopped: another turn signed in with a password"), not a bare "claude exited with code 137", so the
// server can say why and audit it (conversation-router, vault.turn_stopped).
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { type HookAccess, type TurnFn, toolAllowed, withDecide } from "../src/claude.js";
import { createAgentService, STOPPED_BY_VAULT } from "../src/service.js";

const TOKEN = "t".repeat(32);

describe("D69: a turn whose CLI another turn's vault_get killed", () => {
  let server: ReturnType<typeof createAgentService> | undefined;
  afterEach(() => { server?.close(); server = undefined; });

  it("ends with stopped_vault; the getting turn and a later turn end as usual", async () => {
    const killed: number[][] = [];
    type Ctl = { hook?: HookAccess; tools?: { url: string; token: string }; ready: Promise<void>; go?: () => void; release: Promise<void>; free?: () => void };
    const mk = (): Ctl => { const c: Ctl = {} as Ctl; c.ready = new Promise((r) => (c.go = r)); c.release = new Promise((r) => (c.free = r)); return c; };
    const ctl = new Map<string, Ctl>();
    // The prompt names the turn; "b" acts like a CLI that was SIGKILLed (its runner yields the exit-code error).
    const runner: TurnFn = async function* (i) {
      const c = ctl.get(i.prompt)!;
      c.hook = i.hook!; c.tools = i.tools!;
      i.hook!.onPid?.(i.prompt === "a" ? 100 : i.prompt === "b" ? 200 : 300);
      c.go!();
      await c.release;
      if (i.prompt === "b") { yield { type: "error", message: "claude exited with code 137" }; return; }
      yield { type: "text", text: `done ${i.prompt}` };
    };
    server = createAgentService({
      token: TOKEN, maxTurns: 4, runner: withDecide(runner, toolAllowed), port: 1, toolUrl: "http://127.0.0.1:1/unused",
      vaultKill: { snapshot: (pid) => [{ pid, start: 1 }] as never, kill: async (keep) => { killed.push(keep.map((k) => (k as { pid: number }).pid)); return true; } },
    });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, auth: string, body: object) => fetch(`${url}${path}`, { method: "POST", headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const lines = async (r: Promise<Response>) => (await (await r).text()).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l["type"] !== "ping");

    for (const n of ["a", "b"]) ctl.set(n, mk());
    const ta = post("/turn", TOKEN, { prompt: "a", model: "m" });
    const tb = post("/turn", TOKEN, { prompt: "b", model: "m" });
    const a = ctl.get("a")!, b = ctl.get("b")!;
    await a.ready; await b.ready;
    expect((await post("/decide", a.hook!.token, { tool: "Bash", input: {} })).status).toBe(200); // records a's startup

    // a's vault_get goes out on a's stream; the test plays the server and answers it.
    const got = post("/tool", a.tools!.token, { name: "vault_get", args: { service: "x" } });
    const reader = (await ta).body!.getReader(); const dec = new TextDecoder(); let buf = ""; // headers go with the first line
    let call: Record<string, unknown> | undefined;
    while (!call) {
      const r = await reader.read(); if (r.done) throw new Error("stream ended"); buf += dec.decode(r.value);
      for (const l of buf.split("\n").slice(0, -1)) { const j = JSON.parse(l) as Record<string, unknown>; if (j["type"] === "toolcall") call = j; }
      buf = buf.slice(buf.lastIndexOf("\n") + 1);
    }
    expect((await post("/toolresult", TOKEN, { id: call["id"], ok: true, result: { password: "p" } })).status).toBe(200);
    expect((await (await got).json())["ok"]).toBe(true);
    expect(killed).toEqual([[100]]); // only a's CLI is kept: b's goes

    b.free!();
    expect(await lines(tb)).toEqual([STOPPED_BY_VAULT]);
    a.free!();
    let rest = ""; for (;;) { const r = await reader.read(); if (r.done) break; rest += dec.decode(r.value); }
    expect(rest).toContain(`"done a"`);
    expect(rest).not.toContain("stopped_vault");

    // A turn that starts after the get is not marked.
    ctl.set("c", mk());
    const tc = post("/turn", TOKEN, { prompt: "c", model: "m" });
    await ctl.get("c")!.ready; ctl.get("c")!.free!();
    expect(await lines(tc)).toEqual([{ type: "text", text: "done c" }]);
  });
});
