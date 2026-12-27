// #229 slice 4: streamed replies in the generic HTTPS connector. The same egress, credential, size and Stop rules as a JSON reply
// (#647, #661), with an idle timeout while it streams. Author: automapal-orcie-be.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpsConnector, ConnectorError, CONNECTOR_LIMITS, NDJSON, type ConnectorResponse, type ConnectorStreamEvent } from "../../src/adapters/https-connector.js";

type Req = { ip: string; url: URL; headers: Record<string, string>; body: string; signal: AbortSignal };
/** A body the test feeds one chunk at a time; `pulls` counts reads, so a test can see the body was never read. */
function feed() {
  const q: Array<Buffer | string | null> = []; let wake: (() => void) | undefined; let pulls = 0;
  const push = (c: Buffer | string | null) => { q.push(c); wake?.(); };
  const body: AsyncIterable<Buffer | string> = { [Symbol.asyncIterator]: () => ({
    async next() { pulls++; while (q.length === 0) await new Promise<void>((r) => (wake = r)); const c = q.shift()!; return c === null ? { done: true, value: undefined } : { done: false, value: c }; },
  }) };
  return { push, body, pulls: () => pulls };
}
function make(respond: (r: Req) => Promise<ConnectorResponse>, dns = ["93.184.216.34"], url = "https://agent.example.com/v1/chat") {
  const seen: Req[] = [];
  const c = createHttpsConnector({ service: "Example", url, host: "agent.example.com", credential: () => "tok_SECRET", resolve: async () => dns,
    send: (r) => { seen.push(r); return respond(r); } });
  return { c, seen };
}
const input = { memory: "", messages: [{ from: "conversation", role: "user", text: "hi", tainted: true }] };
const line = (o: unknown) => JSON.stringify(o) + "\n";
async function collect(it: AsyncGenerator<ConnectorStreamEvent>) { const out: ConnectorStreamEvent[] = []; for await (const e of it) out.push(e); return out; }
async function code(p: Promise<unknown>) { try { await p; return "ok"; } catch (e) { return e instanceof ConnectorError ? e.code : `other: ${String(e)}`; } }

afterEach(() => { vi.useRealTimers(); });

