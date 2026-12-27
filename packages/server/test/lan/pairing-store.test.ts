import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync, sign, verify, randomBytes, createPublicKey } from "node:crypto";
import { createPairingStore, fingerprint, ID_PATTERN } from "../../src/adapters/pairing-store.js";
import { PairingError, type FrameKind, type NameKey } from "../../src/domain/pairing.js";
import type { InviteRow, PairingRecord } from "../../src/ports.js";
import type { InviteClient, MailboxFrame } from "../../src/adapters/invite-client.js";

const spki = (pub: Uint8Array) => createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pub)]), format: "der", type: "spki" });

class Cloud {
  t = 1_000_000; seq = 0; ids = 0;
  boxes = new Map<string, MailboxFrame[]>(); ended = new Map<string, string[]>(); inv = new Map<string, { a: string; b: string }>();
  names = new Map<string, NameKey>(); declines: string[] = []; cancels: string[] = [];
  box = (n: string) => this.boxes.get(n) ?? (this.boxes.set(n, []), this.boxes.get(n)!);
}
function memRecord(): PairingRecord & { rows: Map<string, InviteRow>; pins: Map<string, string>; puts: InviteRow[] } {
  const rows = new Map<string, InviteRow>(), pins = new Map<string, string>(), puts: InviteRow[] = [];
  return {
    rows, pins, puts,
    put: (r) => { puts.push(structuredClone(r)); rows.set(r.id, structuredClone(r)); },
    get: (id) => rows.get(id), list: () => [...rows.values()],
    setState: (id, from, to, at) => { const r = rows.get(id); if (!r || r.state !== from) return false; r.state = to; r.updatedAt = at.toISOString(); return true; },
    pinned: (n) => pins.get(n),
    pin: (n, fp) => { const e = pins.get(n); if (e && e !== fp) return false; pins.set(n, fp); return true; },
    approved: () => false,
  };
}
function node(name: string, c: Cloud, record = memRecord(), conflict = false) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = (publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(-32);
  c.names.set(name, { name, publicKey: key, instanceId: "i-" + name });
  const sent: FrameKind[] = [];
  const client = {
    send: async (to: string, kind: FrameKind, inviteId: string, payload: Record<string, string>) => {
      if (c.block) throw new PairingError(c.block);
      sent.push(kind);
      if (kind === "invite") c.inv.set(inviteId, { a: name, b: to });
      c.box(to).push({ id: ++c.seq, inviteId, kind, from: name, payload });
    },
    decline: async (id: string) => { c.declines.push(id); },
    cancel: async (id: string) => { c.cancels.push(id); const i = c.inv.get(id); if (i) (c.ended.get(i.b) ?? c.ended.set(i.b, []).get(i.b)!).push(id); },
    poll: async () => { c.polls++; if (c.pollDown) throw new PairingError("cloud_unreachable"); const ended = c.ended.get(name) ?? []; c.ended.set(name, []); return { frames: [...c.box(name)], ended }; },
    received: async (ids: number[]) => { c.boxes.set(name, c.box(name).filter((f) => !ids.includes(f.id))); },
  } as unknown as InviteClient;
  const audits: string[] = [], pinned: { name: string; key: Uint8Array }[] = [];
  const store = createPairingStore({
    peerConflict: () => conflict,
    onPinned: (peer) => { pinned.push({ name: peer.name, key: peer.publicKey }); },
    record, client, myName: () => name, myKey: () => key,
    sign: (m) => sign(null, Buffer.from(m), privateKey),
    verify: (k, m, s) => { try { return verify(null, Buffer.from(m), spki(k), Buffer.from(s)); } catch { return false; } },
    statement: async (n) => { if (c.busy > 0) { c.busy--; throw new PairingError("cloud_unreachable"); } return c.names.get(n); }, now: () => c.t, random: (n) => randomBytes(n), newId: () => "inv" + ++c.ids, audit: (e) => { audits.push(e); },
  });
  return { name, store, record, sent, audits, key, pinned };
}
(Cloud.prototype as unknown as { block?: string }).block = undefined;
declare module "./pairing-store.test.js" {}
interface Cloud { block?: ConstructorParameters<typeof PairingError>[0]; busy: number; polls: number; pollDown: boolean }
(Cloud.prototype as unknown as { busy: number }).busy = 0;
(Cloud.prototype as unknown as { polls: number }).polls = 0;
(Cloud.prototype as unknown as { pollDown: boolean }).pollDown = false;

const pump = async (...n: ReturnType<typeof node>[]) => { for (let i = 0; i < 4; i++) for (const x of n) await x.store.tick(); };
const only = (n: ReturnType<typeof node>) => n.store.list()[0]!;

describe("D98 PairingStore (two adapters over one mailbox)", () => {
  it("the poll timer backs off while the cloud fails (429 or down) and goes back to every tick after one good poll", async () => {
    vi.useFakeTimers();
    try {
      const c = new Cloud(), a = node("alpha", c);
      c.pollDown = true;
      a.store.run(5000);
      for (let i = 0; i < 60; i++) await vi.advanceTimersByTimeAsync(5000); // five minutes
      expect(c.polls).toBeLessThanOrEqual(1 + 300 / 60 + 3); // about once a minute at the end, not 60 polls
      expect(c.polls).toBeGreaterThan(2);
      c.pollDown = false;
      for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(5000); // the longest wait, then one good poll
      const before = c.polls;
      for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(5000);
      expect(c.polls - before).toBe(4); // every tick again
      a.store.stop();
    } finally { vi.useRealTimers(); }
  });
  it("a busy cloud (429) at start reads cloud_unreachable, never name_unknown or rate_limited, and sends nothing", async () => {
    const c = new Cloud(), a = node("alpha", c); node("beta", c);
    c.busy = 1;
    await expect(a.store.start("beta")).rejects.toMatchObject({ code: "cloud_unreachable" });
    expect(a.sent).toEqual([]);
  });
  it("B's respond failing once (cloud busy) keeps the invite in the mailbox, and both sides reach code on the next tick", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    await a.store.start("beta");
    c.block = "cloud_unreachable";
    await b.store.tick();
    expect(b.store.list()).toHaveLength(0);
    expect(c.box("beta")).toHaveLength(1); // not acknowledged: the cloud will hand it over again
    c.block = undefined;
    await pump(a, b);
    expect(only(a).state).toBe("code"); expect(only(b).state).toBe("code");
    expect(only(a).code).toBe(only(b).code);
  });
  it("if B's respond is answered invite_ended (the cloud has it), the frame is acknowledged and nothing is retried", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    await a.store.start("beta");
    c.block = "invite_ended";
    await b.store.tick();
    expect(c.box("beta")).toHaveLength(0);
    expect(b.store.list()).toHaveLength(0);
  });
  it("an incoming invite whose name check hits a 429 is kept in the mailbox and taken on the next tick (not ended)", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    await a.store.start("beta");
    c.busy = 1;
    await b.store.tick();
    expect(b.store.list()).toHaveLength(0);
    expect(c.box("beta")).toHaveLength(1); // not acknowledged
    await pump(a, b);
    expect(only(b).state).toBe("code"); expect(only(a).state).toBe("code");
  });
  it("pairs end to end: same code on both sides, one confirm, pins stored as fingerprints, rows copied to the record", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    const v = await a.store.start("beta");
    expect(ID_PATTERN.test(v.id)).toBe(true);
    await pump(a, b);
    expect(only(a).state).toBe("code"); expect(only(b).state).toBe("code");
    expect(only(a).code).toMatch(/^\d{6}$/); expect(only(a).code).toBe(only(b).code);
    await b.store.accept(v.id);
    await pump(a, b);
    expect(only(a).state).toBe("paired"); expect(only(b).state).toBe("paired");
    expect(a.record.pins.get("beta")).toBe(fingerprint(b.key)); expect(b.record.pins.get("alpha")).toBe(fingerprint(a.key));
    expect(b.sent.filter((k) => k === "confirm")).toHaveLength(1);
    expect(a.record.rows.get(v.id)?.state).toBe("paired");
  });
  it("the code, nonces and keys never reach the record", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    const v = await a.store.start("beta");
    await pump(a, b);
    await b.store.accept(v.id); await pump(a, b);
    const code = only(a).code ?? "";
    const dump = JSON.stringify([...a.record.puts, ...b.record.puts]);
    expect(code).toBe(""); // paired rows carry no code in the view either
    expect(a.record.puts.some((r) => "code" in r && r.code !== undefined)).toBe(false);
    expect(dump).not.toContain(Buffer.from(a.key).toString("base64url"));
  });
  it("two concurrent Accepts through the adapter send exactly one confirm", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    const v = await a.store.start("beta"); await pump(a, b);
    await Promise.all([b.store.accept(v.id), b.store.accept(v.id)]);
    expect(b.sent.filter((k) => k === "confirm")).toHaveLength(1);
  });
  it("the row is already confirming the moment accept is called, before it resolves (the route's one-audit-row guarantee)", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    const v = await a.store.start("beta"); await pump(a, b);
    expect(only(b).state).toBe("code");
    const pending = b.store.accept(v.id);
    expect(only(b).state).toBe("confirming"); // no await has run yet: a second press now sees `confirming`, not `code`
    await pending;
  });
  it("accept of an unknown id is undefined; cancel is the sender's and decline the receiver's", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    const v = await a.store.start("beta"); await pump(a, b);
    expect(await b.store.accept("nope")).toBeUndefined();
    expect(await b.store.cancel(v.id)).toBe(false); // incoming: no Cancel
    expect(await a.store.decline(v.id)).toBe(false);
    expect(await b.store.decline(v.id)).toBe(true);
    expect(c.declines).toEqual([v.id]);
  });
  it("a decline leaves the sender's row exactly as it was", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c), d = node("gamma", c);
    await a.store.start("beta"); await a.store.start("gamma"); await pump(a, b, d);
    const vb = b.store.list()[0]!;
    await b.store.decline(vb.id); await pump(a, b, d);
    // B answers every invite on its own, so both rows reach `code` before anyone decides; the codes differ by nature, nothing else may.
    const [r1, r2] = a.store.list().map(({ id, name, expiresAt, code, ...rest }) => (void id, void name, void expiresAt, { ...rest, hasCode: /^\d{6}$/.test(code ?? "") }));
    expect(r1).toEqual(r2); expect(r1).toEqual({ direction: "out", state: "code", hasCode: true });
    await pump(a, b, d);
    expect(a.store.list().map((v) => v.state)).toEqual(["code", "code"]);
  });
  it("cancel by the sender ends the receiver's row; the cloud is told", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    const v = await a.store.start("beta"); await pump(a, b);
    await a.store.cancel(v.id); await pump(a, b);
    expect(c.cancels).toEqual([v.id]); expect(only(b).state).toBe("failed");
  });
  it("refusals from the cloud come out as InviteError codes; unlinked is no_name", async () => {
    const c = new Cloud(), a = node("alpha", c);
    c.block = "already_open";
    await expect(a.store.start("alpha2")).rejects.toMatchObject({ name: "InviteError" });
    c.names.set("beta", { name: "beta", publicKey: new Uint8Array(32), instanceId: "x" });
    await expect(a.store.start("beta")).rejects.toMatchObject({ code: "already_open", name: "InviteError" });
  });
  it("an instance with no name answers no_name and sends nothing", async () => {
    const c = new Cloud(), a = node("alpha", c);
    const un = createPairingStore({ record: memRecord(), client: {} as InviteClient, myName: () => undefined, myKey: () => a.key, sign: () => new Uint8Array(64), verify: () => false, statement: async () => undefined, now: () => 1, random: randomBytes, newId: () => "x", audit: () => {} });
    await expect(un.start("beta")).rejects.toMatchObject({ code: "no_name" });
  });
  it("D101: a pairing that reaches paired hands the other side's name and checked key to onPinned, once per side", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    const v = await a.store.start("beta"); await pump(a, b);
    expect(a.pinned).toEqual([]); expect(b.pinned).toEqual([]); // nothing before the owner accepts
    await b.store.accept(v.id); await pump(a, b);
    expect(a.pinned.map((p) => p.name)).toEqual(["beta"]); expect(Buffer.from(a.pinned[0]!.key)).toEqual(Buffer.from(b.key));
    expect(b.pinned.map((p) => p.name)).toEqual(["alpha"]); expect(Buffer.from(b.pinned[0]!.key)).toEqual(Buffer.from(a.key));
  });
  it("D101: a pin conflict does not hand anything to onPinned", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    a.record.pins.set("beta", "other-fingerprint");
    const v = await a.store.start("beta"); await pump(a, b);
    await b.store.accept(v.id); await pump(a, b);
    expect(only(a).state).toBe("failed"); expect(a.pinned).toEqual([]);
  });
  it("D101: another peer already holding the name with a different key fails the pairing, with no pin and no peer", async () => {
    const c = new Cloud(), a = node("alpha", c, memRecord(), true), b = node("beta", c);
    const v = await a.store.start("beta"); await pump(a, b);
    await b.store.accept(v.id); await pump(a, b);
    expect(only(a).state).toBe("failed"); expect(a.record.pins.has("beta")).toBe(false); expect(a.pinned).toEqual([]);
  });
  it("a pin conflict ends the pairing and keeps the old pin", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    a.record.pins.set("beta", "other-fingerprint");
    const v = await a.store.start("beta"); await pump(a, b);
    await b.store.accept(v.id); await pump(a, b);
    expect(only(a).state).toBe("failed"); expect(a.record.pins.get("beta")).toBe("other-fingerprint");
  });
  it("restart: unfinished rows end, the cloud slot is freed for outgoing rows only, and no decline is ever sent", async () => {
    const c = new Cloud(), rec = memRecord(), a = node("alpha", c, rec);
    const mk = (id: string, direction: "out" | "in", state: InviteRow["state"], expiresAt: string): InviteRow => ({ id, direction, peerName: "p" + id, state, expiresAt, createdAt: "t", updatedAt: "t" });
    const future = new Date(c.t + 1e6).toISOString(), past = new Date(c.t - 1).toISOString();
    for (const r of [mk("o1", "out", "waiting", future), mk("o2", "out", "code", past), mk("i1", "in", "code", future), mk("i2", "in", "confirming", future), mk("d1", "out", "paired", future)]) rec.rows.set(r.id, r);
    await a.store.sweepOnStart();
    const st = (id: string) => rec.rows.get(id)!.state;
    expect([st("o1"), st("o2"), st("i1"), st("i2"), st("d1")]).toEqual(["failed", "not_accepted", "failed", "failed", "paired"]);
    expect(c.cancels.sort()).toEqual(["o1", "o2"]); expect(c.declines).toEqual([]);
  });
  it("list shows finished rows that survived a restart", async () => {
    const c = new Cloud(), rec = memRecord(), a = node("alpha", c, rec);
    rec.rows.set("old", { id: "old", direction: "out", peerName: "beta", state: "paired", createdAt: "t", updatedAt: "t" });
    expect(a.store.list().map((v) => [v.id, v.state])).toEqual([["old", "paired"]]);
  });
  it("onChange fires on a new invite and again on a state change, and unsubscribes", async () => {
    const c = new Cloud(), a = node("alpha", c), b = node("beta", c);
    let n = 0; const off = a.store.onChange(() => { n++; });
    await a.store.start("beta"); const after = n; await pump(a, b);
    expect(after).toBeGreaterThan(0); expect(n).toBeGreaterThan(after);
    off(); const m = n; await a.store.start("beta").catch(() => {}); expect(n).toBe(m);
  });
});