describe("#229 slice 4: streamed replies", () => {
  it("yields each delta as it arrives, then one done with the whole reply, the session and usage", async () => {
    const f = feed();
    const { c, seen } = make(async () => ({ status: 200, contentType: `${NDJSON}; charset=utf-8`, body: f.body }));
    const it = c.stream!(input);
    f.push(line({ delta: "Hel" }));
    expect(await it.next()).toEqual({ done: false, value: { type: "delta", text: "Hel" } }); // before the rest has been sent
    f.push(line({ delta: "lo" }) + line({ delta: "" }));
    expect(await it.next()).toEqual({ done: false, value: { type: "delta", text: "lo" } });
    f.push(line({ done: true, session: "s-2", usage: { inTokens: 5, outTokens: 2 } }));
    expect(await it.next()).toEqual({ done: false, value: { type: "done", result: { reply: "Hello", sessionRef: "s-2", usage: { inTokens: 5, outTokens: 2 } } } });
    expect((await it.next()).done).toBe(true);
    expect(seen[0]!.headers["accept"]).toBe(`${NDJSON}, application/json`);
    expect(seen[0]!.headers["authorization"]).toBe("Bearer tok_SECRET");
    expect(seen[0]!.signal.aborted).toBe(true); // closed once done is read
  });

  it("joins a line split across chunks, including a character split mid-byte", async () => {
    const f = feed();
    const { c } = make(async () => ({ status: 200, contentType: NDJSON, body: f.body }));
    const b = Buffer.from(line({ delta: "héllo ✓" }) + line({ done: true }), "utf8");
    for (let i = 0; i < b.length; i += 3) f.push(b.subarray(i, i + 3));
    f.push(null);
    const ev = await collect(c.stream!(input));
    expect(ev[0]).toEqual({ type: "delta", text: "héllo ✓" });
    expect(ev[1]).toMatchObject({ type: "done", result: { reply: "héllo ✓", sessionRef: "" } });
  });

  it("a JSON reply to a stream request is one delta and done, under the same rules as turn; turn itself asks for JSON only", async () => {
    const { c, seen } = make(async () => ({ status: 200, contentType: "application/json", body: JSON.stringify({ reply: "whole", session: "s" }) }));
    expect(await collect(c.stream!(input))).toEqual([{ type: "delta", text: "whole" }, { type: "done", result: { reply: "whole", sessionRef: "s" } }]);
    expect((await c.turn(input)).reply).toBe("whole");
    expect(seen[1]!.headers["accept"]).toBe("application/json");
    // NDJSON to a caller that did not ask for it is not read as a stream
    const n = make(async () => ({ status: 200, contentType: NDJSON, body: line({ delta: "x" }) + line({ done: true }) }));
    expect(await code(n.c.turn(input))).toBe("bad_reply");
  });

  it("a cut-off stream, an empty one, an error line, a line that is not JSON and an unknown line all fail the turn", async () => {
    const cases: Array<[string, string]> = [
      [line({ delta: "partial" }), "bad_reply"],
      [line({ done: true }), "bad_reply"],
      [line({ delta: "  " }) + line({ done: true }), "bad_reply"],
      [line({ delta: "a" }) + line({ error: "overloaded" }), "service_error"],
      [line({ delta: "a" }) + "not json\n", "bad_reply"],
      [line({ delta: "a" }) + line({ tool: "x" }), "bad_reply"],
    ];
    for (const [body, want] of cases) {
      const { c } = make(async () => ({ status: 200, contentType: NDJSON, body }));
      expect(await code(collect(c.stream!(input)))).toBe(want);
    }
  });

  it("the whole body stays under replyMaxBytes: a stream past it is closed and fails", async () => {
    const f = feed();
    const { c, seen } = make(async () => ({ status: 200, contentType: NDJSON, body: f.body }));
    const piece = line({ delta: "x".repeat(16 * 1024) });
    for (let i = 0; i * piece.length <= CONNECTOR_LIMITS.replyMaxBytes + piece.length; i++) f.push(piece);
    expect(await code(collect(c.stream!(input)))).toBe("bad_reply");
    expect(seen[0]!.signal.aborted).toBe(true);
  });

  it("a redirect or an error status is refused before a byte of the body is read", async () => {
    for (const [status, want] of [[302, "redirect"], [307, "redirect"], [401, "login_expired"], [500, "service_error"]] as const) {
      const f = feed();
      const { c } = make(async () => ({ status, contentType: NDJSON, body: f.body }));
      expect(await code(collect(c.stream!(input)))).toBe(want);
      expect(f.pulls()).toBe(0);
    }
  });

  it("egress: a private or reserved answer, or a URL whose host no longer matches, sends nothing", async () => {
    for (const dns of [["10.0.0.5"], ["93.184.216.34", "127.0.0.1"], ["198.18.0.1"], ["192.0.0.8"], ["169.254.169.254"]]) {
      const { c, seen } = make(async () => ({ status: 200, contentType: NDJSON, body: line({ delta: "a" }) + line({ done: true }) }), dns);
      expect(await code(collect(c.stream!(input)))).toBe("egress_refused");
      expect(seen.length).toBe(0);
    }
    const { c, seen } = make(async () => ({ status: 200, body: "{}" }), undefined, "https://other.example.net/v1/chat");
    expect(await code(collect(c.stream!(input)))).toBe("egress_refused");
    expect(seen.length).toBe(0);
  });

  it("Stop mid-stream ends a stalled read at once with stopped and closes the request", async () => {
    const f = feed();
    const { c, seen } = make(async () => ({ status: 200, contentType: NDJSON, body: f.body }));
    const stop = new AbortController();
    const it = c.stream!(input, stop.signal);
    f.push(line({ delta: "first" }));
    expect((await it.next()).value).toEqual({ type: "delta", text: "first" });
    const pending = code(it.next());
    stop.abort();
    expect(await pending).toBe("stopped");
    expect(seen[0]!.signal.aborted).toBe(true);
  });

  it("while it streams the timeout is idle, not total: a steady stream outlives timeoutMs, a gap of streamIdleMs ends it, streamMaxMs caps it", async () => {
    vi.useFakeTimers();
    const run = async (steps: number, gapMs: number) => {
      const f = feed();
      const { c } = make(async () => ({ status: 200, contentType: NDJSON, body: f.body }));
      const p = code(collect(c.stream!(input)));
      for (let i = 0; i < steps; i++) { f.push(line({ delta: "." })); await vi.advanceTimersByTimeAsync(gapMs); }
      f.push(line({ done: true }));
      await vi.advanceTimersByTimeAsync(0);
      return p;
    };
    // 3 × 40s = 120s, past the 60s a JSON reply gets, but no gap reaches the idle limit
    expect(await run(3, CONNECTOR_LIMITS.streamIdleMs - 20_000)).toBe("ok");
    expect(await run(1, CONNECTOR_LIMITS.streamIdleMs + 1_000)).toBe("timeout");
    expect(await run(Math.ceil(CONNECTOR_LIMITS.streamMaxMs / 50_000) + 1, 50_000)).toBe("timeout");
  });

  it("a JSON reply keeps its total timeout: trickling bytes does not extend it", async () => {
    vi.useFakeTimers();
    const f = feed();
    const { c } = make(async () => ({ status: 200, contentType: "application/json", body: f.body }));
    const p = code(c.turn(input));
    for (let i = 0; i < 4; i++) { f.push(" "); await vi.advanceTimersByTimeAsync(20_000); }
    expect(await p).toBe("timeout");
  });
});
